import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-quiet-watch-"));
process.env.HUNDREDFOLD_HOME = tmp;

// Deliveries are claimed in the real outbox; only the HTTP hop to the message
// route is stood in for.
const delivered: string[] = [];
vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: vi.fn(async (id: string) => {
    delivered.push(id);
    return "accepted";
  }),
}));

let store: typeof import("../store.js");
let transitions: typeof import("../transitions.js");
let watch: typeof import("../quiet-watch.js");
let registry: typeof import("../../sessions/registry.js");
let background: typeof import("../../sessions/background-work.js");
let events: typeof import("../event-log.js");
let autoStart: typeof import("../auto-start.js");
let detachments: typeof import("../../sessions/detachments.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  watch = await import("../quiet-watch.js");
  registry = await import("../../sessions/registry.js");
  background = await import("../../sessions/background-work.js");
  events = await import("../event-log.js");
  autoStart = await import("../auto-start.js");
  detachments = await import("../../sessions/detachments.js");
  db = (await import("../../shared/db.js")).initDb();
});

const OWNER = "quiet-owner";
const DISPATCHER = "todo-dispatcher";
const WORKER = "quiet-worker";
const MIN = 60_000;
let base = Date.now();
let offset = 0;
const deps = {
  isEmployee: (name: string) => name === OWNER || name === WORKER || name === DISPATCHER || name === "quiet-other",
  isSystemEmployee: (name: string) => name === DISPATCHER,
  redispatch: vi.fn((_id: string, _reason: string) => ({ status: "executing" as const })),
  now: () => base + offset,
};

beforeEach(() => {
  db.prepare("DELETE FROM session_detachments").run();
  delivered.length = 0;
  deps.redispatch.mockClear();
  background.runtimeActivity.clear();
  base = Date.now();
  offset = 0;
});

// Every test's Todos stop being open work, so a later sweep never meets them.
afterEach(() => {
  db.prepare("UPDATE work_items SET status = 'cancelled' WHERE status IN ('backlog', 'executing', 'blocked')").run();
});

let counter = 0;
type SessionStatus = "idle" | "running" | "interrupted" | "error" | "waiting";

function sessionOn(employee: string, workItemId: string | null, status: SessionStatus = "idle", over: { parent?: string } = {}) {
  counter += 1;
  const session = registry.createSession({
    engine: "claude",
    source: "web",
    sourceRef: `web:quiet-${counter}`,
    employee,
    ...(over.parent ? { parentSessionId: over.parent } : {}),
  });
  db.prepare("UPDATE sessions SET status = ?, work_item_id = ?, work_item_role = ?, last_activity = ? WHERE id = ?")
    .run(status, workItemId, workItemId ? "execute" : null, new Date(base).toISOString(), session.id);
  return session.id;
}

/** An `executing` Todo, entered through a real move so it has a stint. */
function executingTodo(assignee: string, parentId?: string) {
  counter += 1;
  const item = store.createWorkItem({ title: `todo ${counter}`, status: "backlog", source: "session", assignee, ...(parentId ? { parentId } : {}) });
  transitions.transition(item.id, "executing", "board-walk");
  return item;
}

/** An executing parent owned by OWNER, its owner session idle, with an executing child worked by WORKER. */
function tree() {
  const parent = executingTodo(OWNER);
  const ownerSession = sessionOn(OWNER, parent.id);
  const child = executingTodo(WORKER, parent.id);
  const workerSession = sessionOn(WORKER, child.id);
  return { parent, ownerSession, child, workerSession };
}

const deliveries = () => delivered.map((id) => registry.getSessionDelivery(id)!);
const kinds = (id: string) => events.listWorkItemEvents(id).map((event) => event.kind).filter((kind) => kind.startsWith("quiet_"));
const sweep = () => watch.sweepQuietTodos(deps);
const at = (minutes: number) => { offset = minutes * MIN; };
/** The session answering a nudge: it spoke, then went quiet again. */
const spoke = (sessionId: string, minutes: number) =>
  db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(new Date(base + minutes * MIN).toISOString(), sessionId);

describe("a quiet executing Todo", () => {
  it("is left alone for 15 minutes, then its producer is nudged once", () => {
    const { child, workerSession } = tree();
    at(14);
    sweep();
    expect(delivered).toEqual([]);

    at(16);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({
      targetSessionId: workerSession,
      sourceKind: "work-item",
      sourceId: child.id,
      deliveryKind: "todo-quiet-nudge",
    })]);
    const { message } = deliveries()[0]!.payload;
    expect(message).toContain(child.id);
    expect(message).toContain("will not wake you");
    expect(message).toContain("`blocked`");
    expect(kinds(child.id)).toEqual(["quiet_nudged"]);

    // The window restarts at the nudge.
    at(20);
    sweep();
    expect(delivered).toHaveLength(1);
  });

  it("escalates to the parent owner once when the nudge does not move it", () => {
    const { child, ownerSession, workerSession } = tree();
    at(16);
    sweep();
    spoke(workerSession, 17);
    at(31);
    sweep();
    expect(delivered).toHaveLength(1);

    at(33);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: ownerSession, sourceId: child.id, deliveryKind: "todo-quiet-escalation" });
    const { message } = deliveries()[1]!.payload;
    expect(message).toContain(child.id);
    expect(message).toContain(workerSession);
    expect(message).toContain("nudged its session");
    expect(message).toContain("send_to_session");
    // Refused while the child's session is idle between turns, so not offered.
    expect(message).not.toContain("dispatch_work_item");
    expect(kinds(child.id)).toEqual(["quiet_nudged", "quiet_escalated"]);

    at(120);
    sweep();
    expect(delivered).toHaveLength(2);
  });

  it("does not nudge the parent, whose executing child is open work, while the child is escalated to it", () => {
    const { parent } = tree();
    at(16);
    sweep();
    at(40);
    sweep();
    expect(kinds(parent.id)).toEqual([]);
    expect(deliveries().every((delivery) => delivery.sourceId !== parent.id)).toBe(true);
  });

  it("re-dispatches an executing parent whose owner has no session that can be messaged", () => {
    const { parent, child, ownerSession } = tree();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(ownerSession);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).toHaveBeenCalledTimes(1);
    expect(deps.redispatch.mock.calls[0]![0]).toBe(parent.id);
    expect(deps.redispatch.mock.calls[0]![1]).toContain(child.id);
    expect(kinds(child.id)).toEqual(["quiet_nudged", "quiet_escalated"]);
  });

  it("tells the owner's session that delegated the child instead of re-dispatching a parent it works", () => {
    // The owner works the parent from the session that delegated the child, which is not linked to the parent.
    const parent = executingTodo(OWNER);
    const delegator = sessionOn(OWNER, null);
    const child = executingTodo(WORKER, parent.id);
    sessionOn(WORKER, child.id, "idle", { parent: delegator });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: delegator, sourceId: child.id, deliveryKind: "todo-quiet-escalation" });
    expect(events.listWorkItemEvents(child.id).find((event) => event.kind === "quiet_escalated")!.detail)
      .toMatchObject({ to: "session", sessionId: delegator });
  });

  it("tells the owner's session that created a board-walk child, which reports to the Dispatcher", () => {
    const parent = executingTodo(OWNER);
    const creator = sessionOn(OWNER, null);
    const dispatcher = sessionOn(DISPATCHER, null);
    counter += 1;
    const child = store.createWorkItem({
      title: `child ${counter}`, status: "backlog", source: "session", sourceRef: `session:${creator}:${counter}`, assignee: WORKER, parentId: parent.id,
    });
    transitions.transition(child.id, "executing", "board-walk");
    sessionOn(WORKER, child.id, "idle", { parent: dispatcher });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: creator, deliveryKind: "todo-quiet-escalation" });
  });

  it("still re-dispatches the parent when the session its producer reports to is not the owner's", () => {
    const parent = executingTodo(OWNER);
    const other = sessionOn(WORKER, null);
    const child = executingTodo(WORKER, parent.id);
    sessionOn(WORKER, child.id, "idle", { parent: other });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).toHaveBeenCalledTimes(1);
    expect(deps.redispatch.mock.calls[0]![0]).toBe(parent.id);
  });

  it("re-dispatches the parent when the delegating owner session can no longer be messaged", () => {
    const parent = executingTodo(OWNER);
    const delegator = sessionOn(OWNER, null, "error");
    const child = executingTodo(WORKER, parent.id);
    sessionOn(WORKER, child.id, "idle", { parent: delegator });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).toHaveBeenCalledTimes(1);
  });

  it("escalates a root Todo to the session its producer reports to", () => {
    const manager = sessionOn(OWNER, null);
    const item = executingTodo(WORKER);
    sessionOn(WORKER, item.id, "idle", { parent: manager });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: manager, deliveryKind: "todo-quiet-escalation" });
  });

  it("says so on the Todo when nobody above it can be messaged", () => {
    const item = executingTodo(WORKER);
    sessionOn(WORKER, item.id);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(delivered).toHaveLength(1);
    const comments = db.prepare("SELECT body, author_kind FROM work_item_comments WHERE work_item_id = ?").all(item.id) as Array<{ body: string; author_kind: string }>;
    expect(comments).toEqual([expect.objectContaining({ author_kind: "system", body: expect.stringContaining("nobody was told") })]);
  });

  it("goes straight to the escalation when no producer session can be messaged", () => {
    const { child, ownerSession, workerSession } = tree();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(workerSession);
    at(16);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: ownerSession, deliveryKind: "todo-quiet-escalation" })]);
    expect(deliveries()[0]!.payload.message).toContain("was not nudged");
    expect(deliveries()[0]!.payload.message).toContain("dispatch_work_item");
    expect(deliveries()[0]!.payload.message).toContain(workerSession);
    expect(kinds(child.id)).toEqual(["quiet_escalated"]);
  });

  it("starts again in a new executing stint", () => {
    const { child, workerSession } = tree();
    at(16);
    sweep();
    at(40);
    sweep();
    expect(delivered).toHaveLength(2);
    transitions.transition(child.id, "blocked", "board-walk", { blockKind: "needs_input" });
    transitions.transition(child.id, "executing", "operator", { human: true, manual: true });
    spoke(workerSession, 40);
    at(50);
    sweep();
    expect(delivered).toHaveLength(2);
    at(56);
    sweep();
    expect(deliveries()[2]).toMatchObject({ targetSessionId: workerSession, deliveryKind: "todo-quiet-nudge" });
  });
});

describe("a child that finished and follows its parent's lifecycle", () => {
  const noAutoStart = (id: string) => autoStart.writeAutoStartRow(db, id, false, new Date().toISOString());

  it("is not escalated once its producer answered the nudge, and it is told to nobody", () => {
    const { child, workerSession } = tree();
    noAutoStart(child.id);
    at(16);
    sweep();
    spoke(workerSession, 17);
    at(33);
    sweep();
    expect(delivered).toHaveLength(1);
    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(events.listWorkItemEvents(child.id).find((event) => event.kind === "quiet_escalated")!.detail).toMatchObject({ to: "none" });
    // The hold is visible on the Todo, so the board and the stall check can see it.
    const comments = db.prepare("SELECT body, author_kind FROM work_item_comments WHERE work_item_id = ?").all(child.id) as Array<{ body: string; author_kind: string }>;
    expect(comments).toEqual([expect.objectContaining({ author_kind: "system", body: expect.stringContaining("held as finished") })]);
    at(120);
    sweep();
    expect(delivered).toHaveLength(1);
    expect(kinds(child.id)).toEqual(["quiet_nudged", "quiet_escalated"]);
  });

  it("is escalated when the nudged session errored after the nudge", () => {
    const { ownerSession, child, workerSession } = tree();
    noAutoStart(child.id);
    at(16);
    sweep();
    db.prepare("UPDATE sessions SET status = 'error', last_activity = ? WHERE id = ?").run(new Date(base + 17 * MIN).toISOString(), workerSession);
    at(40);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: ownerSession, deliveryKind: "todo-quiet-escalation" });
    expect(events.listWorkItemEvents(child.id).find((event) => event.kind === "quiet_escalated")!.detail).toMatchObject({ to: "session" });
  });

  it("is escalated when the nudged session errored and another assignee session ran since", () => {
    const { ownerSession, child, workerSession } = tree();
    noAutoStart(child.id);
    at(16);
    sweep();
    const other = sessionOn(WORKER, child.id);
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(workerSession);
    spoke(other, 17);
    at(40);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: ownerSession, deliveryKind: "todo-quiet-escalation" });
    expect(events.listWorkItemEvents(child.id).find((event) => event.kind === "quiet_escalated")!.detail).toMatchObject({ to: "session" });
  });

  it("is still escalated when its producer never answered the nudge", () => {
    const { ownerSession, child } = tree();
    noAutoStart(child.id);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: ownerSession, deliveryKind: "todo-quiet-escalation" });
  });

  it("is still escalated when the board walk would start it", () => {
    const { ownerSession, workerSession } = tree();
    at(16);
    sweep();
    spoke(workerSession, 17);
    at(33);
    sweep();
    expect(deliveries()[1]).toMatchObject({ targetSessionId: ownerSession, deliveryKind: "todo-quiet-escalation" });
  });
});

describe("who is nudged and who is told", () => {
  it("never nudges a previous assignee's session after the Todo was reassigned", () => {
    const item = executingTodo(WORKER);
    const previous = sessionOn(WORKER, item.id);
    transitions.assignWorkItem(item.id, OWNER, null, "operator");
    at(16);
    sweep();
    expect(deliveries().map((delivery) => delivery.targetSessionId)).not.toContain(previous);
    expect(kinds(item.id)).toEqual(["quiet_escalated"]);
  });

  it("never nudges the Dispatcher linked to execute a Todo its delegate never reached", () => {
    const item = executingTodo(WORKER);
    const dispatcher = sessionOn(DISPATCHER, item.id);
    at(16);
    sweep();
    expect(deliveries().map((delivery) => delivery.targetSessionId)).not.toContain(dispatcher);
  });

  it("does not escalate a board-walk root to the Dispatcher that started it, but says so on the Todo", () => {
    const dispatcher = sessionOn(DISPATCHER, null);
    const item = executingTodo(WORKER);
    sessionOn(WORKER, item.id, "idle", { parent: dispatcher });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deliveries().map((delivery) => delivery.targetSessionId)).not.toContain(dispatcher);
    expect(kinds(item.id)).toEqual(["quiet_nudged", "quiet_escalated"]);
    const comments = db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").pluck().all(item.id) as string[];
    expect(comments).toEqual([expect.stringContaining("nobody was told")]);
  });

  it("says one minute, not one minutes", () => {
    const item = executingTodo(WORKER);
    sessionOn(WORKER, item.id);
    offset = 70_000;
    watch.sweepQuietTodos({ ...deps, windows: () => ({ afterMs: 60_000, backgroundTaskMs: 60_000 }) });
    expect(deliveries()[0]!.payload.message).toContain("for 1 minute.");
  });
});

describe("when the session or the restart is gone", () => {
  it("offers a re-dispatch once the nudged session has errored since", () => {
    const { workerSession, ownerSession } = tree();
    at(16);
    sweep();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(workerSession);
    at(40);
    sweep();
    const escalation = deliveries().find((delivery) => delivery.deliveryKind === "todo-quiet-escalation")!;
    expect(escalation.targetSessionId).toBe(ownerSession);
    expect(escalation.payload.message).toContain("dispatch_work_item");
    expect(escalation.payload.message).not.toContain("message it with send_to_session");
  });

  it("still escalates to the manager an errored root session reported to", () => {
    const manager = sessionOn(OWNER, null);
    const item = executingTodo(WORKER);
    const worker = sessionOn(WORKER, item.id, "error", { parent: manager });
    at(16);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: manager, deliveryKind: "todo-quiet-escalation" })]);
    expect(deliveries()[0]!.payload.message).toContain(worker);
  });

  const parentComments = (id: string) => db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").pluck().all(id) as string[];

  it("leaves the escalation on the parent when its re-dispatch is refused or throws", () => {
    const held = tree();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(held.ownerSession);
    deps.redispatch.mockImplementationOnce(() => ({ unavailable: "it is held until its start date" }) as never);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(parentComments(held.parent.id)).toEqual([expect.stringContaining("held until its start date")]);
    expect(parentComments(held.parent.id)[0]).toContain(held.child.id);
  });

  it("leaves the escalation on the parent when its re-dispatch throws", () => {
    const broken = tree();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(broken.ownerSession);
    deps.redispatch.mockImplementationOnce(() => { throw new Error("dispatcher spawn failed"); });
    at(16);
    sweep();
    at(40);
    sweep();
    expect(parentComments(broken.parent.id)).toEqual([expect.stringContaining("dispatcher spawn failed")]);
  });

  it.each([
    ["the gateway's own words", () => ({ unavailable: "it is held", gatewayWords: true }), ["user:usr_ana"]],
    ["words nobody calls the gateway's", () => ({ unavailable: "could not link: disk full" }), ["unrecorded", "user:usr_ana"]],
    ["an error thrown", () => { throw new Error("spawn failed"); }, ["unrecorded", "user:usr_ana"]],
  ])("records who the parent's comment is by where the reason nothing started is %s", (_what, refusal, writers) => {
    const parent = executingTodo(OWNER);
    const ownerSession = sessionOn(OWNER, parent.id);
    const child = store.createWorkItem({ title: "written by Ana", source: "session", assignee: WORKER, parentId: parent.id }, { writers: ["user:usr_ana"] });
    transitions.transition(child.id, "executing", "board-walk");
    sessionOn(WORKER, child.id);
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(ownerSession);
    deps.redispatch.mockImplementationOnce(refusal as never);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(db.prepare(
      `SELECT a.person FROM work_item_comments c JOIN text_authors a ON a.kind = 'comment' AND a.ref = c.id
        WHERE c.work_item_id = ? ORDER BY a.person`,
    ).pluck().all(parent.id)).toEqual(writers);
  });

  it("leaves nothing more when a Dispatcher is already running for the parent", () => {
    const busy = tree();
    db.prepare("UPDATE sessions SET status = 'error' WHERE id = ?").run(busy.ownerSession);
    deps.redispatch.mockImplementationOnce(() => ({ unavailable: "a Dispatcher is already running for it" }) as never);
    at(16);
    sweep();
    at(40);
    sweep();
    expect(deps.redispatch).toHaveBeenCalled();
    expect(parentComments(busy.parent.id)).toEqual([]);
  });
});

describe("an orchestrator waiting on its children", () => {
  /** A parent owned by OWNER, its owner session idle, with backlog children it created. */
  function parentWithBacklog(count: number) {
    const parent = executingTodo(OWNER);
    const ownerSession = sessionOn(OWNER, parent.id);
    counter += 1;
    const children = Array.from({ length: count }, (_, i) =>
      store.createWorkItem({ title: `waiting child ${counter}.${i}`, status: "backlog", source: "session", assignee: WORKER, parentId: parent.id }));
    return { parent, ownerSession, children };
  }

  it("is not nudged or escalated while its children wait in backlog for the board walk", () => {
    const { parent } = parentWithBacklog(2);
    at(16);
    sweep();
    at(32);
    sweep();
    at(90);
    sweep();
    expect(kinds(parent.id)).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it("is nudged about a backlog child the walk will not start, by name", async () => {
    const { writeAutoStartRow } = await import("../auto-start.js");
    const { parent, ownerSession, children } = parentWithBacklog(1);
    writeAutoStartRow(db, children[0]!.id, false, new Date().toISOString());
    at(16);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: ownerSession, sourceId: parent.id, deliveryKind: "todo-quiet-nudge" })]);
    const { message } = deliveries()[0]!.payload;
    expect(message).toContain(children[0]!.id);
    expect(message).toContain("will not start them");
    expect(message).not.toContain("background command");
  });

  it("is nudged about a backlog child assigned to the operator, by name", () => {
    const { parent, ownerSession, children } = parentWithBacklog(1);
    db.prepare("UPDATE work_items SET assignee = '@operator' WHERE id = ?").run(children[0]!.id);
    at(16);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: ownerSession, sourceId: parent.id, deliveryKind: "todo-quiet-nudge" })]);
    const { message } = deliveries()[0]!.payload;
    expect(message).toContain(children[0]!.id);
    expect(message).toContain("will not start them");
  });

  it("is nudged about a backlog child its assignee may not hold, by name", async () => {
    const scope = await import("../department-scope.js");
    const { parent, ownerSession, children } = parentWithBacklog(1);
    // A hand edit, the only way a holding outside the department rules comes about.
    db.prepare("UPDATE work_items SET assignee = 'lab-dev' WHERE id = ?").run(children[0]!.id);
    scope.setEmployeeDepartmentResolver((employee) => (employee === "lab-dev" ? "lab" : undefined));
    scope.setDepartmentScopeResolver((department) => (department === "lab" ? "scoped" : "open"));
    try {
      at(16);
      sweep();
    } finally {
      scope.setEmployeeDepartmentResolver(null);
      scope.setDepartmentScopeResolver(null);
    }
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: ownerSession, sourceId: parent.id, deliveryKind: "todo-quiet-nudge" })]);
    const { message } = deliveries()[0]!.payload;
    expect(message).toContain(children[0]!.id);
    expect(message).toContain("will not start them");
    expect(message).toContain("their assignee may not hold them");
  });

  it("still counts a backlog child with a future start date as waiting", () => {
    const { parent } = parentWithBacklog(0);
    store.createWorkItem({ title: "scheduled child", status: "backlog", source: "session", assignee: WORKER, parentId: parent.id, startAt: new Date(base + 24 * 60 * MIN).toISOString() });
    at(16);
    sweep();
    at(90);
    sweep();
    expect(kinds(parent.id)).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it("names the settled children instead of a lost background command", () => {
    const parent = executingTodo(OWNER);
    sessionOn(OWNER, parent.id);
    const child = executingTodo(WORKER, parent.id);
    transitions.transition(child.id, "in_review", "board-walk", { detail: { note: "done" } });
    at(16);
    sweep();
    const { message } = deliveries()[0]!.payload;
    expect(message).toContain(`${child.id} (in_review)`);
    expect(message).not.toContain("background command");
  });

  it("stops counting a settle wake that never got out as open work", async () => {
    const delegations = await import("../open-delegations.js");
    const parent = executingTodo(OWNER);
    const child = executingTodo(WORKER, parent.id);
    transitions.transition(child.id, "in_review", "board-walk", { detail: { note: "done" } });
    expect(delegations.hasOpenDelegations(parent.id, [], Date.now())).toBe(true);
    expect(delegations.hasOpenDelegations(parent.id, [], Date.now() + 16 * MIN)).toBe(false);
  });
});

describe("a Todo that is not quiet", () => {
  it("is never nudged while its session runs, waits, or has live background work", () => {
    const running = executingTodo(WORKER);
    sessionOn(WORKER, running.id, "running");
    const waiting = executingTodo(WORKER);
    sessionOn(WORKER, waiting.id, "waiting");
    const backgrounded = executingTodo(WORKER);
    const sub = sessionOn(WORKER, backgrounded.id);
    background.runtimeActivity.set(sub, { activeStreams: 0, backgroundAgents: 1, lastActivityAt: base });
    at(120);
    sweep();
    expect(delivered).toEqual([]);
  });

  it("is never nudged while it has an executing sub-task or a running child session", () => {
    const parent = executingTodo(OWNER);
    sessionOn(OWNER, parent.id);
    executingTodo(WORKER, parent.id);
    const spawner = executingTodo(OWNER);
    const spawnerSession = sessionOn(OWNER, spawner.id);
    sessionOn(WORKER, null, "running", { parent: spawnerSession });
    at(120);
    sweep();
    expect(deliveries().map((delivery) => delivery.sourceId)).not.toContain(parent.id);
    expect(deliveries().map((delivery) => delivery.sourceId)).not.toContain(spawner.id);
  });

  it("gets 60 minutes while its producer still counts a background shell task", () => {
    const item = executingTodo(WORKER);
    const session = sessionOn(WORKER, item.id);
    background.runtimeActivity.set(session, { activeStreams: 0, activeMonitors: 1, lastActivityAt: base });
    at(45);
    sweep();
    expect(delivered).toEqual([]);
    at(61);
    sweep();
    expect(deliveries()).toEqual([expect.objectContaining({ targetSessionId: session, deliveryKind: "todo-quiet-nudge" })]);
    expect(deliveries()[0]!.payload.message).toContain("still counts a background command");
  });

  it("is left alone when blocked, unassigned to an agent, never started, or the watch is off", () => {
    const blocked = executingTodo(WORKER);
    sessionOn(WORKER, blocked.id);
    transitions.transition(blocked.id, "blocked", "board-walk", { blockKind: "needs_input" });
    const operators = executingTodo("@operator");
    sessionOn(WORKER, operators.id);
    executingTodo(WORKER); // no session linked
    at(120);
    expect(watch.sweepQuietTodos({ ...deps, windows: () => null })).toBe(0);
    sweep();
    const ids = deliveries().map((delivery) => delivery.sourceId);
    expect(ids).not.toContain(blocked.id);
    expect(ids).not.toContain(operators.id);
  });
});

describe("G3: a quiet child below a session that detached from it", () => {
  const commentsOn = (id: string) => db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").all(id) as Array<{ body: string }>;

  /** Nudge the child, let it stay quiet, and run the escalation step. */
  function escalate() {
    at(16);
    sweep();
    at(40);
    sweep();
  }

  it("skips the session a root Todo's producer reports to, and says so on the Todo instead", () => {
    const manager = sessionOn(OWNER, null);
    const item = executingTodo(WORKER);
    const producer = sessionOn(WORKER, item.id, "idle", { parent: manager });
    detachments.detach(manager, producer, "operator");

    escalate();

    expect(deliveries().map((delivery) => delivery.deliveryKind)).toEqual(["todo-quiet-nudge"]);
    expect(commentsOn(item.id)).toEqual([expect.objectContaining({ body: expect.stringContaining("nobody was told") })]);
    expect(kinds(item.id)).toEqual(["quiet_nudged", "quiet_escalated"]);
    expect(events.listWorkItemEvents(item.id).find((event) => event.kind === "quiet_escalated")!.detail).toMatchObject({ to: "none" });
  });

  it("escalates to the same session once it is re-attached", () => {
    const manager = sessionOn(OWNER, null);
    const item = executingTodo(WORKER);
    const producer = sessionOn(WORKER, item.id, "idle", { parent: manager });
    detachments.detach(manager, producer, "operator");
    detachments.reattach(manager, producer, "operator");

    escalate();

    expect(deliveries()[1]).toMatchObject({ targetSessionId: manager, deliveryKind: "todo-quiet-escalation" });
  });

  it("skips a detached parent owner and does not start a new session for it", () => {
    const { parent, child, ownerSession, workerSession } = tree();
    detachments.detach(ownerSession, workerSession, "operator");

    escalate();

    expect(deliveries().map((delivery) => delivery.deliveryKind)).toEqual(["todo-quiet-nudge"]);
    expect(deps.redispatch).not.toHaveBeenCalled();
    expect(commentsOn(child.id)).toEqual([expect.objectContaining({ body: expect.stringContaining("nobody was told") })]);
    expect(kinds(parent.id)).toEqual([]);
  });

  it("falls through to the session the producer reports to when the parent owner detached", () => {
    const parent = executingTodo(OWNER);
    const ownerSession = sessionOn(OWNER, parent.id);
    const manager = sessionOn("quiet-other", null);
    const child = executingTodo(WORKER, parent.id);
    const producer = sessionOn(WORKER, child.id, "idle", { parent: manager });
    detachments.detach(ownerSession, producer, "operator");

    escalate();

    expect(deliveries()[1]).toMatchObject({ targetSessionId: manager, sourceId: child.id, deliveryKind: "todo-quiet-escalation" });
    expect(deliveries().some((delivery) => delivery.targetSessionId === ownerSession)).toBe(false);
  });

  it("B9: a quiet sibling that is not detached from still escalates to the owner, as before, beside a detached one", () => {
    const parent = executingTodo(OWNER);
    const ownerSession = sessionOn(OWNER, parent.id);
    const silenced = executingTodo(WORKER, parent.id);
    const silencedProducer = sessionOn(WORKER, silenced.id, "idle", { parent: ownerSession });
    const heard = executingTodo(WORKER, parent.id);
    sessionOn(WORKER, heard.id, "idle", { parent: ownerSession });
    detachments.detach(ownerSession, silencedProducer, "operator");

    escalate();

    const toOwner = deliveries().filter((delivery) => delivery.targetSessionId === ownerSession);
    expect(toOwner).toEqual([expect.objectContaining({ sourceId: heard.id, deliveryKind: "todo-quiet-escalation" })]);
    expect(kinds(silenced.id)).toEqual(["quiet_nudged", "quiet_escalated"]);
  });
});
