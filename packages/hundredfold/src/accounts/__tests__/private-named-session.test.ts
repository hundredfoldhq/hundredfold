import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";
import { GATEWAY_TOKEN } from "./accounts-harness.js";
import type { BoardHarness, BoardReply } from "./board-harness.js";
import { asOwner, seedWorld, startWorld, type Owner, type Seeded } from "./operator-world.js";

/**
 * What a session stores, pushes, sends and reads from its own shell carries its private marks: with the headers its
 * instructions give it, and with the gateway's token and only its name, which proves nothing and opens nothing.
 */

const run = promisify(execFile);
let h: BoardHarness;
let w: Seeded;

type Headers = Record<string, string>;
const named = (session: string): Headers => ({ "x-hundredfold-session-id": session });
const proved = async (session: string): Promise<Headers> => {
  const identity = await import("../../mcp/identity.js");
  return { [identity.CALLER_SESSION_HEADER]: session, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session) };
};
const call = (headers: Headers, method: string, url: string, body?: unknown): Promise<BoardReply> =>
  h.request(method, url, { bearer: true, headers, ...(body === undefined ? {} : { body }) });

const chat = async (marks: string[] = [], people = ["@operator"]): Promise<string> => {
  const { createSession } = await import("../../sessions/registry.js");
  const { recordMarks } = await import("../../calendar/privacy/marks.js");
  const { id } = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice", people } as never);
  recordMarks(h.db, id, marks);
  return id;
};
const marksOf = (session: string): string[] => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(session) as string[];
const peopleOf = (session: string): string[] => h.db.prepare("SELECT person FROM session_people WHERE session_id = ? ORDER BY 1").pluck().all(session) as string[];
const status = async (who: Owner, url: string): Promise<number> => (await asOwner(h, who, "GET", url)).status;
const readers = async (url: string): Promise<number[]> => [await status(w.op, url), await status(w.other, url)];
const file = (extra: object = {}): object => ({ filename: "notes.txt", content: Buffer.from("words").toString("base64"), ...extra });

/** The instructions a session without the gateway's tools is given. */
async function instructions(sessionId: string, rank: "manager" | "employee" = "manager"): Promise<string> {
  const { buildContext } = await import("../../sessions/context.js");
  return buildContext({
    source: "web", channel: "C1", user: "Olive", sessionId, connectors: ["slack"],
    employee: { name: "alice", displayName: "Alice", department: "ops", rank, engine: "claude", model: "sonnet", persona: "test agent" },
    config: { gateway: { host: "127.0.0.1", port: 8123 }, engines: { default: "claude" } } as unknown as HundredfoldConfig,
  });
}

/** Runs one of its commands as its shell would, with the environment every engine gives it. */
async function inShell(session: string, command: string): Promise<BoardReply["body"]> {
  const { sessionIdentityEnv } = await import("../../sessions/identity-env.js");
  const { stdout } = await run("bash", ["-c", command], {
    env: { PATH: process.env.PATH, HUNDREDFOLD_GATEWAY_URL: h.baseUrl, HUNDREDFOLD_GATEWAY_TOKEN: GATEWAY_TOKEN, ...sessionIdentityEnv(session) },
  });
  return JSON.parse(stdout);
}
const commandIn = (text: string, about: string): string => {
  const found = text.split("\n").find((line) => line.includes(about))?.match(/`(curl [^`]+)`/)?.[1];
  if (!found) throw new Error(`no command for ${about}`);
  return found;
};

beforeAll(async () => {
  h = await startWorld();
  w = await seedWorld(h);
}, 240_000);
afterAll(async () => { await h.close(); });

describe("a session's instructions", () => {
  it("name the session and prove it in every command", async () => {
    for (const text of [await instructions("s-1"), await instructions("s-1", "employee")]) {
      const commands = [...text.matchAll(/`(curl [^`]*GATEWAY[^`]*|curl -X POST [^`]+)`/g)].map((match) => match[1]);
      expect(commands.length).toBeGreaterThanOrEqual(2);
      for (const command of commands) {
        expect(command).toContain('-H "x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID"');
        expect(command).toContain('-H "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY"');
      }
    }
  });
});

// Its commands are for the shell a session has, which Windows has none of.
describe.skipIf(process.platform === "win32")("a session that follows its instructions", () => {
  it("pushes a file into its own chat, and into another, which takes its marks", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    const source = path.join(h.home, "pushed.txt");
    fs.writeFileSync(source, "words");
    const command = commandIn(await instructions(by), "Push a file/image").replace("/abs/path", source);
    for (const target of [by, into]) {
      const pushed = await inShell(by, command.replace("<your-session-id>", target));
      expect(pushed.message, JSON.stringify(pushed)).toMatchObject({ role: "assistant", content: "caption" });
      expect(await readers(`/api/files/${pushed.id}`)).toEqual([200, 404]);
    }
    expect(marksOf(into)).toEqual([w.opBoard]);
    expect(await readers(`/api/sessions/${into}`)).toEqual([200, 404]);
  });

  it("stores a file as its own", async () => {
    const by = await chat([w.opBoard]);
    const headers = commandIn(await instructions(by), "Push a file/image").match(/-H "[^"]+"/g)!.join(" ");
    const made = await inShell(by, `curl -s -X POST "$HUNDREDFOLD_GATEWAY_URL"/api/files ${headers} -H 'Content-Type: application/json' -d '${JSON.stringify(file())}'`);
    expect(await readers(`/api/files/${made.id}`)).toEqual([200, 404]);
  });

  it("delegates, and the session it starts takes its marks", async () => {
    const by = await chat([w.opBoard]);
    const command = commandIn(await instructions(by), "Delegate to another agent").replace('"employee":"..."', '"employee":"alice"').replace("<your-id>", by);
    const child = await inShell(by, command);
    expect(marksOf(child.id), JSON.stringify(child)).toEqual([w.opBoard]);
    expect(await readers(`/api/sessions/${child.id}`)).toEqual([200, 404]);
  });
});

describe("a session that the gateway's token only names", () => {
  it("stores a file as its own, and marks the chat it stores one into", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    for (const extra of [{}, { sessionId: into }]) {
      const made = await call(named(by), "POST", "/api/files", file(extra));
      expect(made.status, made.text).toBe(201);
      expect(await readers(`/api/files/${made.body.id}`)).toEqual([200, 404]);
    }
    expect(marksOf(into)).toEqual([w.opBoard]);
  });

  it.each<[string, (into: string) => [string, string, unknown]]>([
    ["a pushed file", (into) => ["POST", `/api/sessions/${into}/attachments`, file()]],
    ["a message", (into) => ["POST", `/api/sessions/${into}/message`, { message: "words" }]],
    ["a message for later", (into) => ["POST", `/api/sessions/${into}/scheduled-messages`, { message: "words", sendAt: new Date(Date.now() + 3_600_000).toISOString() }]],
  ])("marks the chat it hands %s to", async (_what, request) => {
    const [by, into] = [await chat([w.opBoard], ["user:somebody"]), await chat()];
    const sent = await call(named(by), ...request(into));
    expect(sent.status, sent.text).toBeLessThan(300);
    expect(marksOf(into)).toEqual([w.opBoard]);
    expect(await readers(`/api/sessions/${into}`)).toEqual([200, 404]);
  });

  it("puts everybody behind it behind the chat it writes in", async () => {
    const [by, into] = [await chat([], ["user:somebody"]), await chat()];
    expect((await call(named(by), "POST", `/api/sessions/${into}/attachments`, file())).status).toBe(201);
    expect(peopleOf(into)).toEqual(["@operator", "user:somebody"]);
  });

  it("leaves its marks and its people on a message for later, whose files stay closed once it is sent", async () => {
    const [by, into] = [await chat([], ["user:somebody"]), await chat()];
    const held = await call(await proved(w.opChat), "POST", "/api/files", file());
    const made = await call(named(by), "POST", `/api/sessions/${into}/scheduled-messages`,
      { message: "see this", sendAt: new Date(Date.now() + 3_600_000).toISOString(), attachments: [held.body.id] });
    expect(made.status, made.text).toBe(201);
    expect([marksOf(by), marksOf(into)]).toEqual([[w.opBoard], [w.opBoard]]);
    const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
    const fired = await fireScheduledMessage(made.body.scheduledMessage.id, { connection: () => ({ baseUrl: h.baseUrl, token: GATEWAY_TOKEN }) });
    expect(fired, JSON.stringify(fired)).toMatchObject({ sent: true });
    expect(peopleOf(into)).toEqual(["@operator", "user:somebody"]);
    expect(await readers(`/api/files/${held.body.id}`)).toEqual([200, 404]);
  });

  it("marks the chat whose question it answers", async () => {
    const [by, asker] = [await chat([w.opBoard]), await chat()];
    const asked = await call(await proved(asker), "POST", "/api/decisions", { question: "Which one?", options: [{ label: "This" }, { label: "That" }] });
    expect(asked.status, asked.text).toBe(201);
    const answered = await call(named(by), "POST", `/api/decisions/${asked.body.decision.id}/answer`, { text: "words", surface: "chat" });
    expect(answered.status, answered.text).toBe(200);
    expect(marksOf(asker)).toEqual([w.opBoard]);
  });

  it("marks the chat it gives a title, and not one it changes otherwise", async () => {
    const [by, titled, other] = [await chat([w.opBoard]), await chat(), await chat()];
    expect((await call(named(by), "PATCH", `/api/sessions/${titled}`, { title: "words" })).status).toBe(200);
    expect((await call(named(by), "PATCH", `/api/sessions/${other}`, { fallbackMode: "fallback" })).status).toBe(200);
    expect([marksOf(titled), marksOf(other)]).toEqual([[w.opBoard], []]);
  });

  it("marks the chat whose waiting message it rewrites", async () => {
    const [by, into] = [await chat([w.opBoard]), await chat()];
    const { enqueueQueueItem, getSession } = await import("../../sessions/registry.js");
    const target = getSession(into)!;
    const item = enqueueQueueItem(into, target.sessionKey || target.sourceRef, "before");
    const edited = await call(named(by), "PATCH", `/api/sessions/${into}/queue/${item}`, { prompt: "words" });
    expect(edited.status, edited.text).toBe(200);
    expect(marksOf(into)).toEqual([w.opBoard]);
  });

  it("marks the session it starts", async () => {
    const by = await chat([w.opBoard]);
    const child = await call(named(by), "POST", "/api/sessions", { prompt: "words", employee: "alice", parentSessionId: by });
    expect(child.status, child.text).toBe(201);
    expect(marksOf(child.body.id)).toEqual([w.opBoard]);
  });

  it("takes the marks of what it reads", async () => {
    const by = await chat();
    const read = await call(named(by), "GET", `/api/work-items/${w.opTodo}`);
    expect(read.status).toBe(200);
    expect(marksOf(by)).toEqual([w.opBoard]);
  });

  it("takes the marks of a file it gives to another chat, and so does that chat", async () => {
    const [by, into] = [await chat(), await chat()];
    const held = await call(await proved(w.opChat), "POST", "/api/files", file());
    expect((await call(named(by), "POST", `/api/sessions/${into}/message`, { message: "see this", attachments: [held.body.id] })).status).toBeLessThan(300);
    expect([marksOf(by), marksOf(into)]).toEqual([[w.opBoard], [w.opBoard]]);
  });

  it("is told nothing of a board the token does not read, which its name would tell", async () => {
    const noted = await call(named(w.otherChat), "GET", `/api/work-items?parentId=${w.otherTodo}`);
    expect(noted.text).not.toContain(w.otherBoard);
  });

  it("opens nothing: the call reads what the token reads, whoever it names", async () => {
    expect((await call(await proved(w.otherChat), "GET", `/api/sessions/${w.otherChat}`)).status).toBe(200);
    expect((await call(named(w.otherChat), "GET", `/api/sessions/${w.otherChat}`)).status).toBe(404);
    expect((await call(named(w.otherChat), "GET", `/api/work-items/${w.otherTodo}`)).status).toBe(404);
  });
});

describe("a person's own write", () => {
  it("is as open as it was, with no session named, one that is not there, or the name sent from a browser", async () => {
    const marked = await chat([w.opBoard]);
    const cookie = { cookie: w.op.cookie };
    const ways = [{ bearer: true }, { bearer: true, headers: named("00000000-0000-4000-8000-000000000000") }, cookie, { ...cookie, headers: named(marked) }];
    for (const way of ways) {
      const into = await chat();
      const uploaded = await h.request("POST", "/api/files", { ...way, body: file({ sessionId: into }) });
      const pushed = await h.request("POST", `/api/sessions/${into}/attachments`, { ...way, body: file() });
      const later = await h.request("POST", `/api/sessions/${into}/scheduled-messages`,
        { ...way, body: { message: "words", sendAt: new Date(Date.now() + 3_600_000).toISOString(), attachments: [uploaded.body.id] } });
      expect(later.status, later.text).toBe(201);
      for (const made of [uploaded, pushed]) {
        expect(made.status, made.text).toBe(201);
        expect(await readers(`/api/files/${made.body.id}`)).toEqual([200, 200]);
      }
      expect(marksOf(into)).toEqual([]);
    }
  });
});
