import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-reach-"));

/**
 * T115 (call C94). Who a board member's own employee may talk to, both ways, by every way there is of reaching an employee
 * (message, one for later, a delegation with and without a Todo, a new chat, an assignment, a start, a mention, a `~` tag, a reply and
 * an answer); what its writes set off (nothing: no hook, no start, no wake); what a company employee reads of them; and what the
 * member may do by hand on their own personal board. A repeating Todo that starts one waits for the repeating-work change.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let bo: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let stopRouting: () => void;
let stopHooks: () => void;

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";
const BOS = "bos-planner";
const COMPANY = "alice";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo@example.test", "collaborator", "ops", "Cleo");
  bo = await h.join("bo@example.test", "owner", "ops", "Bo Owner");
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  const boBoard = (await h.as(bo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, PLANNER);
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, SCRIBE);
  await w.makePersonalEmployee(h, boBoard, `user:${bo.userId}`, BOS);
  await w.reloadOrg(h);
  expect((await h.as(cleo, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopHooks?.(); stopRouting?.(); await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
const op = (method: string, url: string, body?: unknown) => h.operator(method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const member = (m: Member, method: string, url: string, body?: unknown) => h.as(m, method, url, body);
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setImmediate(() => setTimeout(resolve, 15))); };
const count = (sql: string, ...args: unknown[]): number => h.db.prepare(sql).pluck().get(...args) as number;

/** A held chat of this member's employee, made as the gateway makes one. */
function heldChat(m: Member, employee: string): string {
  const person = `user:${m.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-reach:${Math.random()}`, sessionKey: `held-reach:${Math.random()}`, employee, held: grant, people: [person],
  } as never).id;
}
/** An ordinary chat of an employee, with whoever is behind it. */
const plainChat = (employee: string, people: string[] = ["@operator"]): string =>
  registry.createSession({ engine: "claude", source: "web", sourceRef: `plain-reach:${Math.random()}`, sessionKey: `plain-reach:${Math.random()}`, employee, people } as never).id;

/** Everything a reach could leave behind, for a target: words in its chat, a delivery to it, a queued message, a session of its employee. */
function leftBehind(target: { chat?: string; employee?: string }): Record<string, number> {
  return {
    messages: target.chat ? count("SELECT COUNT(*) FROM messages WHERE session_id = ?", target.chat) : 0,
    deliveries: target.chat ? count("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?", target.chat) : 0,
    queued: target.chat ? count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", target.chat) : 0,
    sessions: target.employee ? count("SELECT COUNT(*) FROM sessions WHERE employee = ?", target.employee) : 0,
  };
}

/** The employees a held session may not reach, each with a chat of theirs. */
function outsiders(): Array<{ label: string; employee: string; chat: string }> {
  return [
    { label: "a company employee", employee: COMPANY, chat: plainChat(COMPANY) },
    { label: "the operator's planner", employee: s.planner, chat: plainChat(s.planner) },
    { label: "an owner's own employee", employee: s.sams, chat: plainChat(s.sams, [s.other.slot]) },
    { label: "another member's employee", employee: s.members, chat: heldChat(s.member, s.members) },
  ];
}

async function sharedTodo(title: string, assignee?: string): Promise<string> {
  const made = await op("POST", "/api/work-items", { title, department: "ops" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  if (assignee) h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(assignee, id);
  return id;
}
async function personalTodo(title: string): Promise<string> {
  const made = await member(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title });
  expect(made.status, made.text).toBe(201);
  return made.body.workItem.id as string;
}

describe("a held session tries to reach others, by every way there is", () => {
  it.each([0, 1, 2, 3])("is refused, or kept and wakes nobody: %i", async (which) => {
    const from = heldChat(cleo, PLANNER);
    const target = outsiders()[which]!;
    const personal = await personalTodo(`Reach ${target.label}`);
    const shared = await sharedTodo(`Shared ${target.label}`);
    const colleague = plainChat("alice-colleague");
    const before = leftBehind(target);
    const todosBefore = count("SELECT COUNT(*) FROM work_items");
    const scheduledBefore = count("SELECT COUNT(*) FROM scheduled_messages");

    // A message, and one for later: the chat does not exist for it, and neither does the route that keeps one.
    expect((await tool(from, "POST", `/api/sessions/${target.chat}/message`, { message: "Please look" })).status).toBe(404);
    expect((await tool(from, "POST", `/api/sessions/${target.chat}/scheduled-messages`, { message: "Later", sendAt: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(404);
    // A delegation, with a Todo and without.
    expect((await tool(from, "POST", "/api/delegations", { task: "Do this", employee: target.employee })).status).toBe(403);
    expect((await tool(from, "POST", "/api/delegations", { task: "Do this", employee: target.employee, workItemId: personal })).status).toBe(403);
    // A new chat.
    expect((await tool(from, "POST", "/api/sessions", { prompt: "Hello", employee: target.employee })).status).toBe(403);
    // An assignment, on both boards, and a start of a Todo that is given to it.
    for (const todo of [personal, shared]) expect((await tool(from, "POST", `/api/work-items/${todo}/assign`, { assignee: target.employee })).status).toBe(403);
    const given = await sharedTodo("Already given", target.employee);
    expect((await tool(from, "POST", `/api/work-items/${given}/dispatch`, {})).status).toBe(403);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(target.employee, personal);
    expect((await tool(from, "POST", `/api/work-items/${personal}/dispatch`, {})).status).toBe(409);
    h.db.prepare("UPDATE work_items SET assignee = NULL WHERE id = ?").run(personal);
    // A mention, a `~` tag and a reply: kept as the member's words, and nobody is woken by them.
    const asked = await tool(from, "POST", `/api/work-items/${shared}/comments`, { body: `@${target.employee} please look, and ~${target.chat.slice(0, 8)} too` });
    expect(asked.status, asked.text).toBe(201);
    const parent = await tool(colleague, "POST", `/api/work-items/${shared}/comments`, { body: "a word from a colleague" });
    await tool(from, "POST", `/api/work-items/${shared}/comments`, { body: "a reply", parentCommentId: parent.body.comment?.id });
    // An answer to a question: no such route for it, and the question stays asked.
    expect((await tool(from, "POST", "/api/decisions/dec_0000000000000000/answer", { option: 1, surface: "todo" })).status).toBe(404);
    expect((await tool(from, "POST", "/api/member/decisions/dec_0000000000000000/answer", { option: 1, surface: "todo" })).status).toBe(404);
    await flush();

    expect(leftBehind(target)).toEqual(before);
    expect(count("SELECT COUNT(*) FROM scheduled_messages")).toBe(scheduledBefore);
    // No Todo made by any of it but the one that was set up above, and no assignee given.
    expect(count("SELECT COUNT(*) FROM work_items") - todosBefore).toBe(1);
    expect(store.getWorkItem(shared)!.assignee).toBeNull();
  });
});

describe("a chat of an employee its member has since removed", () => {
  it("is one a held session cannot write into, though it is held for the same member", async () => {
    const held = heldChat(cleo, PLANNER);
    await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, "cleos-leaver");
    await w.reloadOrg(h);
    const chat = (await tool(held, "POST", "/api/sessions", { prompt: "Hello", employee: "cleos-leaver" })).body.id as string;
    expect((await tool(held, "POST", `/api/sessions/${chat}/message`, { message: "Still there?" })).status).toBe(200);
    // Removing an employee keeps its chats; they are no longer an own employee's.
    h.db.prepare("DELETE FROM personal_employees WHERE employee = ?").run("cleos-leaver");
    await w.reloadOrg(h);
    const before = leftBehind({ chat });
    expect((await tool(held, "POST", `/api/sessions/${chat}/message`, { message: "Still there?" })).status).toBe(404);
    expect((await tool(held, "GET", `/api/sessions/${chat}`)).status).toBe(404);
    expect(leftBehind({ chat })).toEqual(before);
  });
});

describe("others try to reach a held session, by every way there is", () => {
  /** Who tries: the company's employee as a session, the operator's own planner as one, and the operator and an owner by hand. */
  const askers = (): Array<{ label: string; send: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any; text: string }> }> => {
    const company = plainChat(COMPANY);
    const planner = plainChat(s.planner);
    const sams = plainChat(s.sams, [s.other.slot]);
    const melsHeld = heldChat(s.member, s.members);
    return [
      { label: "a company employee", send: (m, u, b) => tool(company, m, u, b) },
      { label: "the operator's planner", send: (m, u, b) => tool(planner, m, u, b) },
      { label: "an owner's own employee", send: (m, u, b) => tool(sams, m, u, b) },
      { label: "another member's employee", send: (m, u, b) => tool(melsHeld, m, u, b) },
      { label: "the operator", send: op },
      { label: "another owner", send: sam },
    ];
  };

  it.each([0, 1, 2, 3, 4, 5])("is refused, or kept and wakes nobody: %i", async (which) => {
    const asker = askers()[which]!;
    const chat = heldChat(cleo, PLANNER);
    const target = { chat, employee: PLANNER };
    const shared = await sharedTodo(`Toward it ${asker.label}`);
    const before = leftBehind(target);
    const bad = (status: number) => status >= 400;

    expect(bad((await asker.send("POST", `/api/sessions/${chat}/message`, { message: "Please look" })).status), "message").toBe(true);
    const later = await asker.send("POST", `/api/sessions/${chat}/scheduled-messages`, { message: "Later", sendAt: new Date(Date.now() + 3_600_000).toISOString() });
    if (later.status < 300) {
      // Kept, and judged again when it is due: the message route refuses it then.
      const { GATEWAY_INFO_FILE } = await import("../../shared/paths.js");
      const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
      fs.writeFileSync(GATEWAY_INFO_FILE, JSON.stringify({ port: Number(new URL(h.baseUrl).port), host: "127.0.0.1", token: GATEWAY_TOKEN, pid: process.pid }));
      const queue = h.context.sessionManager.getQueue();
      for (const name of ["releaseCallbackDrain", "holdForCallbackDrain", "hasInFlightItem", "isRunning", "isPaused", "clearCancelled"]) queue[name] ??= () => false;
      const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
      expect((await fireScheduledMessage(later.body.scheduledMessage.id, {}))?.sent).not.toBe(true);
    }
    expect(bad((await asker.send("POST", "/api/delegations", { task: "Do this", employee: PLANNER })).status), "delegation").toBe(true);
    expect(bad((await asker.send("POST", "/api/delegations", { task: "Do this", employee: PLANNER, workItemId: shared })).status), "delegation with a Todo").toBe(true);
    expect(bad((await asker.send("POST", "/api/sessions", { prompt: "Hello", employee: PLANNER })).status), "new chat").toBe(true);
    expect(bad((await asker.send("POST", `/api/work-items/${shared}/assign`, { assignee: PLANNER })).status), "assign").toBe(true);
    expect(store.getWorkItem(shared)!.assignee).toBeNull();
    // A Todo that is given to it anyway, and then started.
    const given = await sharedTodo("Given anyway", PLANNER);
    expect(bad((await asker.send("POST", `/api/work-items/${given}/dispatch`, {})).status), "start").toBe(true);
    // A mention, a `~` tag, a reply.
    await asker.send("POST", `/api/work-items/${shared}/comments`, { body: `@${PLANNER} please look, and ~${chat.slice(0, 8)} too` });
    const own = await tool(chat, "POST", `/api/work-items/${shared}/comments`, { body: "its own word" });
    const parentId = own.body.comment?.id;
    await asker.send("POST", `/api/work-items/${shared}/comments`, { body: "a reply to it", parentCommentId: parentId });
    await flush();
    expect(leftBehind(target)).toEqual(before);
    expect(registry.listSessionsByWorkItem(given).map((one) => one.employee)).toEqual([]);
  });

  it("is told an answer by its person alone: the operator's and another owner's tell nobody", async () => {
    const asker = heldChat(bo, BOS);
    const todo = store.createWorkItem({ title: "Needs a decision", department: "ops", assignee: BOS, status: "executing" }).id;
    store.linkSession(todo, asker);
    registry.updateSession(asker, { status: "running" });
    const { askDecision } = await import("../../decisions/service.js");
    const ask = (): string => askDecision(asker, { workItemId: todo, question: "Which day?", options: [{ label: "Thursday" }, { label: "Friday" }], recommended: 1 }).row.id;
    const delivered = (): number => count("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?", asker);
    // A collaborator of the board is not the one to answer it at all; the operator and another owner answer: kept, and the employee is told neither.
    const first = ask();
    expect((await member(cleo, "POST", `/api/member/decisions/${first}/answer`, { option: 1, surface: "todo" })).status).toBe(403);
    expect((await op("POST", `/api/decisions/${first}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect((await sam("POST", `/api/decisions/${ask()}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect(delivered()).toBe(0);
    // Its person answers: it is told.
    expect((await member(bo, "POST", `/api/member/decisions/${ask()}/answer`, { option: 2, surface: "todo" })).status).toBe(200);
    expect(delivered()).toBe(1);
  });

  it("is never started by a hook, the board walk, the Todo Dispatcher or an auto-start; only by its person and their other employees", async () => {
    const { startTodoDispatcher } = await import("../../gateway/todo-dispatch.js");
    const { dispatchRefusal, reachRefusalFor } = await import("../../calendar/privacy/dispatch-refusal.js");
    const { NOBODY } = await import("../../calendar/privacy/personal-employees.js");
    const shared = await sharedTodo("Walk it", PLANNER);
    const item = store.getWorkItem(shared)!;
    for (const by of [NOBODY, { kind: "hook" } as const, { kind: "behind", tokens: ["@operator"] } as const, { kind: "behind", tokens: [s.other.slot] } as const]) {
      expect(dispatchRefusal(h.db, item, PLANNER, by), JSON.stringify(by)).toBeDefined();
      expect(reachRefusalFor(h.db, PLANNER, by), JSON.stringify(by)).toBeDefined();
    }
    // The board walk and the Dispatcher start with nobody behind them: nothing is started.
    const before = count("SELECT COUNT(*) FROM sessions WHERE employee = ?", PLANNER);
    const walked = startTodoDispatcher(item, h.context, {});
    expect(walked.ok).toBe(false);
    expect(count("SELECT COUNT(*) FROM sessions WHERE employee = ?", PLANNER)).toBe(before);
    expect(registry.listSessionsByWorkItem(shared)).toEqual([]);
    // What it may be started by: its person, their other employees, and a session held for them.
    expect(reachRefusalFor(h.db, PLANNER, { kind: "person", slots: [`user:${cleo.userId}`] })).toBeUndefined();
    expect(reachRefusalFor(h.db, PLANNER, { kind: "session", employee: SCRIBE })).toBeUndefined();
    expect(reachRefusalFor(h.db, PLANNER, { kind: "behind", tokens: [`user:${cleo.userId}`] })).toBeUndefined();
    expect(reachRefusalFor(h.db, PLANNER, { kind: "person", slots: [s.other.slot] })).toBeDefined();
    expect(reachRefusalFor(h.db, PLANNER, { kind: "person", slots: ["@operator"] })).toBeDefined();
    expect(reachRefusalFor(h.db, PLANNER, { kind: "behind", tokens: [`user:${cleo.userId}`, "@operator"] })).toBeDefined();
  });

});

describe("a chat made while its person was an owner", () => {
  it("takes no delivery and no message once its person is a member, and is let through while they are an owner", async () => {
    const { chatStandingRefusal } = await import("../../gateway/own-delivery.js");
    const owner = await world.makeOwner(h, "olga@example.test");
    const board = (await world.asOwner(h, owner, "GET", "/api/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, owner.slot, "olgas-planner");
    await w.reloadOrg(h);
    const chat = plainChat("olgas-planner", [owner.slot]);
    expect(chatStandingRefusal({ id: chat, employee: "olgas-planner" })).toBeUndefined();
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(owner.id);
    expect(chatStandingRefusal({ id: chat, employee: "olgas-planner" })).toMatch(/not made held/);
    const before = leftBehind({ chat, employee: "olgas-planner" });
    for (const send of [(body: unknown) => op("POST", `/api/sessions/${chat}/message`, body), (body: unknown) => tool(plainChat(COMPANY), "POST", `/api/sessions/${chat}/message`, body)]) {
      expect((await send({ message: "Hello" })).status).toBeGreaterThanOrEqual(400);
    }
    await flush();
    expect(leftBehind({ chat, employee: "olgas-planner" })).toEqual(before);
  });
});

describe("what it is told", () => {
  it("says its member's employee works with them and their other own employees alone, and not that it may pass things to colleagues", async () => {
    const { personalEmployeeBrief } = await import("../../calendar/privacy/notice.js");
    const brief = personalEmployeeBrief(h.db, PLANNER)!;
    expect(brief).toContain("## Whose employee you are");
    expect(brief).toContain("their other own employees only");
    expect(brief).toMatch(/cannot message, hand work to, assign, start, tag or answer anybody else's employee/);
    expect(brief).not.toMatch(/pass it on|pass on|hand work to a colleague|to a colleague who needs it/);
    // The employee of an owner is told what it always was.
    expect(personalEmployeeBrief(h.db, s.planner)).toMatch(/pass it on in your own words to a colleague/);
    // And it is what the held session's own instructions carry.
    const { heldSystemPrompt } = await import("../../sessions/held/context.js");
    const prompt = heldSystemPrompt({ displayName: PLANNER, persona: "plans" }, ["held_check"], brief);
    expect(prompt).toContain("their other own employees only");
  });

  it("is given the notice of a private board in the member's words when it reads its own, and an owner's employee in the old ones", async () => {
    const held = heldChat(cleo, PLANNER);
    const mine = await personalTodo("A private word");
    const read = await tool(held, "GET", `/api/work-items/${mine}`);
    expect(read.status).toBe(200);
    const notice = String(read.body.privateNotice ?? "");
    expect(notice).toContain("you may speak of it to them and to their other own employees only");
    expect(notice).not.toContain("You may pass on what you read of it");
    // The employee of an owner, on the owner's own board, is told as before.
    const planner = plainChat(s.planner);
    const made = await op("POST", "/api/work-items", { title: "An owner's word", department: s.opBoard });
    const ownerRead = await tool(planner, "GET", `/api/work-items/${made.body.workItem.id}`);
    expect(String(ownerRead.body.privateNotice ?? "")).toContain("You may pass on what you read of it");
  });
});

describe("a repeating Todo on a member's calendar", () => {
  const MONDAY = "2027-01-04";
  const at = (day: string, time: string): string => `${day}T${time}:00.000Z`;
  const events = (todoId: string, kind: string) => store.listWorkItemEvents(todoId).filter((event) => event.kind === kind);

  /** A series of Cleo's, made by her hand, whose template is then written the way an older build or a file edited by hand could have. */
  async function series(board: string, assignee: string): Promise<{ id: string; todo: string }> {
    vi.setSystemTime(new Date(at(MONDAY, "08:00")));
    for (const table of ["calendar_series", "calendar_occurrences", "work_item_dispatch_schedules"]) h.db.prepare(`DELETE FROM ${table}`).run();
    const made = await member(cleo, "POST", "/api/calendar/series", { board, template: { title: "Read" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0 });
    expect(made.status, made.text).toBe(201);
    const id = made.body.series.id as string;
    h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', ?, '$.autoStart', json('true')) WHERE id = ?").run(assignee, id);
    const { sweepSeries } = await import("../../calendar/series.js");
    sweepSeries(h.db, h.context.getConfig(), Date.parse(at(MONDAY, "08:00")));
    const todo = h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?").pluck().get(id, MONDAY) as string;
    // The Todo was made before the template said to start anybody, as one from an older build was: arm it as the series does.
    (await import("../../calendar/series-start.js")).armOccurrence(h.db, id, todo, at(MONDAY, "00:00"), Date.parse(at(MONDAY, "08:00")));
    return { id, todo };
  }
  const fireAt = async (when: string) => (await import("../../gateway/dispatch-schedule-fire.js")).fireDueDispatchSchedules(h.context, { now: new Date(when) });

  it("starts the member's own employee, held, with nobody behind it, and says nothing is refused", async () => {
    const made = await series(cleoBoard, SCRIBE);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(SCRIBE, made.todo);
    const fired = await fireAt(at(MONDAY, "08:01"));
    expect([fired.fired, events(made.todo, "dispatch_schedule_skipped")[0]?.detail, events(made.todo, "dispatch_schedule_failed")[0]?.detail]).toEqual([1, undefined, undefined]);
    const sessions = registry.listSessionsByWorkItem(made.todo);
    expect(sessions.map((one) => one.employee)).toEqual([SCRIBE]);
    expect((await import("../../sessions/held/held-sessions.js")).getHold(sessions[0]!.id)).toMatchObject({ person: `user:${cleo.userId}`, closedAt: null });
    expect(h.db.prepare("SELECT person FROM session_people WHERE session_id = ?").pluck().all(sessions[0]!.id)).toEqual(["nobody"]);
    expect(events(made.todo, "dispatch_schedule_skipped")).toEqual([]);
    // Once: a second pass starts nobody.
    expect((await fireAt(at(MONDAY, "08:02"))).fired).toBe(0);
    expect(registry.listSessionsByWorkItem(made.todo)).toHaveLength(1);
  });

  it.each([
    ["a company employee", COMPANY, "personal"],
    ["an owner's own employee", "sams-planner", "personal"],
    ["another member's employee", "mels-planner", "personal"],
    ["the member's own employee, on a board others read", SCRIBE, "ops"],
  ])("makes its Todo and starts nobody for %s, and says so once", async (_label, employee, where) => {
    const made = await series(where === "personal" ? cleoBoard : where, employee);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(employee, made.todo);
    const before = count("SELECT COUNT(*) FROM sessions WHERE employee = ?", employee);
    expect((await fireAt(at(MONDAY, "08:01"))).fired).toBe(0);
    expect(store.getWorkItem(made.todo)).toMatchObject({ assignee: employee, status: "backlog" });
    expect(events(made.todo, "dispatch_schedule_skipped")).toHaveLength(1);
    expect(registry.listSessionsByWorkItem(made.todo)).toEqual([]);
    await fireAt(at(MONDAY, "08:05"));
    expect(events(made.todo, "dispatch_schedule_skipped")).toHaveLength(1);
    expect(count("SELECT COUNT(*) FROM sessions WHERE employee = ?", employee)).toBe(before);
  });

  it("is not how a hook starts it: a hook that names the member's employee reaches nobody", async () => {
    const { dispatchRefusal } = await import("../../calendar/privacy/dispatch-refusal.js");
    const todo = store.getWorkItem(await personalTodo("Hooked"))!;
    expect(dispatchRefusal(h.db, todo, SCRIBE, { kind: "hook" })).toBeDefined();
    expect(dispatchRefusal(h.db, todo, SCRIBE, { kind: "hook", series: `user:${cleo.userId}` })).toBeUndefined();
    expect(dispatchRefusal(h.db, todo, SCRIBE, { kind: "hook", series: s.other.slot })).toBeDefined();
  });
});

describe("what it writes sets nothing off", () => {
  const hooksConfig = (): unknown[] => ["todo.created", "todo.commented", "todo.status_changed", "todo.assigned", "todo.delegated", "todo.dispatched", "todo.session_detached", "todo.scheduling_changed"].map((event) => ({
    name: `all-${event.replace(".", "-")}`, event, action: { spawn: { employee: COMPANY, prompt: "{{todo.id}} saw an event" } },
  }));
  const hookRuns = (): number => count("SELECT COUNT(*) FROM board_hook_runs");
  const hookSessions = (): number => count("SELECT COUNT(*) FROM sessions WHERE source = 'hook'");

  beforeAll(async () => {
    (h.context.config as Record<string, unknown>).hooks = hooksConfig();
    const hooks = await import("../../board-hooks/index.js");
    hooks.installBoardHooks(h.context);
    stopHooks = () => hooks.stopBoardHooks();
  });

  it("makes a Todo on a shared board with no assignee, no start and no hook, with a hook that matches everything", async () => {
    const held = heldChat(cleo, PLANNER);
    // The control: the operator's own Todo fires them.
    const runs = hookRuns();
    await sharedTodo("The operator's own");
    await flush();
    expect(hookRuns()).toBeGreaterThan(runs);
    const after = { runs: hookRuns(), sessions: hookSessions(), all: count("SELECT COUNT(*) FROM sessions") };
    const made = await tool(held, "POST", "/api/work-items", { title: "Made by the employee", department: "ops" });
    expect(made.status, made.text).toBe(201);
    const id = made.body.workItem.id as string;
    await tool(held, "POST", `/api/work-items/${id}/comments`, { body: "and a word on it" });
    await tool(held, "PATCH", `/api/work-items/${id}`, { title: "Renamed by the employee", expectedVersion: store.getWorkItem(id)!.version });
    await flush();
    expect(store.getWorkItem(id)).toMatchObject({ assignee: null });
    expect(h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(id)).toBe(0);
    expect(registry.listSessionsByWorkItem(id)).toEqual([]);
    expect({ runs: hookRuns(), sessions: hookSessions(), all: count("SELECT COUNT(*) FROM sessions") }).toEqual(after);
  });

  it("a change to its person's calendar sets off no calendar hook, run or repeating Todo, with a hook that matches everything", async () => {
    const hooks = await import("../../calendar/hooks/dispatcher.js");
    (h.context.config as Record<string, unknown>).hooks = [
      ...hooksConfig(),
      { name: "cal-all", event: ["calendar.time_off_changed", "calendar.busy_changed", "calendar.block_changed", "calendar.synced", "calendar.at_risk_changed"], action: { spawn: { employee: COMPANY, prompt: "{{event}} on {{owner}}" } } },
    ];
    const stop = hooks.installCalendarHooks(h.context, { onExternalChanges: () => () => undefined } as never);
    try {
      const rows = (): number => count("SELECT COUNT(*) FROM calendar_hook_runs");
      const runs = (): number => count("SELECT COUNT(*) FROM calendar_runs");
      // The control: the operator's own calendar fires it.
      const control = rows();
      await op("POST", "/api/calendar/busy", { start: "2031-04-01T10:00:00.000Z", end: "2031-04-01T11:00:00.000Z", title: "Operator's" });
      await flush();
      expect(rows()).toBeGreaterThan(control);
      const held = heldChat(cleo, PLANNER);
      const before = { rows: rows(), runs: runs(), series: count("SELECT COUNT(*) FROM calendar_series"), sessions: count("SELECT COUNT(*) FROM sessions WHERE source = 'hook'") };
      const busy = await tool(held, "POST", "/api/calendar/busy", { start: "2031-04-02T10:00:00.000Z", end: "2031-04-02T11:00:00.000Z", title: "Its person's" });
      expect(busy.status, busy.text).toBe(201);
      const mine = await personalTodo("Place me with a hook");
      const version = (await tool(held, "GET", `/api/work-items/${mine}/schedule`)).body.version as number;
      expect((await tool(held, "PATCH", `/api/work-items/${mine}/schedule`, { expectedVersion: version, autoSchedule: true, estimateMin: 45 })).status).toBe(200);
      expect((await tool(held, "POST", "/api/calendar/time-off", { from: "2031-04-03", to: "2031-04-03" })).status).toBe(201);
      await flush();
      expect({ rows: rows(), runs: runs(), series: count("SELECT COUNT(*) FROM calendar_series"), sessions: count("SELECT COUNT(*) FROM sessions WHERE source = 'hook'") }).toEqual(before);
    } finally {
      stop();
    }
  });

  it("is still the member's when judged after the member is disabled or made an owner: a block, a change and a comment it made set nothing off", async () => {
    const hooks = await import("../../calendar/hooks/dispatcher.js");
    const fay = await h.join("fay@example.test", "collaborator", "ops", "Fay");
    const fayBoard = (await h.as(fay, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, fayBoard, `user:${fay.userId}`, "fays-planner");
    await w.reloadOrg(h);
    expect((await h.as(fay, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
    (h.context.config as Record<string, unknown>).hooks = [
      ...hooksConfig(),
      { name: "cal-all-later", event: ["calendar.time_off_changed", "calendar.busy_changed", "calendar.block_changed", "calendar.synced", "calendar.at_risk_changed"], action: { spawn: { employee: COMPANY, prompt: "{{event}} on {{owner}}" } } },
    ];
    const stop = hooks.installCalendarHooks(h.context, { onExternalChanges: () => () => undefined } as never);
    try {
      const rows = (): number => count("SELECT COUNT(*) FROM calendar_hook_runs");
      const held = heldChat(fay, "fays-planner");
      const todo = (await h.as(fay, "POST", `/api/member/boards/${fayBoard}/todos`, { title: "Fay's plan" })).body.workItem.id as string;
      await flush();
      const before = { rows: rows(), hooked: hookRuns(), sessions: hookSessions() };
      // Its member is disabled in the very commit of its block, before the hooks look at who made the change.
      const { onCalendarChanges } = await import("../../calendar/changes.js");
      const stopDisabling = onCalendarChanges(() => { h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(fay.userId); });
      let block;
      try {
        block = await tool(held, "POST", "/api/calendar/blocks", { todoId: todo, start: "2031-04-08T10:00:00.000Z", end: "2031-04-08T10:30:00.000Z" });
      } finally {
        stopDisabling();
      }
      expect(block.status, block.text).toBe(201);
      await flush();
      expect(count("SELECT status FROM users WHERE id = ?", fay.userId) as unknown).toBe("disabled");
      // Then made an owner, and the repair told of it.
      h.db.prepare("UPDATE users SET status = 'active', instance_role = 'owner' WHERE id = ?").run(fay.userId);
      h.context.calendarRepair.flush(`user:${fay.userId}`);
      await flush();
      expect({ rows: rows(), hooked: hookRuns(), sessions: hookSessions() }).toEqual(before);
      // And what is read of who wrote them later says the member.
      const { actorOf } = await import("../../board-hooks/actor.js");
      const event = { id: "e", workItemId: todo, kind: "comment_added", actor: `session:${held}`, detail: null, createdAt: new Date().toISOString() } as never;
      expect(actorOf(event)).toMatchObject({ kind: "member", member: fay.userId });
      const { standingOf } = await import("../../calendar/causes.js");
      expect(standingOf([{ raw: "employee:fays-planner", kind: "employee", employee: "fays-planner", sessionId: held } as never]).memberOnly).toBe(true);
    } finally {
      stop();
    }
  });

  it("counts as the member wherever the calendar decides who is behind a change", async () => {
    const { standingOf } = await import("../../calendar/causes.js");
    const held = heldChat(cleo, PLANNER);
    const employee = { raw: `employee:${PLANNER}`, kind: "employee", employee: PLANNER, sessionId: held } as never;
    expect(standingOf([employee]).memberOnly).toBe(true);
    // The same employee name from a session that is not held for a member is an employee, which a hook does see.
    const ordinary = { raw: `employee:${COMPANY}`, kind: "employee", employee: COMPANY, sessionId: plainChat(COMPANY) } as never;
    expect(standingOf([ordinary]).memberOnly).toBe(false);
    expect(standingOf([employee, ordinary]).memberOnly).toBe(false);
    const { actorOfChange } = await import("../../calendar/hooks/actor.js");
    expect(actorOfChange(`employee:${PLANNER}`, { sessionId: held, owner: `user:${cleo.userId}` })).toMatchObject({ kind: "member", member: cleo.userId });
    expect(actorOfChange(`employee:${COMPANY}`, { sessionId: plainChat(COMPANY), owner: `user:${cleo.userId}` }).kind).not.toBe("member");
  });

  it("counts as the member to the board hooks even where the row names the session, not the member", async () => {
    const { actorOf, creatorOf } = await import("../../board-hooks/actor.js");
    const held = heldChat(cleo, PLANNER);
    const plain = plainChat(COMPANY);
    const event = (sessionId: string) => ({ id: "e", workItemId: "x", kind: "status_changed", actor: `session:${sessionId}`, detail: null, createdAt: new Date().toISOString() }) as never;
    expect(actorOf(event(held))).toMatchObject({ kind: "member", member: cleo.userId });
    expect(actorOf(event(plain)).kind).toBe("employee");
    const item = (sessionId: string) => ({ createdBy: `session:${sessionId}`, source: "session", sourceRef: `session:${sessionId}:1` }) as never;
    expect(creatorOf({ actor: "session" } as never, item(held))).toMatchObject({ kind: "member", member: cleo.userId });
    expect(creatorOf({ actor: "session" } as never, item(plain)).kind).toBe("employee");
  });

  it("is refused by the reach rule itself to a held sender naming an employee that is not its member's, whatever the employee is", async () => {
    const { reachRefusalFor, dispatchRefusal } = await import("../../calendar/privacy/dispatch-refusal.js");
    const held = heldChat(cleo, PLANNER);
    const by = { kind: "session", employee: PLANNER, sessionId: held } as const;
    const item = store.getWorkItem(await sharedTodo("Named by a held sender"))!;
    for (const employee of [COMPANY, s.planner, s.sams, s.members, null]) {
      expect(reachRefusalFor(h.db, employee, by), String(employee)).toBeDefined();
      expect(dispatchRefusal(h.db, item, employee, by), String(employee)).toBeDefined();
    }
    expect(reachRefusalFor(h.db, SCRIBE, by)).toBeUndefined();
    // The same employee named by an ordinary session is as it always was.
    expect(reachRefusalFor(h.db, COMPANY, { kind: "session", employee: COMPANY, sessionId: plainChat(COMPANY) })).toBeUndefined();
  });

  it("is read by a company employee later given the Todo as whose words they are", async () => {
    const held = heldChat(cleo, PLANNER);
    const made = await tool(held, "POST", "/api/work-items", { title: "Words to read", department: "ops" });
    const id = made.body.workItem.id as string;
    await tool(held, "POST", `/api/work-items/${id}/comments`, { body: "Please do the thing" });
    // Given to a company employee by the operator.
    expect((await op("POST", `/api/work-items/${id}/assign`, { assignee: COMPANY })).status).toBe(200);
    const reader = plainChat(COMPANY);
    const read = await tool(reader, "GET", `/api/work-items/${id}/comments`);
    expect(read.status).toBe(200);
    const comment = (read.body.comments as Array<{ body: string; authorKind: string; authorLabel?: string }>).find((one) => one.body === "Please do the thing")!;
    expect(comment.authorKind).toBe("member");
    expect(comment.authorLabel).toBe(`${PLANNER} (for Cleo, a board member)`);
    // A comment the member wrote by hand carries no such label.
    await member(cleo, "POST", `/api/member/todos/${id}/comments`, { body: "My own word" });
    const again = await tool(reader, "GET", `/api/work-items/${id}/comments`);
    expect((again.body.comments as Array<{ body: string; authorLabel?: string }>).find((one) => one.body === "My own word")!.authorLabel).toBeUndefined();
    // And the words the gateway hands a woken session name them the same way.
    const { heldAuthorLabel } = await import("../../gateway/held/annotation.js");
    expect(heldAuthorLabel(h.db, held)).toBe(`${PLANNER} (for Cleo, a board member)`);
    expect(heldAuthorLabel(h.db, reader)).toBeUndefined();
  });
});

describe("a scheduler run on a member's calendar", () => {
  const runOf = async (owner: string) => ({ kind: "run", slots: (await import("../../calendar/google/boards.js")).ownerSlots(h.db, owner) }) as const;

  it("reaches that member's own employees, held, and no other person's: not an owner's or another member's", async () => {
    const { reachRefusalFor } = await import("../../calendar/privacy/dispatch-refusal.js");
    const run = await runOf(`user:${cleo.userId}`);
    for (const own of [PLANNER, SCRIBE]) expect(reachRefusalFor(h.db, own, run), own).toBeUndefined();
    for (const other of [s.planner, s.sams, s.members]) expect(reachRefusalFor(h.db, other, run)?.code, other).toBeDefined();
    // Spawned, it is held for the member and nobody else is behind it.
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const spawned = await spawnSession(h.context, { prompt: "plan the week", employee: PLANNER, starter: run });
    expect(spawned.ok, JSON.stringify(spawned)).toBe(true);
    if (!spawned.ok) return;
    expect((await import("../../sessions/held/held-sessions.js")).getHold(spawned.session.id)).toMatchObject({ person: `user:${cleo.userId}` });
    expect((await spawnSession(h.context, { prompt: "plan", employee: s.members, starter: run }))).toMatchObject({ ok: false, status: 403 });
  });

  it("is never how an owner's calendar's run, or no run at all, reaches a member's employee", async () => {
    const { reachRefusalFor } = await import("../../calendar/privacy/dispatch-refusal.js");
    for (const owner of ["@operator", s.other.slot, `user:${bo.userId}`]) {
      const run = await runOf(owner);
      for (const employee of [PLANNER, SCRIBE]) expect(reachRefusalFor(h.db, employee, run)?.code, `${owner} -> ${employee}`).toBe("personal_employee");
    }
    expect(reachRefusalFor(h.db, PLANNER, { kind: "run", slots: [] })?.code).toBe("personal_employee");
  });
});

describe("on their own personal board a member assigns, starts and goes on editing", () => {
  const edit = (id: string, title: string) => member(cleo, "PATCH", `/api/member/todos/${id}`, { title, expectedVersion: store.getWorkItem(id)!.version });

  it("gives a Todo to one of their own employees, starts it and edits it after, and the employee's own writes go on too", async () => {
    const id = await personalTodo("Give and start");
    expect((await member(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: SCRIBE })).status).toBe(200);
    expect(store.getWorkItem(id)!.assignee).toBe(SCRIBE);
    expect((await edit(id, "Edited with an employee in it")).status).toBe(200);
    const started = await member(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect([200, 201], started.text).toContain(started.status);
    // A member is not told which session it is (no member route names one): it is read from the registry.
    expect(JSON.stringify(started.body)).not.toContain("sessionId");
    const worker = registry.listSessionsByWorkItem(id)[0]!;
    expect(worker.employee).toBe(SCRIBE);
    expect((await import("../../sessions/held/held-sessions.js")).getHold(worker.id)).toMatchObject({ person: `user:${cleo.userId}` });
    expect(h.db.prepare("SELECT person FROM session_people WHERE session_id = ?").pluck().all(worker.id)).toEqual([`user:${cleo.userId}`]);
    // Still theirs to edit with the employee's held session linked to it, and still the employee's to write on.
    expect((await edit(id, "Edited after it started")).status).toBe(200);
    expect((await tool(worker.id, "PATCH", `/api/work-items/${id}`, { title: "Edited by the employee", expectedVersion: store.getWorkItem(id)!.version })).status).toBe(200);
    // Taking it off again is theirs too, on a Todo that was only given.
    const spare = await personalTodo("Give and take back");
    expect((await member(cleo, "POST", `/api/member/todos/${spare}/assign`, { assignee: SCRIBE })).status).toBe(200);
    expect((await member(cleo, "POST", `/api/member/todos/${spare}/assign`, { assignee: null })).status).toBe(200);
    expect(store.getWorkItem(spare)!.assignee).toBeNull();
  });

  it("gives it to none but their own: not a company employee, an owner's, another member's or one that does not exist", async () => {
    const id = await personalTodo("Give wrongly");
    for (const outsider of [COMPANY, s.planner, s.sams, s.members, "nobody-at-all"]) {
      const refused = await member(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: outsider });
      expect([outsider, refused.status]).toEqual([outsider, 403]);
    }
    expect(store.getWorkItem(id)!.assignee).toBeNull();
    // And starts nothing that is given to another, however it came to be.
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(COMPANY, id);
    const before = registry.listSessionsByWorkItem(id).length;
    expect((await member(cleo, "POST", `/api/member/todos/${id}/start`, {})).status).toBe(409);
    expect(registry.listSessionsByWorkItem(id).length).toBe(before);
  });

  it("can only comment with an employee 'Added before' in the tree, or a session from when they were an owner", async () => {
    const lent = await personalTodo("Lent employee");
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(COMPANY, lent);
    const refused = await edit(lent, "Not mine to edit");
    expect([refused.status, refused.body.code]).toEqual([403, "todo_not_member_editable"]);
    expect((await member(cleo, "POST", `/api/member/todos/${lent}/comments`, { body: "I can still comment" })).status).toBe(201);
    expect((await member(cleo, "POST", `/api/member/todos/${lent}/assign`, { assignee: SCRIBE })).status).toBe(403);

    const old = await personalTodo("Owner-era session");
    const unheld = registry.createSession({ engine: "claude", source: "web", sourceRef: `owner-era:${Math.random()}`, employee: SCRIBE } as never).id;
    h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(unheld);
    store.linkSession(old, unheld, SCRIBE, "execute", { via: "dispatch" } as never);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(SCRIBE, old);
    expect((await edit(old, "Not mine to edit either")).status).toBe(403);
    expect((await member(cleo, "POST", `/api/member/todos/${old}/comments`, { body: "Comment still" })).status).toBe(201);
    // A held session of another member's in the tree is no more theirs.
    const foreign = await personalTodo("Another member's session");
    store.linkSession(foreign, heldChat(s.member, s.members), s.members, "execute", { via: "dispatch" } as never);
    expect((await edit(foreign, "Not mine to edit")).status).toBe(403);
  });

  it("changes nothing on a shared board: no employee given or started there, and an agent in the tree still ends their edits", async () => {
    const shared = (await member(cleo, "POST", "/api/member/boards/ops/todos", { title: "Shared and theirs" })).body.workItem.id as string;
    expect((await member(cleo, "POST", `/api/member/todos/${shared}/assign`, { assignee: PLANNER })).status).toBe(403);
    expect((await member(cleo, "POST", `/api/member/todos/${shared}/start`, {})).status).toBe(403);
    expect((await edit(shared, "Still theirs")).status).toBe(200);
    // An employee given by the operator ends it, as before, and so does a held one set there by hand.
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(PLANNER, shared);
    expect([(await edit(shared, "Not now")).status]).toEqual([403]);
    h.db.prepare("UPDATE work_items SET assignee = NULL WHERE id = ?").run(shared);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(COMPANY, shared);
    expect((await edit(shared, "Not now either")).status).toBe(403);
    // The operator's own Todo on the shared board: comment only, as before.
    expect((await member(cleo, "POST", `/api/member/todos/${s.sharedTodo}/assign`, { assignee: PLANNER })).status).toBe(403);
  });

  it("is judged again in the write: an employee lent while the request waits ends the edit", async () => {
    const id = await personalTodo("Race");
    expect((await member(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: SCRIBE })).status).toBe(200);
    expect((await edit(id, "Fine")).status).toBe(200);
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(COMPANY, id);
    expect((await edit(id, "Not any more")).status).toBe(403);
  });
});

describe("a board's owner answers a company employee's question, and their employee cannot", () => {
  it("answers it by hand, and their held employee has no such route and leaves the question asked", async () => {
    const todo = store.createWorkItem({ title: "Needs Bo", department: "ops", assignee: COMPANY, status: "executing" }).id;
    const asker = plainChat(COMPANY);
    store.linkSession(todo, asker);
    registry.updateSession(asker, { status: "running" });
    const { askDecision } = await import("../../decisions/service.js");
    const first = askDecision(asker, { workItemId: todo, question: "Which day?", options: [{ label: "Thursday" }, { label: "Friday" }], recommended: 1 }).row.id;
    const boBot = heldChat(bo, BOS);
    for (const route of [`/api/decisions/${first}/answer`, `/api/member/decisions/${first}/answer`]) {
      expect([route, (await tool(boBot, "POST", route, { option: 1, surface: "todo" })).status]).toEqual([route, 404]);
    }
    expect(h.db.prepare("SELECT state FROM decisions WHERE id = ?").pluck().get(first)).toBe("open");
    expect((await member(bo, "POST", `/api/member/decisions/${first}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect(h.db.prepare("SELECT state FROM decisions WHERE id = ?").pluck().get(first)).not.toBe("open");
  });
});
