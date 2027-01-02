import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js";
import type { StartHelper } from "../helper-host.js";
import { buildWorld, FIND, WORDS, type Reader, type World } from "./access-planted.js";
import { found } from "./access-asking.js";

/**
 * T033, SC-009: the four note tools and `search_knowledge` on people's notes, asked by every kind of chat the access test
 * plants (access-planted.ts), with the notes' documents made real so that a chat that may read one is answered with it. A
 * note a chat may not read is answered as one that is not there.
 */

// The built helper is not there to fork from source: the same engine runs in this process.
const helper = vi.hoisted(() => ({ start: undefined as StartHelper | undefined }));
vi.mock("../helper-host.js", async (original) => ({
  ...await original<typeof import("../helper-host.js")>(),
  forkHelper: () => () => helper.start!(),
}));
vi.mock("../../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

const NAMES = ["private", "open", "sealed"] as const;
type Name = (typeof NAMES)[number];
const BODY: Readonly<Record<Name, string>> = {
  private: `${WORDS.noteBody} ${FIND}`, open: `${WORDS.openBody} ${FIND}`, sealed: `${WORDS.sealedBody} ${FIND}`,
};
const MISSING = "nnnnnnnnnnnnnnnn";

/** The chats that act for one person with nobody else behind them, and so may make that person a note. */
const OLIVES = [
  "a chat the note's owner started", "a chat spawned by the owner's chat", "a chat delegated by the owner's chat",
  "a copy of the owner's chat", "the owner's own agent", "a connector's chat",
];
const HELD = "a board member's own agent";
const OTHER_OWNERS = ["a chat delegated by another owner's chat", "another owner's chat", "another owner's own agent"];

let world: World;
let tools: HundredfoldMcpTool[];

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess();
  world = await buildWorld();
  const { testNotes } = await import("./in-process.js");
  const { agentStartOfNote } = await import("../live.js");
  const writer = testNotes(world.db);
  for (const name of NAMES) {
    const id = world.notes[name];
    const title = world.db.prepare("SELECT title FROM human_notes WHERE id = ?").pluck().get(id) as string;
    // The planted document is a stand-in of bytes no editor reads.
    world.db.prepare("DELETE FROM human_note_docs WHERE note_id = ?").run(id);
    const held = writer.open(id);
    await held.write({ person: "@operator" }, agentStartOfNote(id, title, BODY[name]), () => true, "made");
    held.release();
  }
  await writer.close();
  const note = await import("../../../mcp/note-tools.js");
  const knowledge = await import("../../../mcp/knowledge-tools.js");
  tools = [...note.buildNoteTools(), ...knowledge.buildKnowledgeTools()];
}, 240_000);

afterAll(async () => { await world?.close(); }, 30_000);

/** One tool call, as the chat's tool server makes it: the answer, or the words of the refusal. */
async function call(reader: Reader, name: string, args: Record<string, unknown>): Promise<any> {
  const identity = await import("../../../mcp/identity.js");
  const context = {
    gatewayUrl: world.base, token: world.token, callerSessionId: reader.sessionId!,
    sessionCapability: identity.ensureSessionCapability(reader.sessionId!),
  };
  return tools.find((tool) => tool.name === name)!.handler(args, context).catch((error: Error) => ({ refused: error.message }));
}

const marksOf = (sessionId: string): string[] =>
  world.db.prepare("SELECT note_id FROM session_note_marks WHERE session_id = ?").pluck().all(sessionId) as string[];

/** What an answer gives of anything kept from this chat. */
function leaked(reader: Reader, answer: unknown, asked: Record<string, unknown>): string[] {
  const seen = found(world, JSON.stringify(answer), JSON.stringify(asked));
  const hidden = world.hiddenFrom(reader);
  return [...seen.words.filter((word) => hidden.words.has(word)), ...seen.ids.filter((id) => hidden.ids.has(id))];
}

describe("people's notes, asked for by every kind of chat", () => {
  it("are listed, searched and read by the chats that may, and are not there for the others", async () => {
    const readers: Record<Name, number> = { private: 0, open: 0, sealed: 0 };
    for (const reader of world.chats) {
      const may = NAMES.filter((name) => world.mayRead(reader, name));
      const before = marksOf(reader.sessionId!);
      // The refused reads come first: what a chat is then let read cannot be what marked it.
      for (const name of NAMES.filter((one) => !may.includes(one))) {
        const id = world.notes[name];
        for (const [tool, extra] of [["read_note", {}], ["update_note", { body: "neutral", expectedRevision: "0".repeat(64) }]] as const) {
          const closed = await call(reader, tool, { path: `people/${id}.md`, ...extra });
          const absent = await call(reader, tool, { path: `people/${MISSING}.md`, ...extra });
          expect(closed.refused, `${tool} of ${name} as ${reader.name}`).toContain("(404): no such note");
          expect(closed.refused.replaceAll(id, "X"), `${tool} of ${name} as ${reader.name}`).toBe(absent.refused.replaceAll(MISSING, "X"));
        }
      }
      expect(marksOf(reader.sessionId!), reader.name).toEqual(before);

      for (const [tool, args] of [["list_notes", { query: "people:" }], ["search_knowledge", { query: `people: ${FIND}` }]] as const) {
        const answer = await call(reader, tool, args);
        expect(leaked(reader, answer, args), `${tool} as ${reader.name}`).toEqual([]);
        const listed = ((answer.notes ?? answer.results ?? []) as Array<{ path: string }>).map((note) => note.path).sort();
        const expected = may.map((name) => `people/${world.notes[name]}.md`).sort();
        // A board member's own agent has the note tools and not the knowledge tools.
        if (reader.name === HELD && tool === "search_knowledge") expect(answer.refused, reader.name).toBeTruthy();
        else expect(listed, `${tool} as ${reader.name}: ${JSON.stringify(answer).slice(0, 300)}`).toEqual(expected);
      }

      for (const name of may) {
        const args = { path: `people/${world.notes[name]}.md` };
        const answer = await call(reader, "read_note", args);
        expect(answer.note?.body, `read_note of ${name} as ${reader.name}: ${answer.refused}`).toContain(BODY[name]);
        expect(leaked(reader, answer, args), `read_note of ${name} as ${reader.name}`).toEqual([]);
        expect(marksOf(reader.sessionId!), reader.name).toContain(world.notes[name]);
        readers[name] += 1;
      }
    }
    // Somebody was given each, or the refusals say nothing.
    for (const name of NAMES) expect(readers[name], name).toBeGreaterThan(0);
  }, 180_000);

  it("are made only by a chat that acts for one person, and for that person", async () => {
    const member = world.db.prepare("SELECT id FROM users WHERE email = ?").pluck().get("cleo@example.test") as string;
    const made: Record<string, string> = {};
    for (const reader of world.chats) {
      const answer = await call(reader, "create_note", { title: "neutral", folder: "people:" });
      if (!answer.note) continue;
      const id = (answer.note.path as string).slice("people/".length, -".md".length);
      made[reader.name] = world.db.prepare("SELECT owner FROM human_notes WHERE id = ?").pluck().get(id) as string;
    }
    expect(made).toEqual(Object.fromEntries([
      ...OLIVES.map((name) => [name, "@operator"]),
      ...OTHER_OWNERS.map((name) => [name, `user:${world.otherOwner}`]),
      [HELD, `user:${member}`],
    ]));
  }, 180_000);
});
