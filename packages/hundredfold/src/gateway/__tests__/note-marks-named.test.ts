import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy } from "../../calendar/__tests__/private-boards-fixture.js";
import { clearNotes, makeNote, markNote, notesOf } from "../../calendar/__tests__/note-marks-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * A call with the gateway's token that names the session it comes from (a session's shell) stays the operator's in all it
 * may do, and hands on that session's note marks with what it hands on, as it does its board marks
 * (specs/025-notes-canvas, P8; named-session.ts). Beside it, the one ordering the shared write does not give: a pushed
 * file's chat is marked before the file is stored.
 */

const startTitleGeneration = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../sessions/title-generation.js", () => ({ startTitleGeneration }));

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
}, 60_000);
afterAll(async () => { await stopRouteHarness(); });

const chat = (): string => registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "insider" }).id;
const inAnHour = (): string => new Date(Date.now() + 3_600_000).toISOString();
const file = { content: Buffer.from("neutral").toString("base64"), filename: "neutral.txt" };

describe("a session named with the gateway's token", () => {
  let note: string;
  let sender: string;
  let named: Record<string, string>;
  beforeEach(() => {
    clearPrivacy(db);
    clearNotes(db);
    note = makeNote(db);
    sender = chat();
    markNote(db, sender, note);
    named = { [identity.NAMED_SESSION_HEADER]: sender };
  });

  const ok = async (method: string, url: string, body: unknown) => {
    const reply = await call(method, url, body, named);
    expect(reply.status, `${method} ${url} ${JSON.stringify(reply.body)}`).toBeLessThan(300);
    return reply.body;
  };

  it("marks who it messages, writes to later, renames and pushes a file to", async () => {
    const [messaged, later, renamed, filed] = [chat(), chat(), chat(), chat()];
    await ok("POST", `/api/sessions/${messaged}/message`, { message: "words" });
    await ok("POST", `/api/sessions/${later}/scheduled-messages`, { message: "words", sendAt: inAnHour() });
    await ok("PATCH", `/api/sessions/${renamed}`, { title: "words" });
    await ok("POST", `/api/sessions/${filed}/attachments`, file);
    for (const target of [messaged, later, renamed, filed]) expect(notesOf(db, target), target).toEqual([note]);
  });

  it("starts a chat that no title model is sent, named or proven", async () => {
    const proven = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: sender,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sender),
    };
    const start = async (headers: Record<string, string>) => {
      startTitleGeneration.mockClear();
      const reply = await call("POST", "/api/sessions", { prompt: "words", employee: "insider" }, headers);
      expect(reply.status, JSON.stringify(reply.body)).toBe(201);
      return { marks: notesOf(db, reply.body.id), titled: startTitleGeneration.mock.calls.length };
    };
    for (const headers of [named, proven]) expect(await start(headers)).toEqual({ marks: [note], titled: 0 });
    // The same call from a chat that has read no note is titled, so the case above is the mark's doing.
    expect(await start({ [identity.NAMED_SESSION_HEADER]: chat() })).toEqual({ marks: [], titled: 1 });
  });

  it("marks who it rewrites a waiting or a queued message for", async () => {
    const [waiting, queued] = [chat(), chat()];
    const made = await ok("POST", `/api/sessions/${waiting}/scheduled-messages`, { message: "hello", sendAt: inAnHour() });
    const key = registry.getSession(queued)!.sessionKey;
    const item = registry.enqueueQueueItem(queued, key, "hello");
    db.prepare("DELETE FROM session_note_marks WHERE session_id = ?").run(waiting);
    await ok("PATCH", `/api/scheduled-messages/${made.scheduledMessage.id}`, { message: "words" });
    await ok("PATCH", `/api/sessions/${queued}/queue/${item}`, { prompt: "words" });
    for (const target of [waiting, queued]) expect(notesOf(db, target), target).toEqual([note]);
  });

  it("marks who it spawns and delegates to, and the chat it stores a file into", async () => {
    const into = chat();
    const spawned = await ok("POST", "/api/sessions", { prompt: "words", employee: "insider" });
    const delegated = await ok("POST", "/api/delegations", { task: "words", employee: "insider" });
    await ok("POST", "/api/files", { ...file, sessionId: into });
    for (const target of [spawned.id, delegated.sessionId, into]) expect(notesOf(db, target), target).toEqual([note]);
  });

  it("marks the chat whose question it answers", async () => {
    const asker = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:asker", employee: "insider" }).id;
    const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id as string;
    (await import("../../work-items/store.js")).linkSession(todo, asker, "operator", "execute");
    (await import("../../work-items/transitions.js")).transition(todo, "executing", "operator", {});
    (await import("../../decisions/service.js")).setDecisionContextProvider(() => context);
    const asked = await call("POST", "/api/decisions", { workItemId: todo, question: "which?", options: [{ label: "yes" }, { label: "no" }] }, {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: asker,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(asker),
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await ok("POST", `/api/decisions/${asked.body.decision.id}/answer`, { option: 1, surface: "needs-you" });
    expect(notesOf(db, asker)).toEqual([note]);
  });

  it("stores no copy at a path of its own", async () => {
    const reply = await call("POST", "/api/files", { ...file, path: path.join(home, "files", "copy.txt") }, named);
    expect(reply.status, JSON.stringify(reply.body)).toBe(400);
    expect(fs.existsSync(path.join(home, "files", "copy.txt"))).toBe(false);
  });
});

describe("a file pushed into a chat by a chat that read a note", () => {
  it("finds the chat marked before the file is stored", async () => {
    clearNotes(db);
    const note = makeNote(db);
    const [pusher, target] = [chat(), chat()];
    markNote(db, pusher, note);
    db.exec("CREATE TEMP TABLE seen (marks INTEGER)");
    db.exec(`CREATE TEMP TRIGGER see AFTER INSERT ON files
      BEGIN INSERT INTO seen SELECT COUNT(*) FROM session_note_marks WHERE session_id = '${target}'; END`);
    try {
      const reply = await call("POST", `/api/sessions/${target}/attachments`, file, { [identity.NAMED_SESSION_HEADER]: pusher });
      expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
      expect(db.prepare("SELECT marks FROM seen").pluck().all()).toEqual([1]);
    } finally {
      db.exec("DROP TRIGGER see");
      db.exec("DROP TABLE seen");
    }
  });
});
