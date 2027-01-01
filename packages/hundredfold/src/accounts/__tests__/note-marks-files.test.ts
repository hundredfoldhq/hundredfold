import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearNotes, makeNote, markNote, notesOf } from "../../calendar/__tests__/note-marks-fixture.js";
import { GATEWAY_TOKEN } from "./accounts-harness.js";
import type { BoardHarness, BoardReply } from "./board-harness.js";
import { asOwner, confirm, makeOwner, startWorld, type Owner } from "./operator-world.js";

/**
 * T016 (specs/025-notes-canvas, FR-032): a stored file of a chat that has read a note, and what such a chat stores, is not
 * there for anybody who may not read the note. Nothing else here is private: no board, no run and no member's chat, so a
 * note mark is all that closes anything.
 */

let h: BoardHarness;
let op: Owner;
let other: Owner;
let note: string;
let made = 0;

const NO_FILE = "00000000-0000-4000-8000-000000000000";
const base64 = (text: string): string => Buffer.from(text).toString("base64");

interface Stored { id: string; path: string | null }

beforeAll(async () => {
  h = await startWorld();
  op = await makeOwner(h, "olive@example.test");
  expect((await confirm(h, op)).status).toBe(200);
  other = await makeOwner(h, "sam@example.test");
}, 240_000);
afterAll(async () => { await h?.close(); });

beforeEach(() => {
  clearNotes(h.db);
  h.db.prepare("DELETE FROM board_privacy").run();
  note = makeNote(h.db);
});

/** A chat that acts for the note's owner, who may therefore read it, or for nobody. */
async function chat(acts: "for the owner" | "for nobody", extra: { employee?: string; parentSessionId?: string } = {}): Promise<string> {
  const { createSession } = await import("../../sessions/registry.js");
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const { NOTE_NOBODY } = await import("../../calendar/privacy/session-people.js");
  const owner = acts === "for the owner";
  const ref = `web:note-files-${++made}`;
  const { id } = createSession({
    engine: "claude", source: "web", sourceRef: ref, sessionKey: ref, employee: "alice", ...extra,
    people: [owner ? "@operator" : "nobody"], noteBehind: (owner ? ["@operator"] : NOTE_NOBODY) as never,
  } as never);
  if (owner) recordRequester(h.db, id, { person: "@operator", source: "connector", scopeBoard: null });
  return id;
}

/** A chat that read the note, and one that may read it and has not. */
async function noted(extra?: Parameters<typeof chat>[1]): Promise<string> {
  const id = await chat("for the owner", extra);
  markNote(h.db, id, note);
  return id;
}

async function asChat(id: string, method: string, url: string, body?: unknown): Promise<BoardReply> {
  const identity = await import("../../mcp/identity.js");
  return h.request(method, url, {
    bearer: true,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    },
    ...(body === undefined ? {} : { body }),
  });
}

const ok = (reply: BoardReply): any => {
  expect(reply.status, reply.text).toBeLessThan(300);
  return reply.body;
};

/** A file a noted chat put into itself. */
async function publish(from: string): Promise<Stored> {
  return ok(await asChat(from, "POST", `/api/sessions/${from}/attachments`, { filename: `kept-${++made}.txt`, content: base64("heron") }));
}

const inStore = (file: Stored): string => path.relative(fs.realpathSync(h.home), fs.realpathSync(file.path!));
const mediaOf = (id: string): string =>
  (h.db.prepare("SELECT media FROM messages WHERE session_id = ? AND media IS NOT NULL").pluck().all(id) as string[]).join();
const listedTo = async (ask: () => Promise<BoardReply>): Promise<string[]> => ((ok(await ask())) as Stored[]).map((file) => file.id);

describe("a file of a chat that read a note", () => {
  it("is not there for a person or a chat that may not read the note, and is for one that may", async () => {
    const from = await noted();
    const file = await publish(from);
    const at = inStore(file);
    const stranger = await chat("for nobody");
    for (const ask of [
      (method: string, url: string) => asOwner(h, other, method, url),
      (method: string, url: string) => asChat(stranger, method, url),
    ]) {
      for (const [url, missing] of [
        [`/api/files/${file.id}`, `/api/files/${NO_FILE}`],
        [`/api/files/${file.id}/meta`, `/api/files/${NO_FILE}/meta`],
        [`/api/files/read?path=${at}`, `/api/files/read?path=uploads/none/none.txt`],
      ]) {
        const [asked, absent] = [await ask("GET", url!), await ask("GET", missing!)];
        expect([url, asked.status, asked.text]).toEqual([url, 404, absent.text]);
      }
      expect(await listedTo(() => ask("GET", "/api/files"))).not.toContain(file.id);
    }
    expect((await asOwner(h, other, "GET", `/api/files/probe?path=${at}`)).body.reachable).toEqual({ [at]: false });
    expect(await listedTo(() => asOwner(h, op, "GET", "/api/files"))).toContain(file.id);
    expect((await asOwner(h, op, "GET", `/api/files/${file.id}`)).text).toBe("heron");
  });

  it("marks a chat that reads it", async () => {
    const file = await publish(await noted());
    for (const url of [`/api/files/${file.id}`, `/api/files/${file.id}/meta`, `/api/files/read?path=${inStore(file)}`]) {
      const reader = await chat("for the owner");
      ok(await asChat(reader, "GET", url));
      expect([url, notesOf(h.db, reader)]).toEqual([url, [note]]);
    }
  });

  it("is not attached by a new chat, a message or a delegation of somebody who may not read the note", async () => {
    const file = await publish(await noted());
    const stranger = await chat("for nobody");
    const into = await chat("for nobody");

    for (const id of [file.id, NO_FILE]) {
      const spawned = ok(await asChat(stranger, "POST", "/api/sessions", { prompt: "neutral", employee: "alice", attachments: [id] })).id as string;
      ok(await asChat(stranger, "POST", `/api/sessions/${into}/message`, { message: "neutral", attachments: [id] }));
      const theirs = ok(await asOwner(h, other, "POST", "/api/sessions", { prompt: "neutral", employee: "alice", attachments: [id] })).id as string;
      for (const got of [spawned, into, theirs]) {
        expect([id, mediaOf(got), notesOf(h.db, got)]).toEqual([id, "", []]);
      }
    }
    const delegate = (id: string) => asChat(stranger, "POST", "/api/delegations", { task: "neutral", employee: "alice", attachments: [id] });
    const [asked, absent] = [await delegate(file.id), await delegate(NO_FILE)];
    expect([asked.status, asked.text.replaceAll(file.id, "ID")]).toEqual([400, absent.text.replaceAll(NO_FILE, "ID")]);
    expect(h.db.prepare("SELECT COUNT(*) FROM file_chats WHERE file_id = ? AND session_id IN (?, ?)").pluck().get(file.id, into, stranger)).toBe(0);
  });

  it.each([
    ["a new chat", async (by: string, id: string) => ok(await asChat(by, "POST", "/api/sessions", { prompt: "neutral", employee: "alice", attachments: [id] })).id as string],
    ["a message", async (by: string, id: string) => {
      const into = await chat("for nobody");
      ok(await asChat(by, "POST", `/api/sessions/${into}/message`, { message: "neutral", attachments: [id] }));
      return into;
    }],
    ["a delegation", async (by: string, id: string) => ok(await asChat(by, "POST", "/api/delegations", { task: "neutral", employee: "alice", attachments: [id] })).sessionId as string],
  ])("closes %s it is given on to", async (_how, give) => {
    const file = await publish(await noted());
    const by = await chat("for the owner");
    const got = await give(by, file.id);
    expect([notesOf(h.db, by), notesOf(h.db, got)]).toEqual([[note], [note]]);
  });

  it.each([
    ["a message", async (by: string, id: string) => asChat(by, "POST", `/api/sessions/${await chat("for nobody")}/message`, { message: "neutral", attachments: [id] })],
    ["a delegation", async (by: string, id: string) => asChat(by, "POST", "/api/delegations", { task: "neutral", employee: "alice", attachments: [id] })],
  ])("is not handed on by %s where the mark can't be written", async (_how, give) => {
    const from = await noted();
    const file = await publish(from);
    const by = await chat("for the owner");
    h.db.exec(`CREATE TEMP TRIGGER no_marks BEFORE INSERT ON session_note_marks WHEN NEW.session_id <> '${by}'
      BEGIN SELECT RAISE(ABORT, 'marks cannot be written'); END`);
    try {
      expect((await give(by, file.id)).status).toBeGreaterThanOrEqual(500);
      expect(h.db.prepare("SELECT COUNT(*) FROM messages WHERE session_id <> ? AND media LIKE ?").pluck().get(from, `%${file.id}%`)).toBe(0);
    } finally {
      h.db.exec("DROP TRIGGER no_marks");
    }
  });

  it("marks the chat that gives it on with the notes it may read, of those the file carries", async () => {
    const file = await publish(await noted());
    const beside = await chat("for nobody");
    markNote(h.db, beside, makeNote(h.db, { owner: "user:usr_somebody_else" }));
    h.db.prepare("INSERT INTO file_chats (file_id, session_id) VALUES (?, ?)").run(file.id, beside);
    const by = await chat("for the owner");
    const got = ok(await asChat(by, "POST", "/api/sessions", { prompt: "neutral", employee: "alice", attachments: [file.id] })).id as string;
    expect([notesOf(h.db, by), notesOf(h.db, got)]).toEqual([[note], [note]]);
  });
});

describe("what a chat that read a note stores", () => {
  const put = async (by: string, extra: Record<string, unknown> = {}): Promise<Stored> =>
    ok(await asChat(by, "POST", "/api/files", { filename: `stored-${++made}.txt`, content: base64("heron"), ...extra }));
  const form = async (by: string, sessionId?: string): Promise<Stored> => {
    const identity = await import("../../mcp/identity.js");
    const body = new FormData();
    if (sessionId) body.set("sessionId", sessionId);
    body.set("file", new Blob(["heron"]), `stored-${++made}.txt`);
    const res = await fetch(`${h.baseUrl}/api/files`, {
      method: "POST", body,
      headers: {
        authorization: `Bearer ${GATEWAY_TOKEN}`, [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
        [identity.CALLER_SESSION_HEADER]: by, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(by),
      },
    });
    expect(res.status).toBe(201);
    return await res.json() as Stored;
  };

  it.each([["as JSON", put], ["as a form", async (by: string, extra?: Record<string, unknown>) => form(by, extra?.sessionId as string | undefined)]])(
    "in no chat, sent %s, is closed as that chat is", async (_how, send) => {
      const file = await send(await noted());
      expect((await asOwner(h, other, "GET", `/api/files/${file.id}`)).status).toBe(404);
      expect((await asOwner(h, op, "GET", `/api/files/${file.id}`)).text).toBe("heron");
    });

  it.each([["as JSON", put], ["as a form", async (by: string, extra?: Record<string, unknown>) => form(by, extra?.sessionId as string | undefined)]])(
    "into another chat, sent %s, closes that chat", async (_how, send) => {
      const into = await chat("for nobody");
      const file = await send(await noted(), { sessionId: into });
      expect(notesOf(h.db, into)).toEqual([note]);
      expect((await asOwner(h, other, "GET", `/api/files/${file.id}`)).status).toBe(404);
    });

  const post = (by: string, extra: Record<string, unknown>) =>
    asChat(by, "POST", "/api/files", { filename: `stored-${++made}.txt`, content: base64("heron"), ...extra });
  const everything = (): unknown => [
    h.db.prepare("SELECT COUNT(*) FROM files").pluck().get(), h.db.prepare("SELECT COUNT(*) FROM file_chats").pluck().get(),
    h.db.prepare("SELECT session_id, note_id FROM session_note_marks ORDER BY 1, 2").all(),
    fs.existsSync(path.join(h.home, "uploads")) ? fs.readdirSync(path.join(h.home, "uploads"), { recursive: true }).sort() : [],
  ];

  it("is stored in a chat's folder only under that chat's own id", async () => {
    const into = await chat("for nobody");
    const by = await noted();
    const none = await post(by, { sessionId: "no-such-chat" });
    const before = everything();
    for (const sessionId of [`${into}/`, `${into} `, ` ${into}`, `.${into}`, `${into}:`, `${into}\\`, "no-such-chat", NO_FILE]) {
      const got = await post(by, { sessionId });
      expect([sessionId, got.status, got.text]).toEqual([sessionId, 404, none.text]);
    }
    const identity = await import("../../mcp/identity.js");
    const body = new FormData();
    body.set("sessionId", `${into}/`);
    body.set("file", new Blob(["heron"]), "form.txt");
    const res = await fetch(`${h.baseUrl}/api/files`, {
      method: "POST", body,
      headers: {
        authorization: `Bearer ${GATEWAY_TOKEN}`, [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
        [identity.CALLER_SESSION_HEADER]: by, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(by),
      },
    });
    expect([res.status, await res.text()]).toEqual([404, none.text]);
    expect(everything()).toEqual(before);
    // Its own folder is its to store in.
    expect((await post(by, { sessionId: by })).status).toBe(201);
  });

  it("is stored in no chat it may not message", async () => {
    const theirs = await chat("for nobody");
    markNote(h.db, theirs, makeNote(h.db, { owner: "user:usr_somebody_else" }));
    const by = await noted();
    const none = await post(by, { sessionId: "no-such-chat" });
    const before = everything();
    expect((await asChat(by, "POST", `/api/sessions/${theirs}/message`, { message: "neutral" })).status).toBe(404);
    const got = await post(by, { sessionId: theirs });
    expect([got.status, got.text]).toEqual([404, none.text]);
    expect(everything()).toEqual(before);
  });

  const push = (by: string, into: string) =>
    asChat(by, "POST", `/api/sessions/${into}/attachments`, { filename: `pushed-${++made}.txt`, content: base64("heron") });

  it("goes to the chat it answers to and to its own child, whatever those carry", async () => {
    const above = await chat("for nobody");
    const by = await noted({ parentSessionId: above });
    const below = await chat("for nobody", { parentSessionId: by });
    for (const into of [above, below]) markNote(h.db, into, makeNote(h.db, { owner: "user:usr_somebody_else" }));
    for (const into of [above, below]) {
      expect([(await post(by, { sessionId: into })).status, (await push(by, into)).status]).toEqual([201, 201]);
      expect(notesOf(h.db, into)).toContain(note);
    }
  });

  it("goes on a Todo as an attachment", async () => {
    const todo = ok(await asOwner(h, op, "POST", "/api/work-items", { title: "Neutral task", department: "ops" })).workItem.id as string;
    const report = path.join(h.home, "report.txt");
    fs.writeFileSync(report, "heron");
    expect((await asChat(await noted(), "POST", `/api/work-items/${todo}/attachments`, { path: report })).status).toBe(201);
  });

  it("goes into a chat's own folder even once that chat takes no turn", async () => {
    // Made while its person was an owner, and not held: it takes no message once they are none.
    const leaving = await makeOwner(h, `leaving-${++made}@example.test`);
    const employee = ok(await asOwner(h, leaving, "POST", "/api/personal-employees", { displayName: "Errands", persona: "Runs errands." })).name as string;
    const by = await noted({ employee });
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(leaving.id);
    expect((await asOwner(h, op, "POST", `/api/sessions/${by}/message`, { message: "neutral" })).status).toBeGreaterThanOrEqual(400);
    expect([(await post(by, { sessionId: by })).status, (await push(by, by)).status]).toEqual([201, 201]);
  });

  it("is stored at no path the chat names", async () => {
    const gateway = h.context.getConfig().gateway;
    gateway.allowFileCustomPaths = true;
    try {
      const open = await chat("for nobody");
      const kept = await put(await chat("for the owner"), { sessionId: open });
      const managed = await put(await chat("for the owner"));
      const day = new Date().toISOString().slice(0, 10);
      const paths = [
        path.join(h.home, "uploads", day, open, "c.txt"), kept.path!, path.join(h.home, "files", managed.id, "c.txt"),
        path.join(h.home, "files", "named", "c.txt"),
      ];
      const by = await noted();
      const before = everything();
      for (const named of paths) {
        for (const sessionId of [undefined, by]) {
          expect([named, (await post(by, { path: named, sessionId })).status]).toEqual([named, 400]);
        }
      }
      expect(everything()).toEqual(before);
      expect((await asOwner(h, other, "GET", `/api/files/${kept.id}`)).text).toBe("heron");
      // A chat that has read no note names its paths as it did.
      expect((await post(await chat("for the owner"), { path: path.join(h.home, "files", "named", "c.txt") })).status).toBe(201);
    } finally {
      gateway.allowFileCustomPaths = false;
    }
  });

  it("is left as it was where the chat has read no note", async () => {
    const into = await chat("for nobody");
    const file = await put(await chat("for the owner"), { sessionId: into });
    expect(notesOf(h.db, into)).toEqual([]);
    expect((await asOwner(h, other, "GET", `/api/files/${file.id}`)).text).toBe("heron");
    const loose = await put(await chat("for the owner"));
    expect((await asOwner(h, other, "GET", `/api/files/${loose.id}`)).text).toBe("heron");
  });
});
