import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNotes, makeNote, markNote, notesOf, shareNote, unshareNote } from "../../calendar/__tests__/note-marks-fixture.js";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-marks-member-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * T014 (specs/025-notes-canvas, P8, FR-032) on a board member's own chats: in their app, on their socket and for their own
 * agents.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let person: string;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let access: typeof import("../member-chat-access.js");
let feed: typeof import("../member-chat-feed.js");

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-notes@example.test", "collaborator", "ops", "Cleo");
  person = `user:${cleo.userId}`;
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  const board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, board, person, PLANNER);
  await w.makePersonalEmployee(h, board, person, SCRIBE);
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  access = await import("../member-chat-access.js");
  feed = await import("../member-chat-feed.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });
beforeEach(() => clearNotes(h.db));

/** A held chat of the member's employee, made as the gateway makes one, acting for the member. */
function heldChat(employee: string = PLANNER, parent?: string): string {
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  const id = registry.createSession({
    engine: "claude", source: "web", sourceRef: `held:${Math.random()}`, sessionKey: `held:${Math.random()}`, employee,
    held: grant, people: [person], noteBehind: [person], ...(parent ? { parentSessionId: parent } : {}),
  } as never).id;
  h.db.prepare("INSERT INTO session_requesters (session_id, person, source, scope_board, created_at) VALUES (?, ?, 'started', NULL, ?)")
    .run(id, person, new Date().toISOString());
  return id;
}

const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);
/** A request made as a held session, the way its tool server makes one. */
const as = (id: string, method: string, url: string, body?: unknown) => h.request(method, url, {
  bearer: true,
  headers: {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  },
  ...(body === undefined ? {} : { body }),
});
const listed = async (): Promise<string[]> => ((await mine("GET", "/api/member/chats")).body.chats as Array<{ id: string }>).map((c) => c.id);
const onSocket = (id: string) => feed.chatFrameFor(h.db, cleo.userId, { kind: "delta", sessionId: id, type: "text", content: "Heron" });

describe("a member's own chat marked by a note", () => {
  it("is theirs while they may read the note, and not there once it is taken back", async () => {
    const note = makeNote(h.db, { sharedWith: [person] });
    const id = heldChat();
    registry.insertMessage(id, "assistant", "Heron");
    markNote(h.db, id, note);
    expect((await mine("GET", `/api/member/chats/${id}`)).status).toBe(200);
    expect(await listed()).toContain(id);
    expect(onSocket(id)).toBeDefined();

    unshareNote(h.db, note, person);
    for (const [method, url, body] of [["GET", `/api/member/chats/${id}`], ["POST", `/api/member/chats/${id}/message`, { message: "more" }],
      ["POST", `/api/member/chats/${id}/stop`, {}], ["POST", `/api/member/chats/${id}/archive`, {}]] as const) {
      expect((await mine(method, url, body)).status, url).toBe(404);
    }
    expect(await listed()).not.toContain(id);
    expect(onSocket(id)).toBeUndefined();
    expect(access.ownChatOf(h.db, cleo.userId, id)).toBeUndefined();
    // The gateway still knows it as theirs, so that removing the employee stops it.
    expect(access.chatHeldFor(h.db, cleo.userId, id)?.id).toBe(id);

    shareNote(h.db, note, person);
    expect((await mine("GET", `/api/member/chats/${id}`)).status).toBe(200);
  });

  it("is stopped with the rest when its employee is removed, though they may not open it", async () => {
    const board = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, person, "cleos-temp");
    await w.reloadOrg(h);
    const id = heldChat("cleos-temp");
    markNote(h.db, id, makeNote(h.db, { owner: "@operator" }));
    registry.updateSession(id, { status: "running" });
    expect(access.chatHeldFor(h.db, cleo.userId, id)?.id).toBe(id);
    expect((await mine("GET", `/api/member/chats/${id}`)).status).toBe(404);
    expect((await mine("DELETE", "/api/member/employees/cleos-temp")).status).toBe(200);
    expect(registry.getSession(id)?.status).not.toBe("running");
  });

  it("takes no turn, no delivery and no Todo wake while they may not read the note", async () => {
    const { runIfHeld } = await import("../../sessions/held/central.js");
    const { chatStandingRefusal } = await import("../../gateway/own-delivery.js");
    const { canMessageSession } = await import("../../work-items/employee-sessions.js");
    const { CONFIG_PATH } = await import("../../shared/paths.js");
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, "gateway:\n  port: 7799\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: sonnet\n");
    const note = makeNote(h.db, { sharedWith: [person] });
    const id = heldChat();
    markNote(h.db, id, note);
    const run = vi.fn(async () => ({ sessionId: "e1", result: "answered" }));
    const asked = async () => ({
      turn: (await runIfHeld("claude", { sessionId: id, prompt: "go on" } as never, run))!,
      delivery: chatStandingRefusal(registry.getSession(id)!),
      wake: canMessageSession(registry.getSession(id)!),
    });
    expect(await asked()).toEqual({ turn: expect.objectContaining({ result: "answered" }), delivery: undefined, wake: true });

    unshareNote(h.db, note, person);
    const closed = await asked();
    expect(closed.turn.error).toContain("may not read a note it has read");
    expect(closed.delivery).toContain("may not read a note it carries");
    expect(closed.wake).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);

    shareNote(h.db, note, person);
    expect((await asked()).wake).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);

    // Taken back between the two tries of one turn: the second does not reach the engine.
    const takenBack = vi.fn(async () => {
      unshareNote(h.db, note, person);
      return { sessionId: "e1", result: "", error: "x", held: { kind: "missing" as const, reason: "slow", engine: "claude" as const, version: "9.9.9" } };
    });
    const retried = await runIfHeld("claude", { sessionId: id, prompt: "go on" } as never, takenBack);
    expect(takenBack).toHaveBeenCalledTimes(1);
    expect(retried!.error).toContain("may not read a note it has read");
  });

  it("leaves a page of the list a full page", async () => {
    const first = heldChat();
    const kept = heldChat();
    const second = heldChat();
    markNote(h.db, kept, makeNote(h.db));
    for (const [id, at] of [[first, "2027-03-03T00:00:00.000Z"], [kept, "2027-03-02T00:00:00.000Z"], [second, "2027-03-01T00:00:00.000Z"]]) {
      h.db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(at, id);
    }
    const page = (await mine("GET", "/api/member/chats?limit=2")).body as { chats: Array<{ id: string }> };
    expect(page.chats.map((c) => c.id)).toEqual([first, second]);
  });
});

describe("an owner's own agent writing into a chat with somebody else behind it", () => {
  it("is told why only while no note keeps the chat from it", async () => {
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    const acting = (employee: string, behind: string): string => {
      const id = registry.createSession({ engine: "claude", source: "web", sourceRef: `note:${Math.random()}`, sessionKey: `note:${Math.random()}`, employee, people: [behind] } as never).id;
      recordRequester(h.db, id, { person: "@operator", source: "started", scopeBoard: null });
      return id;
    };
    const planner = acting(s.planner, "@operator");
    const theirs = acting("alice", s.other.slot);
    const send = async () => {
      const reply = await as(planner, "POST", `/api/sessions/${theirs}/message`, { message: "news" });
      return [reply.status, reply.body.error as string];
    };
    expect(await send()).toEqual([409, expect.stringContaining("Start a new chat for it")]);
    markNote(h.db, theirs, makeNote(h.db, { owner: s.other.slot }));
    expect(await send()).toEqual([404, "Not found"]);
  });
});

describe("a member's own agent", () => {
  it("is not given a chat its person may not read, by reading or listing it", async () => {
    const theirs = heldChat(SCRIBE);
    const reader = heldChat();
    registry.insertMessage(theirs, "assistant", "Heron");
    markNote(h.db, theirs, makeNote(h.db));
    const read = await as(reader, "GET", `/api/sessions/${theirs}`);
    expect([read.status, read.text.includes("Heron")]).toEqual([404, false]);
    expect((await as(reader, "GET", `/api/sessions?group=${SCRIBE}`)).text).not.toContain(theirs);
    for (const [url, body] of [[`/api/sessions/${theirs}/message`, { message: "more" }], [`/api/sessions/${theirs}/stop`, {}]] as const) {
      expect((await as(reader, "POST", url, body)).status, url).toBe(404);
    }
    expect(notesOf(h.db, reader)).toEqual([]);
  });

  it("takes the mark of a chat it reads, and of a child it is told of", async () => {
    const note = makeNote(h.db, { sharedWith: [person] });
    const reader = heldChat();
    const sibling = heldChat(SCRIBE);
    const child = heldChat(SCRIBE, reader);
    markNote(h.db, sibling, note);
    expect((await as(reader, "GET", `/api/sessions/${sibling}`)).status).toBe(200);
    expect(notesOf(h.db, reader)).toEqual([note]);

    const lister = heldChat();
    h.db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(lister, child);
    markNote(h.db, child, note);
    expect((await as(lister, "GET", `/api/sessions/${lister}/children`)).text).toContain(child);
    expect(notesOf(h.db, lister)).toEqual([note]);
  });

  it("leaves a marked chat out of a list by employee, which names no chat", async () => {
    const reader = heldChat();
    const sibling = heldChat(SCRIBE);
    markNote(h.db, sibling, makeNote(h.db, { sharedWith: [person] }));
    expect((await as(reader, "GET", `/api/sessions?group=${SCRIBE}`)).text).not.toContain(sibling);
    expect(notesOf(h.db, reader)).toEqual([]);
  });

  const WAYS: Array<[string, string, object]> = [
    ["the chat it starts", "/api/sessions", { prompt: "from the note", employee: SCRIBE }],
    ["the chat that takes a task it delegates", "/api/delegations", { task: "from the note", employee: SCRIBE }],
  ];
  const starterThatRead = (): { note: string; starter: string } => {
    const note = makeNote(h.db, { sharedWith: [person] });
    const starter = heldChat();
    markNote(h.db, starter, note);
    return { note, starter };
  };

  it.each(WAYS)("hands its marks to %s before anything is told of it", async (_name, url, body) => {
    const { note, starter } = starterThatRead();
    const emit = h.context.emit;
    const told: string[][] = [];
    h.context.emit = (event: string, payload: { sessionId?: string }) => {
      if (payload.sessionId && payload.sessionId !== starter) told.push(notesOf(h.db, payload.sessionId));
      emit?.(event, payload);
    };
    let reply;
    try {
      reply = await as(starter, "POST", url, body);
    } finally {
      h.context.emit = emit;
    }
    expect(reply.status, reply.text).toBe(201);
    expect(notesOf(h.db, reply.body.sessionId ?? reply.body.id)).toEqual([note]);
    expect(told.length).toBeGreaterThan(0);
    for (const seen of told) expect(seen).toEqual([note]);
  });

  it.each(WAYS)("gives %s nothing when the mark can't be written", async (_name, url, body) => {
    const { starter } = starterThatRead();
    const stored = () => h.db.prepare("SELECT COUNT(*) FROM messages WHERE content LIKE '%from the note%'").pluck().get();
    const before = stored();
    h.db.exec("CREATE TEMP TRIGGER no_marks BEFORE INSERT ON session_note_marks BEGIN SELECT RAISE(ABORT, 'marks cannot be written'); END");
    try {
      expect((await as(starter, "POST", url, body)).status).toBeGreaterThanOrEqual(500);
    } finally {
      h.db.exec("DROP TRIGGER no_marks");
    }
    expect(stored()).toBe(before);
  });
});

describe("a member's own agent handing its chat's words to another chat", () => {
  const WORDS = "Bittern words";
  const holding = (table: string, column: string): number =>
    h.db.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${column} LIKE ?`).pluck().get(`%${WORDS}%`) as number;
  const kept = () => [h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get(), holding("messages", "content"),
    holding("queue_items", "prompt"), holding("callback_deliveries", "payload")];
  function marked(): { chat: string; note: string } {
    const note = makeNote(h.db, { sharedWith: [person] });
    const chat = heldChat();
    markNote(h.db, chat, note);
    return { chat, note };
  }
  /** Refused, with nothing of the words kept, where no chat but the writer's can be marked. */
  async function storesNothingUnmarked(chat: string, send: () => Promise<{ status: number }>): Promise<void> {
    const before = kept();
    h.db.exec(`CREATE TRIGGER test_no_note_mark BEFORE INSERT ON session_note_marks WHEN NEW.session_id != '${chat}' BEGIN SELECT RAISE(ABORT, 'no mark'); END`);
    try {
      expect((await send()).status).toBe(500);
    } finally {
      h.db.exec("DROP TRIGGER test_no_note_mark");
    }
    expect(kept()).toEqual(before);
  }

  it("marks the chat it starts", async () => {
    const { chat, note } = marked();
    const start = () => as(chat, "POST", "/api/sessions", { prompt: WORDS, employee: SCRIBE });
    await storesNothingUnmarked(chat, start);
    const started = await start();
    expect(started.status, started.text).toBe(201);
    expect(notesOf(h.db, started.body.id)).toEqual([note]);
  });

  it("marks the chat a Todo of its words is started in", async () => {
    const { chat, note } = marked();
    const todoOfItsWords = async (): Promise<() => ReturnType<typeof as>> => {
      const made = await as(chat, "POST", "/api/work-items", { title: "errand", body: WORDS });
      expect(made.status, made.text).toBeLessThan(300);
      const id = made.body.workItem.id as string;
      expect((await as(chat, "POST", `/api/work-items/${id}/assign`, { assignee: SCRIBE })).status).toBe(200);
      return () => as(chat, "POST", `/api/work-items/${id}/dispatch`, {});
    };
    await storesNothingUnmarked(chat, await todoOfItsWords());
    const started = await (await todoOfItsWords())();
    expect(started.status, started.text).toBe(201);
    expect(notesOf(h.db, started.body.sessionId)).toEqual([note]);
  });

  it("marks the delegate's new chat", async () => {
    const { chat, note } = marked();
    const delegate = () => as(chat, "POST", "/api/delegations", { task: WORDS, employee: SCRIBE });
    await storesNothingUnmarked(chat, delegate);
    const made = await delegate();
    expect(made.status, made.text).toBe(201);
    expect(notesOf(h.db, made.body.sessionId)).toEqual([note]);
  });

  /** A Todo whose delegate finished and that came back for review, with the chat the delegate already has on it. */
  async function cameBack(): Promise<{ sessionId: string; workItemId: string }> {
    const first = await as(heldChat(), "POST", "/api/delegations", { task: "start on it", employee: SCRIBE });
    expect(first.status, first.text).toBe(201);
    const { sessionId, workItemId } = first.body as { sessionId: string; workItemId: string };
    h.db.prepare("UPDATE sessions SET status = 'idle' WHERE id = ?").run(sessionId);
    h.db.prepare("DELETE FROM queue_items WHERE session_id = ?").run(sessionId);
    h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(workItemId);
    return { sessionId, workItemId };
  }
  const carryOn = (chat: string, workItemId: string) => () => as(chat, "POST", "/api/delegations", { workItemId, task: WORDS, employee: SCRIBE });

  it("marks the delegate's chat already on the Todo, when the next brief goes into it", async () => {
    const { chat, note } = marked();
    await storesNothingUnmarked(chat, carryOn(chat, (await cameBack()).workItemId));
    const todo = await cameBack();
    const landed = await carryOn(chat, todo.workItemId)();
    expect(landed.status, landed.text).toBe(201);
    expect(landed.body.sessionId).toBe(todo.sessionId);
    expect(notesOf(h.db, todo.sessionId)).toEqual([note]);
  });
});
