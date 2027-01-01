import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-board-access-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * A member's own chat follows the private-board rule every other chat does: what it has read decides who opens it. While its
 * member is off a board it carries, it is in none of their lists, reads, frames or their other agents' tools; put back on, it
 * is as it was. A chat that never read that board is not touched.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let cleo: Member;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let marks: typeof import("../../calendar/privacy/marks.js");

const PLANNER = "cleos-planner";
const SECRET = "Quillfeather rollout words";

/** A board of its own for each case, so that one case's grant changes reach no other's chats. */
let boards = 0;
async function privateBoard(role: "viewer" | "collaborator" = "viewer"): Promise<{ board: string; todo: string }> {
  const name = `Secret ${++boards}`;
  const made = await h.operator("POST", "/api/boards", { name });
  expect(made.status, made.text).toBeLessThan(300);
  const board = made.body.department as string;
  expect((await h.operator("PATCH", `/api/departments/${board}`, { private: true, confirm: true })).status).toBe(200);
  await invite(board, role);
  const todo = await h.operator("POST", "/api/work-items", { title: `${SECRET} ${boards}`, department: board });
  expect(todo.status, todo.text).toBe(201);
  return { board, todo: todo.body.workItem.id as string };
}
async function invite(board: string, role: "viewer" | "collaborator"): Promise<void> {
  const sent = await h.operator("POST", `/api/boards/${board}/invites`, { email: cleo.email, role });
  expect(sent.status, sent.text).toBe(200);
}
const remove = async (board: string): Promise<void> => {
  const gone = await h.operator("DELETE", `/api/boards/${board}/members/${cleo.userId}`);
  expect(gone.status, gone.text).toBe(200);
};

function heldChat(title: string, employee = PLANNER): string {
  const person = `user:${cleo.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  const id = registry.createSession({
    engine: "claude", source: "web", sourceRef: `board-access:${Math.random()}`, sessionKey: `board-access:${Math.random()}`, employee, held: grant, people: [person], title,
  } as never).id;
  registry.insertMessage(id, "user", `${title}: hello`);
  return id;
}
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
/** A chat whose agent read the Todo, and said what it said. */
async function chatThatRead(todo: string, title: string): Promise<string> {
  const chat = heldChat(title);
  const read = await tool(chat, "GET", `/api/work-items/${todo}`);
  expect(read.status, read.text).toBe(200);
  registry.insertMessage(chat, "assistant", read.body.workItem.title);
  return chat;
}

const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);
/** What is kept of these words, in any place a session is handed them. */
const stored = (words: string): number[] => [
  "SELECT COUNT(*) FROM sessions WHERE prompt_excerpt LIKE ?", "SELECT COUNT(*) FROM messages WHERE content LIKE ?",
  "SELECT COUNT(*) FROM queue_items WHERE prompt LIKE ?", "SELECT COUNT(*) FROM callback_deliveries WHERE payload LIKE ?",
].map((sql) => h.db.prepare(sql).pluck().get(`%${words}%`) as number);
/** `act`, while no session can be marked with `board`. */
async function withNoMarksOf<T>(board: string, act: () => Promise<T>): Promise<T> {
  h.db.exec(`CREATE TRIGGER test_no_marks BEFORE INSERT ON session_private_marks WHEN NEW.department = '${board.replaceAll("'", "''")}' BEGIN SELECT RAISE(ABORT, 'no marks'); END`);
  try {
    return await act();
  } finally {
    h.db.exec("DROP TRIGGER test_no_marks");
  }
}
async function ownTodo(title: string): Promise<string> {
  const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  const made = await h.as(cleo, "POST", `/api/member/boards/${own}/todos`, { title });
  expect(made.status, made.text).toBeLessThan(300);
  return made.body.workItem.id as string;
}
/** A chat this one started: its reply and its sends go back to its parent. */
function childOf(parent: string, title: string): string {
  const child = heldChat(title);
  h.db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(parent, child);
  return child;
}
const queued = (id: string): number => h.db.prepare("SELECT COUNT(*) FROM queue_items WHERE session_id = ? AND status = 'pending'").pluck().get(id) as number;
/** The gateway's own sends come back to this harness. */
async function pointDeliveriesHere(): Promise<void> {
  const { GATEWAY_INFO_FILE } = await import("../../shared/paths.js");
  const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
  fs.writeFileSync(GATEWAY_INFO_FILE, JSON.stringify({ port: Number(new URL(h.baseUrl).port), host: "127.0.0.1", token: GATEWAY_TOKEN, pid: process.pid }));
  const queue = h.context.sessionManager.getQueue();
  for (const name of ["releaseCallbackDrain", "holdForCallbackDrain", "hasInFlightItem", "isRunning", "isPaused", "clearCancelled"]) queue[name] ??= () => false;
  (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
}
const listed = async (query = ""): Promise<string[]> => ((await mine("GET", `/api/member/chats${query}`)).body.chats as Array<{ id: string }>).map((chat) => chat.id);
const NOT_THERE = () => mine("GET", "/api/member/chats/11111111-2222-4333-8444-555555555555");

/** The chat answers the member as an id nobody made, on every route that names it. */
async function expectClosed(chat: string): Promise<void> {
  const none = await NOT_THERE();
  expect(await listed()).not.toContain(chat);
  const calls: Array<[string, string, unknown?]> = [
    ["GET", ""], ["POST", "/message", { message: "again" }], ["POST", "/stop", {}], ["POST", "/archive", {}],
  ];
  for (const [method, suffix, body] of calls) {
    const reply = await mine(method, `/api/member/chats/${chat}${suffix}`, body);
    expect({ status: reply.status, text: reply.text }, `${method} ${suffix}`).toEqual({ status: none.status, text: none.text });
  }
}
async function expectOpen(chat: string): Promise<void> {
  expect(await listed()).toContain(chat);
  const opened = await mine("GET", `/api/member/chats/${chat}`);
  expect(opened.status, opened.text).toBe(200);
}

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  cleo = await h.join("cleo-board@example.test", "viewer", "ops", "Cleo");
  const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, own, `user:${cleo.userId}`, PLANNER);
  await w.reloadOrg(h);
  expect((await h.operator("PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  marks = await import("../../calendar/privacy/marks.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

describe("a member's own chat and the private boards it read", () => {
  it("is marked by what its agent's tools read", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "marked");
    expect(marks.boardsOfSession(h.db, chat)).toContain(board);
  });

  it("is marked by a plain list that returns the board's Todos", async () => {
    const { board } = await privateBoard();
    const chat = heldChat("listing");
    expect(marks.boardsOfSession(h.db, chat)).not.toContain(board);
    expect((await tool(chat, "GET", "/api/work-items")).status).toBe(200);
    expect(marks.boardsOfSession(h.db, chat)).toContain(board);
  });

  it("closes while the member is off the board, on every route, and opens again when they are put back", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "closing");
    const never = heldChat("never read it");
    await expectOpen(chat);
    await remove(board);
    await expectClosed(chat);
    await expectOpen(never);
    await invite(board, "viewer");
    await expectOpen(chat);
  });

  it("stays open through a change of role, since any role reads the board", async () => {
    const { board, todo } = await privateBoard("collaborator");
    const chat = await chatThatRead(todo, "role change");
    expect((await h.operator("PATCH", `/api/boards/${board}/members/${cleo.userId}`, { role: "viewer" })).status).toBe(200);
    await expectOpen(chat);
  });

  it("is open while the board is, and closes when it is made private again without the member", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "reopened board");
    expect((await h.operator("PATCH", `/api/departments/${board}`, { private: false, confirm: true })).status).toBe(200);
    await remove(board);
    await expectOpen(chat);
    expect((await h.operator("PATCH", `/api/departments/${board}`, { private: true, confirm: true })).status).toBe(200);
    await expectClosed(chat);
  });

  it("pages its list over the chats it may show, leaving none out and saying no more than there are", async () => {
    const { board, todo } = await privateBoard();
    const shown = [heldChat("page one"), heldChat("page two")];
    const hidden = await chatThatRead(todo, "page hidden");
    shown.push(heldChat("page three"));
    await remove(board);
    const all: string[] = [];
    let query = "?limit=1";
    for (let turns = 0; turns < 50; turns++) {
      const page = (await mine("GET", `/api/member/chats${query}`)).body;
      expect(page.chats).toHaveLength(page.hasMore ? 1 : page.chats.length);
      all.push(...page.chats.map((chat: { id: string }) => chat.id));
      if (!page.next) break;
      query = `?limit=1&before=${encodeURIComponent(page.next.before)}&beforeId=${page.next.beforeId}`;
    }
    expect(all).toEqual(expect.arrayContaining(shown));
    expect(all).not.toContain(hidden);
    expect(all).toEqual(await listed("?limit=200"));
  });

  it("is not on the member's live feed while closed", async () => {
    const { chatFrameFor, readChatEvent } = await import("../member-chat-feed.js");
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "feed");
    const frames = () => ["session:updated", "session:delta"].map((event) =>
      chatFrameFor(h.db, cleo.userId, readChatEvent(event, { sessionId: chat, type: "text", content: SECRET })!));
    expect(frames().every(Boolean)).toBe(true);
    await remove(board);
    expect(frames()).toEqual([undefined, undefined]);
    await invite(board, "viewer");
    expect(frames().every(Boolean)).toBe(true);
  });

  it("is not read, or listed, by the member's agents either", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "read by a colleague");
    const other = heldChat("asking");
    const read = () => tool(other, "GET", `/api/sessions/${chat}`);
    const list = () => tool(other, "GET", `/api/sessions?group=${PLANNER}&limit=200`);
    await remove(board);
    expect((await read()).status).toBe(404);
    expect((await list()).text).not.toContain(chat);
    await invite(board, "viewer");
    expect((await list()).text).toContain(chat);
    expect((await read()).status).toBe(200);
    // And having read it, the asking chat carries what it carries.
    expect(marks.boardsOfSession(h.db, other)).toContain(board);
    await remove(board);
    await expectClosed(other);
  });

  it("hands its marks to the chat its agent starts", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "starting another");
    const started = await tool(chat, "POST", "/api/sessions", { prompt: "take this on", employee: PLANNER });
    expect(started.status, started.text).toBe(201);
    expect(marks.boardsOfSession(h.db, started.body.id)).toContain(board);
    await remove(board);
    await expectClosed(started.body.id);
  });

  it("starts no chat where its marks cannot be written", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "starting with no marks");
    const before = stored("take this on unmarked");
    const refused = await withNoMarksOf(board, () => tool(chat, "POST", "/api/sessions", { prompt: "take this on unmarked", employee: PLANNER }));
    expect(refused.status, refused.text).toBe(500);
    expect(stored("take this on unmarked")).toEqual(before);
  });

  it("hands its marks to the delegate in the write that makes it", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "delegating");
    const delegate = (task: string) => tool(chat, "POST", "/api/delegations", { task, employee: PLANNER });
    const before = stored("hand this over unmarked");
    const refused = await withNoMarksOf(board, () => delegate("hand this over unmarked"));
    expect(refused.status, refused.text).toBe(500);
    // The Todo is made, as on the ordinary route; no session holds the words.
    expect(stored("hand this over unmarked")).toEqual(before);
    const made = await delegate("hand this over");
    expect(made.status, made.text).toBe(201);
    expect(marks.boardsOfSession(h.db, made.body.sessionId)).toContain(board);
    await remove(board);
    await expectClosed(made.body.sessionId);
  });

  it("hands its marks to the chat it starts on a Todo it wrote", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "writing then starting");
    const made = await tool(chat, "POST", "/api/work-items", { title: "Errand of its own", body: "start this unmarked" });
    expect(made.status, made.text).toBe(201);
    const id = made.body.workItem.id as string;
    expect((await tool(chat, "POST", `/api/work-items/${id}/assign`, { assignee: PLANNER })).status).toBe(200);
    const start = () => tool(chat, "POST", `/api/work-items/${id}/dispatch`, {});
    const before = stored("start this unmarked");
    expect((await withNoMarksOf(board, start)).status).toBe(500);
    expect(stored("start this unmarked")).toEqual(before);
    const started = await start();
    expect(started.status, started.text).toBe(201);
    expect(marks.boardsOfSession(h.db, started.body.sessionId)).toContain(board);
    await remove(board);
    await expectClosed(started.body.sessionId);
  });

  it("can delegate a Todo again once a refused start has let it go", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "delegating a todo again");
    const errand = await ownTodo("Errand to retry");
    const delegate = () => tool(chat, "POST", "/api/delegations", { task: "retry this", employee: PLANNER, workItemId: errand });
    expect((await withNoMarksOf(board, delegate)).status).toBe(500);
    const made = await delegate();
    expect(made.status, made.text).toBe(201);
    expect(marks.boardsOfSession(h.db, made.body.sessionId)).toContain(board);
  });

  it("starts the delegate when a keyed delegation is sent again after a start that failed", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "delegating with a key");
    const delegate = () => tool(chat, "POST", "/api/delegations", { task: "keyed errand", employee: PLANNER, idempotencyKey: "keyed-errand" });
    expect((await withNoMarksOf(board, delegate)).status).toBe(500);
    const made = await delegate();
    expect(made.status, made.text).toBe(201);
    expect(made.body.sessionId).toEqual(expect.any(String));
    expect(marks.boardsOfSession(h.db, made.body.sessionId)).toContain(board);
    // Sent once more, it is answered as the start was, and nothing more is made.
    const again = await delegate();
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, sessionId: made.body.sessionId, workItemId: made.body.workItemId });
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE body = 'keyed errand'").pluck().get()).toBe(1);
  });

  it.each([
    { left: "closed", change: "UPDATE work_items SET status = 'done' WHERE id = ?" },
    { left: "blocked", change: "UPDATE work_items SET status = 'blocked' WHERE id = ?" },
    { left: "given to nobody", change: "UPDATE work_items SET assignee = NULL WHERE id = ?" },
  ])("starts nothing for a keyed delegation sent again once its Todo was $left", async ({ left, change }) => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, `delegating then ${left}`);
    const task = `errand that was ${left}`;
    const delegate = () => tool(chat, "POST", "/api/delegations", { task, employee: PLANNER, idempotencyKey: `key-${left}` });
    expect((await withNoMarksOf(board, delegate)).status).toBe(500);
    const errand = h.db.prepare("SELECT id FROM work_items WHERE body = ?").pluck().get(task) as string;
    h.db.prepare(change).run(errand);
    const again = await delegate();
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, sessionId: null, workItemId: errand });
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE work_item_id = ?").pluck().get(errand)).toBe(0);
  });

  it("hands its marks to the delegate's chat already on the Todo, in the write that stores the brief", async () => {
    const { board, todo } = await privateBoard();
    await pointDeliveriesHere();
    const errand = await ownTodo("Errand taken up twice");
    const delegate = (from: string, task: string) => tool(from, "POST", "/api/delegations", { task, employee: PLANNER, workItemId: errand });
    const first = await delegate(heldChat("first to delegate"), "start on it");
    expect(first.status, first.text).toBe(201);
    const theirs = first.body.sessionId as string;
    // The delegate finished and the Todo came back for review: the next brief goes into the chat they already have on it.
    registry.updateSession(theirs, { status: "idle" });
    h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(errand);
    h.db.prepare("DELETE FROM work_item_claims WHERE work_item_id = ?").run(errand);
    const chat = await chatThatRead(todo, "delegating into it");
    const before = stored("carry this on");
    expect((await withNoMarksOf(board, () => delegate(chat, "carry this on"))).status).toBe(500);
    expect(stored("carry this on")).toEqual(before);
    const landed = await delegate(chat, "carry this on");
    expect(landed.status, landed.text).toBe(201);
    expect(landed.body.sessionId).toBe(theirs);
    expect(marks.boardsOfSession(h.db, theirs)).toContain(board);
    await remove(board);
    await expectClosed(theirs);
  });

  it("hands its marks to a chat its agent writes into", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "writing into another");
    const other = heldChat("written to");
    await pointDeliveriesHere();
    const sent = await tool(chat, "POST", `/api/sessions/${other}/message`, { message: "news for you" });
    expect(sent.status, sent.text).toBe(200);
    expect(marks.boardsOfSession(h.db, other)).toContain(board);
  });

  it("carrying only the member's personal board is never closed to them", async () => {
    const { board } = await privateBoard();
    const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    const chat = heldChat("own board only");
    expect(marks.boardsOfSession(h.db, chat)).toEqual([own]);
    await remove(board);
    await expectOpen(chat);
  });

  it("is not the work a Todo links to, and takes no wake, while closed", async () => {
    const { canMessageSession } = await import("../../work-items/employee-sessions.js");
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "work on a todo");
    const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    const made = await h.as(cleo, "POST", `/api/member/boards/${own}/todos`, { title: "Own errand" });
    expect(made.status, made.text).toBeLessThan(300);
    const errand = made.body.workItem.id as string;
    h.db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = 'execute' WHERE id = ?").run(errand, chat);
    const work = async (): Promise<string[]> => ((await mine("GET", `/api/member/todos/${errand}`)).body.employeeWork as Array<{ chat: string }>).map((entry) => entry.chat);
    expect(await work()).toEqual([chat]);
    expect(canMessageSession(registry.getSession(chat)!)).toBe(true);
    await remove(board);
    expect(await work()).toEqual([]);
    expect(canMessageSession(registry.getSession(chat)!)).toBe(false);
    await invite(board, "viewer");
    expect(await work()).toEqual([chat]);
    expect(canMessageSession(registry.getSession(chat)!)).toBe(true);
  });

  it("refuses a request whose body arrives after the member was taken off the board", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "slow body");
    const url = `/api/member/chats/${chat}/archive`;
    let finish!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
        finish = () => { controller.enqueue(new TextEncoder().encode("}")); controller.close(); };
      },
    });
    const reading = h.bodyReadStarted(url);
    const sent = fetch(`${h.baseUrl}${url}`, { method: "POST", headers: { cookie: cleo.cookie, "content-type": "application/json" }, body, duplex: "half" } as RequestInit);
    await reading;
    await remove(board);
    finish();
    const reply = await sent;
    expect(reply.status).toBe(404);
    expect(await reply.text()).not.toContain("slow body");
    expect(registry.getSession(chat)!.archivedAt).toBeFalsy();
  });

  it("has the member's open pages read again when a board it carries is opened or made private", async () => {
    const { board, todo } = await privateBoard();
    await chatThatRead(todo, "open page");
    await remove(board);
    const heard: string[] = [];
    const socket = { readyState: 1, send: (data: string) => { heard.push(data); }, close: () => {} };
    h.rt.memberSockets.add(socket, cleo.sessionId);
    try {
      for (const isPrivate of [false, true]) {
        heard.length = 0;
        expect((await h.operator("PATCH", `/api/departments/${board}`, { private: isPrivate, confirm: true })).status).toBe(200);
        const frames = heard.map((data) => JSON.parse(data) as { event: string; payload: { entity?: string } });
        expect(frames.map((frame) => frame.payload.entity), String(isPrivate)).toContain("access");
        expect(heard.join()).not.toContain(board);
      }
      // A board none of their chats carries says nothing to them.
      const other = (await h.operator("POST", "/api/boards", { name: "Unrelated" })).body.department as string;
      heard.length = 0;
      expect((await h.operator("PATCH", `/api/departments/${other}`, { private: true, confirm: true })).status).toBe(200);
      expect(heard).toEqual([]);
    } finally {
      h.rt.memberSockets.remove(socket);
    }
  });

  it("takes no send or stop from the member's other agents while closed, and the answer names no board", async () => {
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "written into");
    const child = childOf(chat, "its child");
    const other = heldChat("unrelated");
    const send = () => tool(child, "POST", `/api/sessions/${chat}/message`, { message: "news" });
    expect((await send()).status).toBe(200);
    const waiting = queued(chat);
    await remove(board);
    const nobody = "11111111-2222-4333-8444-555555555555";
    for (const reply of [await send(), await tool(other, "POST", `/api/sessions/${chat}/stop`, {}), await tool(child, "POST", `/api/sessions/${chat}/stop`, {})]) {
      expect(reply.status, reply.text).toBe(404);
      expect(reply.text).toBe((await tool(other, "GET", `/api/sessions/${nobody}`)).text);
      expect(reply.text).not.toContain(board);
    }
    expect(queued(chat)).toBe(waiting);
    await invite(board, "viewer");
    expect((await tool(other, "POST", `/api/sessions/${chat}/stop`, {})).status).toBe(200);
  });

  it("starts no turn while closed, whatever queued it", async () => {
    const { runIfHeld } = await import("../../sessions/held/central.js");
    const { CONFIG_PATH } = await import("../../shared/paths.js");
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, "gateway:\n  port: 7799\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: sonnet\n");
    const { board, todo } = await privateBoard();
    const chat = await chatThatRead(todo, "turn");
    const run = vi.fn(async () => ({ sessionId: "e1", result: "answered" }));
    const turn = () => runIfHeld("claude", { sessionId: chat, prompt: "go on" } as never, run);
    expect((await turn())!.result).toBe("answered");
    await remove(board);
    const refused = await turn();
    expect(refused!.error).toContain("closed while you are off a private board");
    expect(refused!.error).not.toContain(board);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("is handed no reply of a child's while closed", async () => {
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    await pointDeliveriesHere();
    const reply = async (open: boolean): Promise<{ status: string; words: number }> => {
      const { board, todo } = await privateBoard();
      const chat = await chatThatRead(todo, `reply ${open}`);
      const child = childOf(chat, `replying ${open}`);
      registry.updateSession(child, { attemptToken: "attempt-1" });
      if (!open) await remove(board);
      await notifyParentSessionAndWait(registry.getSession(child)!, { result: "the child's answer" }, { alwaysNotify: true });
      const status = (): string => h.db.prepare("SELECT status FROM callback_deliveries WHERE target_session_id = ?").pluck().get(chat) as string;
      for (let i = 0; i < 50 && status() === "pending"; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      return { status: status(), words: queued(chat) };
    };
    expect(await reply(true)).toEqual({ status: "accepted", words: expect.any(Number) });
    expect(await reply(false)).toEqual({ status: "dead_letter", words: 0 });
  });

  it("does not push older open chats off the end of its agents' list", async () => {
    const { board, todo } = await privateBoard();
    const scribe = "cleos-lister";
    const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, own, `user:${cleo.userId}`, scribe);
    await w.reloadOrg(h);
    const open = heldChat("older and open", scribe);
    const closed = heldChat("newer and closed", scribe);
    expect((await tool(closed, "GET", `/api/work-items/${todo}`)).status).toBe(200);
    h.db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", open);
    const asking = heldChat("asking for the list");
    await remove(board);
    const listedFor = await tool(asking, "GET", `/api/sessions?group=${scribe}&limit=1`);
    expect((listedFor.body as Array<{ id: string }>).map((row) => row.id)).toEqual([open]);
  });

  it("is still ended when its agent is removed, closed or not", async () => {
    const { board, todo } = await privateBoard();
    const other = "cleos-scribe";
    const own = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, own, `user:${cleo.userId}`, other);
    await w.reloadOrg(h);
    const chat = heldChat("its agent is removed", other);
    expect((await tool(chat, "GET", `/api/work-items/${todo}`)).status).toBe(200);
    registry.updateSession(chat, { status: "running" });
    await remove(board);
    expect((await mine("DELETE", `/api/member/employees/${other}`)).status).toBe(200);
    expect(registry.getSession(chat)!.status).not.toBe("running");
  });
});
