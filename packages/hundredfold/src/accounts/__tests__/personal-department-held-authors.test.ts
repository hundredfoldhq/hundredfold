import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-authors-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
// The engine's version has passed its check: a start on one that has not is refused first (member-todo-start-held.test.ts).
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * Who a reader is told did it, for every write a held session makes (call C93): each event it causes, as a board member's
 * employee's, is told to the member, a second member and the operator as "Pat (for Mia, a board member)", the member's own
 * identical write is told as nobody's but the member's, and no session id reaches a member. The list of writes is the held
 * router's own, so a route added there fails this test until it is given a scenario.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let dana: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let stopRouting: () => void;
let heldRoutes: typeof import("../../gateway/held-router.js").HELD_ROUTES;
let hooks: typeof import("../../board-hooks/index.js");
let actors: typeof import("../../board-hooks/actor.js");

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo2@example.test", "collaborator", "ops", "Cleo");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  // A start is asked about the member's assistants first, as a chat is.
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  dana = await h.join("dana2@example.test", "collaborator", "ops", "Dana");
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, PLANNER);
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, SCRIBE);
  const danaBoard = (await h.as(dana, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, danaBoard, `user:${dana.userId}`, "danas-planner");
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, "cleos-third");
  await w.reloadOrg(h);
  for (const who of [cleo, dana, s.member]) expect((await h.as(who, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
  heldRoutes = (await import("../../gateway/held-router.js")).HELD_ROUTES;
  hooks = await import("../../board-hooks/index.js");
  actors = await import("../../board-hooks/actor.js");
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const as = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

function heldSession(m: Member, employee: string): string {
  const person = `user:${m.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-writes:${Math.random()}`, sessionKey: `held-writes:${Math.random()}`, employee, held: grant, people: [person],
  } as never).id;
}



/** A Todo on the shared board, put on this member's calendar by the operator. */
async function onCalendarOf(m: Member, title: string): Promise<string> {
  const made = await h.operator("POST", "/api/work-items", { title, department: "ops" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  const version = (await h.operator("GET", `/api/work-items/${id}/schedule`)).body.version as number;
  const placed = await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, owner: `user:${m.userId}`, estimateMin: 30 });
  expect(placed.status, placed.text).toBe(200);
  return id;
}

const versionOf = async (m: Member, id: string): Promise<number> => (await h.as(m, "GET", `/api/member/todos/${id}/schedule`)).body.version as number;


const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", async (original) => ({ ...await original<object>(), spawnSession: (...args: unknown[]) => spawnMock(...args) }));

const MEMBER = (): string => `user:${cleo.userId}`;
const LABEL = /\(for Cleo, a board member\)$/;

interface EventRow { id: string; work_item_id: string; kind: string; actor: string | null; detail: string | null }
let lastRowid = 0;
const mark = (): void => { lastRowid = h.db.prepare("SELECT COALESCE(MAX(rowid), 0) FROM work_item_events").pluck().get() as number; };
function caused(): EventRow[] {
  const rows = h.db.prepare("SELECT rowid, id, work_item_id, kind, actor, detail FROM work_item_events WHERE rowid > ? ORDER BY rowid").all(lastRowid) as Array<EventRow & { rowid: number }>;
  if (rows.length) lastRowid = rows[rows.length - 1]!.rowid;
  return rows;
}
const detailOf = (row: EventRow): Record<string, unknown> => (row.detail ? JSON.parse(row.detail) : {});
/** The events of a write that are told as somebody's: by the member (or the employee, which is how the calendar names it, bare or prefixed), or a Todo's creation. */
const toldAsSomebody = (row: EventRow): boolean => row.actor === MEMBER() || row.actor === PLANNER || row.actor === `employee:${PLANNER}` || row.kind === "created";

interface WireEvent { id: string; kind: string; actor?: string | null; detail?: unknown; actorLabel?: string }
type Reader = "operator" | "cleo" | "dana";
async function eventsFor(reader: Reader, todo: string): Promise<Map<string, WireEvent>> {
  const reply = reader === "operator" ? await h.operator("GET", `/api/work-items/${todo}`) : await h.as(reader === "cleo" ? cleo : dana, "GET", `/api/member/todos/${todo}`);
  expect(reply.status, `${reader} ${todo}: ${reply.text}`).toBe(200);
  return new Map((reply.body.events as WireEvent[]).map((event) => [event.id, event]));
}
/** The machinery a member's timeline never lists. */
const NOT_ON_A_MEMBERS_TIMELINE = new Set(["session_linked"]);

/** Whether each event is told, on each route its reader reads it on, with the words of a board member's employee (`labelled`) or with none. */
async function expectTold(rows: EventRow[], labelled: boolean, what: string): Promise<void> {
  const told = rows.filter(toldAsSomebody);
  expect(told.length, `${what}: the write caused no event told as anybody's`).toBeGreaterThan(0);
  const readings = told.flatMap((row) => {
    const onShared = store.getWorkItem(row.work_item_id)?.department === "ops";
    return (["operator", "cleo", ...(onShared ? ["dana"] : [])] as Reader[]).map((reader) => ({ row, reader, onShared }));
  });
  for (const reading of readings) await expectToldTo(reading, labelled, what);
}

async function expectToldTo({ row, reader, onShared }: { row: EventRow; reader: Reader; onShared: boolean }, labelled: boolean, what: string): Promise<void> {
  // A member's personal board is theirs alone: the operator reads nothing of it, so there is nothing for it to be told.
  if (reader === "operator" && !onShared) return expect((await h.operator("GET", `/api/work-items/${row.work_item_id}`)).status).toBe(404);
  const wire = (await eventsFor(reader, row.work_item_id)).get(row.id);
  const where = `${what}: ${row.kind} of ${row.work_item_id} (${row.actor}) read by ${reader}`;
  if (reader !== "operator" && NOT_ON_A_MEMBERS_TIMELINE.has(row.kind)) return expect(wire, where).toBeUndefined();
  expect(wire, where).toBeDefined();
  // The employee's slug is nobody's to read but the operator's: a member is told the words, and the actor is as generic as any employee's they cannot see.
  if (labelled && reader !== "operator") expect(JSON.stringify({ actor: wire!.actor, detail: wire!.detail }), where).not.toContain(PLANNER);
  if (labelled) expect(wire!.actorLabel ?? `no label: ${where}`).toMatch(LABEL);
  else expect(wire!.actorLabel, where).toBeUndefined();
}

/**
 * What is stored without its session can never be labelled later, and some events are told to nobody now (the link of a session to
 * a Todo is on no member's timeline, and a member's personal board is not the operator's to read): every one of the write's events
 * names the session beside its actor, except the two that are labelled from another row, a Todo's creation (from its reference)
 * and a comment (from the comment's own session). The member's own never does.
 */
function expectRecorded(rows: EventRow[], session: string | undefined, what: string): void {
  const FROM_ANOTHER_ROW = new Set(["created", "comment_added"]);
  for (const row of rows.filter((one) => toldAsSomebody(one) && !FROM_ANOTHER_ROW.has(one.kind))) {
    expect(detailOf(row).actorSessionId, `${what}: ${row.kind} of ${row.work_item_id} (${row.actor})`).toBe(session);
  }
}

/** Every session id a write could have let slip: the held session's and those it started. */
function sessionsOf(rows: EventRow[], planner: string): string[] {
  const todos = [...new Set(rows.map((row) => row.work_item_id))];
  const started = todos.flatMap((id) => h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ?").pluck().all(id) as string[]);
  return [...new Set([planner, ...started])];
}

class FakeSocket {
  readyState = 1;
  frames: unknown[] = [];
  send(data: string) { this.frames.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

/**
 * The Todo page's own reading, less the one value that is meant to be a session id: each `employeeWork[].chat`, the link target. The rest of
 * `employeeWork` and of the page stays in what is searched. The ids taken out are only ever those links, and appear nowhere else in the page.
 */
function withoutLinkTargets(body: { employeeWork?: Array<{ chat: string }> }): string {
  const links = (body.employeeWork ?? []).map((entry) => entry.chat);
  const kept = { ...body, employeeWork: (body.employeeWork ?? []).map((entry) => ({ ...entry, chat: "<link>" })) };
  const whole = JSON.stringify(body);
  for (const id of links) expect(whole.split(id).length - 1, "a chat id outside its own employeeWork entry").toBe(1);
  return JSON.stringify(kept);
}

/**
 * What a member is sent after a write: every page of the Todos it touched, and each frame their socket heard about a Todo. The
 * frames about their own chats (`chat:*`) are left out: they are the member's chat list, which names the chats of their own
 * employees by id and says nothing of who wrote what on a Todo.
 */
async function memberHears(rows: EventRow[], frames: unknown[]): Promise<string> {
  const todos = [...new Set(rows.map((row) => row.work_item_id))];
  const pages: string[] = [JSON.stringify((frames as Array<{ event: string }>).filter((frame) => frame.event === "company:changed"))];
  const asked = todos.flatMap((todo) => ["", "/tree", "/comments"].flatMap((path) => [cleo, dana].map((reader) => ({ todo, path, reader }))));
  for (const { todo, path, reader } of asked) {
    const reply = await h.as(reader, "GET", `/api/member/todos/${todo}${path}`);
    // The Todo page's `employeeWork` links each piece of the member's own employees' work by its chat id (member-todo-work.ts): the one place a session's id is meant to reach them.
    if (reply.status === 200) pages.push(path === "" ? withoutLinkTargets(reply.body) : reply.text);
  }
  return pages.join("\n");
}

/** A Todo on Cleo's personal board, given to this employee by her own hand. */
async function givenTo(employee: string, title: string, parentId?: string): Promise<string> {
  const made = await h.as(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title, ...(parentId ? { parentId } : {}) });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  expect((await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: employee })).status).toBe(200);
  return id;
}
/** A Todo given to this employee, which it already has a session on that only consults: the start makes that session the Todo's executor. */
async function givenWithConsultation(employee: string, title: string): Promise<string> {
  const todo = await givenTo(employee, title);
  const consulting = registry.createSession({
    engine: "claude", source: "web", sourceRef: `consulting:${Math.random()}`, sessionKey: `consulting:${Math.random()}`, employee, people: [`user:${cleo.userId}`],
  } as never);
  store.linkSession(todo, consulting.id, "operator", "consult");
  return todo;
}
const ok = (reply: { status: number; text: string }, what: string): void => expect(reply.status, `${what}: ${reply.text}`).toBeLessThan(300);
const reviewWithoutSession = (todo: string): void => { h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(todo); };

/** What a scenario sets up (a Todo to act on, given by the member's own hand) is not what it is judged on: only what comes after `ready`. */
type Ready = <T>(setup: () => Promise<T>) => Promise<T>;

class Run {
  private acted: EventRow[] = [];
  /** Sets up, so that what the setup wrote is not counted among what the write caused. */
  ready: Ready = async (setup) => {
    this.acted.push(...caused());
    const made = await setup();
    mark();
    return made;
  };
  /** Every event the writes of the scenario caused. */
  finish(): EventRow[] { return [...this.acted, ...caused()]; }
}

interface Scenario {
  /** The write, made by the employee's session. */
  held?: (session: string, ready: Ready) => Promise<void>;
  /** The same write, made by the member herself. */
  own?: (ready: Ready) => Promise<void>;
  /** Why it causes no Todo event, for a route that writes something that is not one. */
  why?: string;
}

const NOT_A_TODO = "writes a calendar row or a chat, never an event of a Todo";
const A_NOTE = "writes a person's note (notes/human/__tests__/agent-held.test.ts), never an event of a Todo";
const SCENARIOS: Record<string, Scenario> = {
  "POST /api/notes": { why: A_NOTE },
  "PUT /api/notes": { why: A_NOTE },
  "POST /api/work-items": {
    held: async (session) => {
      const top = await as(session, "POST", "/api/work-items", { title: "A Todo", department: "ops" });
      ok(top, "create");
      ok(await as(session, "POST", "/api/work-items", { title: "A child", parentId: top.body.workItem.id }), "create a child");
    },
    own: async () => {
      const top = await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "A Todo" });
      ok(top, "create");
      ok(await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "A child", parentId: top.body.workItem.id }), "create a child");
    },
  },
  "PATCH /api/work-items/:id": {
    held: async (session) => {
      const made = (await as(session, "POST", "/api/work-items", { title: "To rename", department: "ops" })).body.workItem;
      ok(await as(session, "PATCH", `/api/work-items/${made.id}`, { title: "Renamed", expectedVersion: store.getWorkItem(made.id)!.version }), "edit");
    },
    own: async () => {
      const made = (await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "To rename" })).body.workItem;
      ok(await h.as(cleo, "PATCH", `/api/member/todos/${made.id}`, { title: "Renamed", expectedVersion: store.getWorkItem(made.id)!.version }), "edit");
    },
  },
  "POST /api/work-items/:id/status": {
    held: async (session, ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To move"));
      for (const status of ["executing", "in_review"]) ok(await as(session, "POST", `/api/work-items/${todo}/status`, { status }), `move to ${status}`);
    },
    own: async (ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To move"));
      // A member's own moves are to done and back to backlog.
      for (const status of ["done", "backlog"]) ok(await h.as(cleo, "POST", `/api/member/todos/${todo}/status`, { status }), `move to ${status}`);
    },
  },
  "POST /api/work-items/:id/comments": {
    held: async (session) => {
      const todo = (await as(session, "POST", "/api/work-items", { title: "To comment", department: "ops" })).body.workItem.id as string;
      const first = await as(session, "POST", `/api/work-items/${todo}/comments`, { body: "A word" });
      ok(first, "comment");
      ok(await as(session, "POST", `/api/work-items/${todo}/comments`, { body: "A reply", parentCommentId: first.body.comment.id }), "reply");
    },
    own: async () => {
      const todo = (await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "To comment" })).body.workItem.id as string;
      const first = await h.as(cleo, "POST", `/api/member/todos/${todo}/comments`, { body: "A word" });
      ok(first, "comment");
      ok(await h.as(cleo, "POST", `/api/member/todos/${todo}/comments`, { body: "A reply", parentCommentId: first.body.comment.id }), "reply");
    },
  },
  "POST /api/work-items/:id/assign": {
    held: async (session, ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To give"));
      ok(await as(session, "POST", `/api/work-items/${todo}/assign`, { assignee: SCRIBE }), "assign");
    },
    own: async (ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To give"));
      ok(await h.as(cleo, "POST", `/api/member/todos/${todo}/assign`, { assignee: SCRIBE }), "assign");
    },
  },
  "POST /api/work-items/:id/dispatch": {
    held: async (session, ready) => {
      const fresh = await ready(() => givenTo(SCRIBE, "To start"));
      ok(await as(session, "POST", `/api/work-items/${fresh}/dispatch`, {}), "start from backlog");
      const finished = await ready(async () => { const todo = await givenTo(PLANNER, "To start again"); reviewWithoutSession(todo); return todo; });
      ok(await as(session, "POST", `/api/work-items/${finished}/dispatch`, {}), "start from review");
      const consulted = await ready(() => givenWithConsultation(SCRIBE, "To start where a colleague is consulted"));
      ok(await as(session, "POST", `/api/work-items/${consulted}/dispatch`, {}), "start where the agent already has a session on it");
    },
    own: async (ready) => {
      const fresh = await ready(() => givenTo(SCRIBE, "To start"));
      ok(await h.as(cleo, "POST", `/api/member/todos/${fresh}/start`, {}), "start from backlog");
      const finished = await ready(async () => { const todo = await givenTo(PLANNER, "To start again"); reviewWithoutSession(todo); return todo; });
      ok(await h.as(cleo, "POST", `/api/member/todos/${finished}/start`, {}), "start from review");
      const consulted = await ready(() => givenWithConsultation(SCRIBE, "To start where a colleague is consulted"));
      ok(await h.as(cleo, "POST", `/api/member/todos/${consulted}/start`, {}), "start where the agent already has a session on it");
    },
  },
  "POST /api/delegations": {
    held: async (session, ready) => {
      ok(await as(session, "POST", "/api/delegations", { task: "A new piece of work", employee: SCRIBE }), "delegate a new Todo");
      const finished = await ready(async () => { const todo = await givenTo(PLANNER, "To hand on"); reviewWithoutSession(todo); return todo; });
      ok(await as(session, "POST", "/api/delegations", { task: "Over to you", employee: SCRIBE, workItemId: finished }), "delegate a Todo in review");
    },
    // A member has no delegation of her own: she makes the Todo, gives it and starts it.
    own: async (ready) => {
      const made = await ready(() => givenTo(SCRIBE, "A new piece of work"));
      ok(await h.as(cleo, "POST", `/api/member/todos/${made}/start`, {}), "start");
      const finished = await ready(async () => { const todo = await givenTo(PLANNER, "To hand on"); reviewWithoutSession(todo); return todo; });
      ok(await h.as(cleo, "POST", `/api/member/todos/${finished}/assign`, { assignee: SCRIBE }), "give");
      ok(await h.as(cleo, "POST", `/api/member/todos/${finished}/start`, {}), "start from review");
    },
  },
  "PATCH /api/work-items/:id/schedule": {
    held: async (session, ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To plan"));
      ok(await as(session, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: (await as(session, "GET", `/api/work-items/${todo}/schedule`)).body.version, estimateMin: 20 }), "plan");
    },
    own: async (ready) => {
      const todo = await ready(() => givenTo(PLANNER, "To plan"));
      ok(await h.as(cleo, "PATCH", `/api/member/todos/${todo}/schedule`, { expectedVersion: await versionOf(cleo, todo), estimateMin: 20 }), "plan");
    },
  },
  "PATCH /api/calendar/blocks/:id": {
    held: async (session, ready) => {
      const block = await ready(() => bookedBlock());
      ok(await as(session, "PATCH", `/api/calendar/blocks/${block.body.block.id}`, { doneMin: 10 }), "record time done");
    },
    own: async (ready) => {
      const block = await ready(() => bookedBlock());
      ok(await h.as(cleo, "PATCH", `/api/calendar/blocks/${block.body.block.id}`, { doneMin: 10 }), "record time done");
    },
  },
  "POST /api/calendar/occurrences/:todoId/skip": {
    held: async (session, ready) => ok(await as(session, "POST", `/api/calendar/occurrences/${await ready(nextOccurrence)}/skip`, {}), "skip"),
    own: async (ready) => ok(await h.as(cleo, "POST", `/api/calendar/occurrences/${await ready(nextOccurrence)}/skip`, {}), "skip"),
  },
  "POST /api/sessions": { why: NOT_A_TODO },
  "POST /api/sessions/:id/message": { why: NOT_A_TODO },
  "POST /api/sessions/:id/stop": { why: NOT_A_TODO },
  "POST /api/calendar/busy": { why: NOT_A_TODO },
  "PATCH /api/calendar/busy/:id": { why: NOT_A_TODO },
  "DELETE /api/calendar/busy/:id": { why: NOT_A_TODO },
  "POST /api/calendar/time-off": { why: NOT_A_TODO },
  "PUT /api/calendar/overrides/:date": { why: NOT_A_TODO },
  "DELETE /api/calendar/overrides/:date": { why: NOT_A_TODO },
  "POST /api/calendar/day-load/:date/defer": { why: NOT_A_TODO },
  "POST /api/calendar/blocks": { why: NOT_A_TODO },
  "DELETE /api/calendar/blocks/:id": { why: NOT_A_TODO },
  "POST /api/calendar/runs": { why: NOT_A_TODO },
  "POST /api/calendar/replan-from-now": { why: NOT_A_TODO },
  "POST /api/calendar/run-turn/context": { why: NOT_A_TODO },
  "POST /api/calendar/run-turn/submit": { why: NOT_A_TODO },
};

async function bookedBlock(): Promise<{ body: { block: { id: string } } }> {
  const todo = await onCalendarOf(cleo, "To book");
  return h.as(cleo, "POST", "/api/calendar/blocks", { todoId: todo, start: "2031-06-02T10:00:00.000Z", end: "2031-06-02T10:30:00.000Z" });
}

async function nextOccurrence(): Promise<string> {
  const made = await h.as(cleo, "POST", "/api/calendar/series", {
    board: "ops", template: { title: `Water the plants ${Math.random()}`, estimateMin: 15 }, rule: { freq: "daily", interval: 1 }, kind: "skippable", leadMin: 0,
  });
  expect(made.status, made.text).toBe(201);
  return made.body.series.occurrences[0].todoId as string;
}

describe("every write a held session makes", () => {
  const routes = (): Array<[string, string]> => heldRoutes.filter((route) => route.method !== "GET" && route.tool !== "*").map((route) => [route.method, route.pattern]);

  it("is in the list of scenarios below, and the list holds nothing the router has not: a new write is closed to it until it is told", () => {
    const written = routes().map(([method, pattern]) => `${method} ${pattern}`);
    expect([...new Set(written)].sort()).toEqual(Object.keys(SCENARIOS).sort());
  });

  it("is told, on every event it causes, as the agent for its member to the member, a second member and the operator; the member's own is told as hers alone; no session id reaches a member", async () => {
    for (const [method, pattern] of routes()) {
      const key = `${method} ${pattern}`;
      const scenario = SCENARIOS[key]!;
      if (scenario.why) continue;
      const planner = heldSession(cleo, PLANNER);
      const socket = new FakeSocket();
      h.rt.memberSockets.add(socket, cleo.sessionId);
      try {
        mark();
        const run = new Run();
        await scenario.held!(planner, run.ready);
        const rows = run.finish();
        await expectTold(rows, true, `${key}, by the agent`);
        expectRecorded(rows, planner, `${key}, by the agent`);
        const stillTheMembers = rows.filter((row) => row.actor?.startsWith("user:"));
        for (const row of stillTheMembers) expect(row.actor, `${key}: ${row.kind}`).toBe(MEMBER());
        // The reconciler's own move is the reconciler's, whoever started the run it saw.
        for (const row of rows.filter((one) => one.actor === "reconciler")) expect(detailOf(row).actorSessionId, `${key}: ${row.kind}`).toBeUndefined();
        const heard = await memberHears(rows, socket.frames);
        for (const id of sessionsOf(rows, planner)) expect(heard, `${key}: a session id reached a member`).not.toContain(id);
        expect(heard, `${key}: the held session's id`).not.toMatch(/actorSessionId/);

        mark();
        const own = new Run();
        await scenario.own!(own.ready);
        const ownRows = own.finish();
        await expectTold(ownRows, false, `${key}, by the member`);
        expectRecorded(ownRows, undefined, `${key}, by the member`);
      } finally {
        h.rt.memberSockets.remove(socket);
      }
    }
  }, 240_000);
});

describe("a board hook, and anybody a write would wake", () => {
  afterEach(() => hooks.stopBoardHooks());

  it("sees what an agent does as the member's, the session beside it, and wakes nobody and starts nothing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const todo = await givenTo(PLANNER, "Hooked");
    const parent = await givenTo(PLANNER, "Parent");
    const child = (await as(planner, "POST", "/api/work-items", { title: "Child", parentId: parent })).body.workItem.id as string;
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(PLANNER, child);
    (h.context.config as { hooks?: unknown[] }).hooks = ["todo.created", "todo.commented", "todo.status_changed"].map((event) => ({
      name: `all-${event.replace(".", "-")}`, event, action: { spawn: { employee: SCRIBE, prompt: "{{todo.id}} saw an event" } },
    }));
    spawnMock.mockReset();
    hooks.installBoardHooks(h.context);
    const before = (h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get() as number);
    const wakes = (h.db.prepare("SELECT COUNT(*) FROM messages").pluck().get() as number);
    mark();
    ok(await as(planner, "POST", `/api/work-items/${todo}/status`, { status: "executing" }), "move");
    ok(await as(planner, "POST", `/api/work-items/${todo}/comments`, { body: `A word for @${SCRIBE}` }), "comment");
    ok(await as(planner, "POST", `/api/work-items/${child}/status`, { status: "executing" }), "move the child");
    ok(await as(planner, "POST", `/api/work-items/${child}/status`, { status: "done" }), "close the child");
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    const rows = caused();
    const moves = rows.filter((row) => row.kind === "status_change");
    expect(moves.length).toBeGreaterThan(0);
    for (const move of moves) {
      const event = store.listWorkItemEvents(move.work_item_id).find((one) => one.id === move.id)!;
      expect(actors.actorOf(event), move.id).toMatchObject({ kind: "member", member: cleo.userId, sessionId: planner });
    }
    const comment = rows.find((row) => row.kind === "comment_added")!;
    const stored = store.listWorkItemEvents(comment.work_item_id).find((one) => one.id === comment.id)!;
    expect(actors.actorOf(stored, (await import("../../work-items/comments.js")).getComment(detailOf(comment).commentId as string))).toMatchObject({ kind: "member", member: cleo.userId, sessionId: planner });
    // Nothing started, nobody woken, no parent told its child settled.
    expect(spawnMock).not.toHaveBeenCalled();
    expect(h.db.prepare("SELECT COUNT(*) FROM board_hook_runs").pluck().get()).toBe(0);
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get()).toBe(before);
    expect(h.db.prepare("SELECT COUNT(*) FROM messages").pluck().get()).toBe(wakes);
    expect(h.db.prepare("SELECT COUNT(*) FROM work_item_child_settles WHERE parent_id = ?").pluck().get(parent)).toBe(0);
  }, 60_000);
});
