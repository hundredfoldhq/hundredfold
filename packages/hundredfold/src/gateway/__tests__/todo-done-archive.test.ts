import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { as, call, callRaw, context, home, sessionOf, startScopedHarness } from "./department-scope-harness.js";

/**
 * Archiving a done top-level Todo's session tree, through the real
 * `handleApiRequest` and `transition()`: every route to `done` archives it, a
 * sub-Todo's `done` does not, busy sessions wait until they settle, and the bulk
 * endpoint reports what the trigger would have done.
 *
 *   engineering (open): closer-dev (closeTodos), owner-dev (owns a parent), side Todos below
 */

type Harness = Awaited<ReturnType<typeof startScopedHarness>>;
let workItems: Harness["workItems"];
let registry: Harness["registry"];
let transition: typeof import("../../work-items/transitions.js").transition;
let startTodoDoneArchive: typeof import("../todo-done-archive.js").startTodoDoneArchive;
let createBusyCheck: typeof import("../../sessions/todo-archive.js").createBusyCheck;
let recheckPendingArchives: typeof import("../../sessions/todo-archive.js").recheckPendingArchives;
let notifySessionSettled: typeof import("../../sessions/settled-listeners.js").notifySessionSettled;
let pending: typeof import("../../sessions/todo-archive-pending.js");
let openWorkItemRun: typeof import("../../work-items/runs.js").openWorkItemRun;
let initDb: typeof import("../../shared/db.js").initDb;
let stop: () => void;
let autoArchive = true;

const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
const queuedKeys = new Set<string>();
const emit = ((event: string, payload: Record<string, unknown>) => { events.push({ event, payload }); }) as never;
const env = () => {
  const pendingInMemory = (key: string) => (queuedKeys.has(key) ? 1 : 0);
  return { emit, pendingInMemory, busyCheck: createBusyCheck({ pendingInMemory }) };
};

function writeEmployee(name: string, extra: string[] = []): void {
  const file = path.join(home, "org", "engineering", `${name}.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    `name: ${name}`, `displayName: ${name}`, "department: engineering", "rank: employee", "engine: claude", "model: opus", "persona: Works on engineering.", ...extra, "",
  ].join("\n"));
}

beforeAll(async () => {
  ({ workItems, registry } = await startScopedHarness());
  ({ transition } = await import("../../work-items/transitions.js"));
  ({ startTodoDoneArchive } = await import("../todo-done-archive.js"));
  ({ createBusyCheck, recheckPendingArchives } = await import("../../sessions/todo-archive.js"));
  ({ notifySessionSettled } = await import("../../sessions/settled-listeners.js"));
  pending = await import("../../sessions/todo-archive-pending.js");
  ({ openWorkItemRun } = await import("../../work-items/runs.js"));
  ({ initDb } = await import("../../shared/db.js"));
  writeEmployee("closer-dev", ["closeTodos: true"]);
  writeEmployee("owner-dev");
  const { refreshOrg } = await import("../org-registry.js") as unknown as { refreshOrg: (config?: unknown) => unknown };
  refreshOrg(context.getConfig());
  stop = startTodoDoneArchive(env(), () => autoArchive);
});
afterAll(() => stop());
beforeEach(() => {
  autoArchive = true;
  events.length = 0;
  queuedKeys.clear();
  for (const row of pending.listPendingArchives()) pending.deletePendingArchive(row.sessionId);
});

const archivedAt = (id: string) => registry.getSession(id)?.archivedAt;
const archivedEvents = () => events.filter((e) => e.event === "session:archived").map((e) => e.payload);

/** A session of `employee`, linked to `todoId` when given, hanging under `parent` when given. */
async function worker(todoId: string | null, opts: { parent?: string; employee?: string | null } = {}) {
  const session = await sessionOf(opts.employee === undefined ? "eng-dev" : opts.employee, opts.parent ? { parentSessionId: opts.parent } : {});
  if (todoId) workItems.linkSession(todoId, session.id, "delegation", "execute", { via: "delegation" });
  return session;
}

/** A root with a sub-Todo, each with a session, one delegate under the root's session, and the operator's chat linked to the root. */
async function tree(label: string, rootStatus: "executing" | "in_review" = "executing") {
  const root = workItems.createWorkItem({ title: `${label} root`, status: rootStatus });
  const child = workItems.createWorkItem({ title: `${label} child`, status: "executing", parentId: root.id });
  const rootSession = await worker(root.id);
  const childSession = await worker(child.id);
  const delegate = await worker(null, { parent: rootSession.id });
  const operatorChat = await worker(root.id, { employee: null });
  return { root, child, rootSession, childSession, delegate, operatorChat, ids: [rootSession.id, childSession.id, delegate.id] };
}

/** Make a session the most recently active, so the session table lists it before the ones it hangs under. */
const touchLater = (id: string, minutes = 5) =>
  initDb().prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(new Date(Date.now() + minutes * 60_000).toISOString(), id);

const expectArchived = (ids: string[]) => ids.forEach((id) => expect(archivedAt(id), id).toBeTruthy());
const expectKept = (ids: string[]) => ids.forEach((id) => expect(archivedAt(id), id).toBeFalsy());

describe("every route to done archives a top-level Todo's tree", () => {
  it("the operator's status route, cascading over open sub-Todos", async () => {
    const t = await tree("Operator cascade");
    const res = await call("POST", `/api/work-items/${t.root.id}/status`, { status: "done", cascade: true });
    expect(res.status).toBe(200);
    expect(workItems.getWorkItem(t.child.id)!.status).toBe("done");
    expectArchived(t.ids);
    expectKept([t.operatorChat.id]);
    expect(archivedEvents().map((p) => p.sessionId).sort()).toEqual([...t.ids].sort());
    expect(archivedEvents().every((p) => p.reason === "todo-done")).toBe(true);
    expect(events.filter((e) => e.event === "session:updated").length).toBeGreaterThanOrEqual(3);
  });

  it("an agent granted closeTodos, from review", async () => {
    const t = await tree("Closer", "in_review");
    transition(t.child.id, "done", "operator", { human: true });
    const closer = await sessionOf("closer-dev");
    const res = await as(closer.id)("POST", `/api/work-items/${t.root.id}/status`, { status: "done", note: "Merged and shipped" });
    expect(res.status).toBe(200);
    expectArchived(t.ids);
    expectKept([t.operatorChat.id]);
  });

  it("a board member's move, which the workflow bridge skips", async () => {
    const t = await tree("Member");
    transition(t.child.id, "done", "user:usr_member1", { human: true });
    expectKept(t.ids);
    transition(t.root.id, "done", "user:usr_member1", { human: true });
    expectArchived(t.ids);
  });

  it("the reconciler's own move", async () => {
    const t = await tree("Reconciler");
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "reconciler", { human: true });
    expectArchived(t.ids);
  });
});

describe("undoing the close that archived them", () => {
  const undo = (id: string, status: string) => call("PUT", `/api/work-items/${id}/status`, { status, undoClose: true });

  it("brings back the chats it archived, and not one archived before it", async () => {
    const t = await tree("Undone");
    const before = await worker(t.root.id);
    registry.archiveSession(before.id);
    await call("PUT", `/api/work-items/${t.root.id}/status`, { status: "done", cascade: true });
    expectArchived(t.ids);
    expect((await undo(t.root.id, "executing")).status).toBe(200);
    expectKept(t.ids);
    expectArchived([before.id]);
  });

  it("brings back a chat that was busy at the close and archived when it settled", async () => {
    const t = await tree("Undone after settling");
    registry.updateSession(t.childSession.id, { status: "running" });
    await call("PUT", `/api/work-items/${t.root.id}/status`, { status: "done", cascade: true });
    registry.updateSession(t.childSession.id, { status: "idle" });
    notifySessionSettled(registry.getSession(t.childSession.id)!);
    expectArchived([t.childSession.id]);
    await undo(t.root.id, "executing");
    expectKept(t.ids);
  });

  it("leaves them archived on an ordinary reopen", async () => {
    const t = await tree("Reopened");
    await call("PUT", `/api/work-items/${t.root.id}/status`, { status: "done", cascade: true });
    await call("PUT", `/api/work-items/${t.root.id}/status`, { status: "backlog" });
    expectArchived(t.ids);
  });
});

describe("the auto-archive setting (sessions.archiveOnDone)", () => {
  it("archives nothing when a top-level Todo reaches done with the setting off", async () => {
    autoArchive = false;
    const t = await tree("Setting off");
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    expectKept([...t.ids, t.operatorChat.id]);
    expect(archivedEvents()).toEqual([]);
  });

  it("still archives those sessions through the bulk action, which the setting does not gate", async () => {
    autoArchive = false;
    const t = await tree("Setting off, bulk");
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    expectKept(t.ids);
    const res = await call("POST", "/api/work-items/archive-done-sessions", {});
    expect(res.status).toBe(200);
    expectArchived(t.ids);
  });

  it("takes effect on the next move without a restart: on again archives the next done Todo", async () => {
    autoArchive = false;
    const off = await tree("Off then on, first");
    transition(off.child.id, "done", "operator", { human: true });
    transition(off.root.id, "done", "operator", { human: true });
    expectKept(off.ids);
    autoArchive = true;
    const on = await tree("Off then on, second");
    transition(on.child.id, "done", "operator", { human: true });
    transition(on.root.id, "done", "operator", { human: true });
    expectArchived(on.ids);
    expectKept(off.ids);
  });
});

describe("what does not archive", () => {
  it("a sub-Todo reaching done, however it got there, including an ancestor owner's close", async () => {
    const parent = workItems.createWorkItem({ title: "Owned parent", status: "executing", assignee: "owner-dev" });
    const child = workItems.createWorkItem({ title: "Child to close", status: "in_review", parentId: parent.id, assignee: "closer-dev" });
    const childSession = await worker(child.id);
    const owner = await sessionOf("owner-dev");
    const res = await as(owner.id)("POST", `/api/work-items/${child.id}/status`, { status: "done", note: "Accepted into the parent" });
    expect(res.status).toBe(200);
    expect(workItems.getWorkItem(child.id)!.status).toBe("done");
    expectKept([childSession.id]);
    expect(archivedEvents()).toEqual([]);
  });

  it("a top-level Todo that is cancelled", async () => {
    const t = await tree("Cancelled");
    transition(t.child.id, "cancelled", "operator", { human: true });
    transition(t.root.id, "cancelled", "operator", { human: true });
    expectKept(t.ids);
  });

  it("a session another open Todo still holds, by its link, an employee-session record or a run", async () => {
    const other = workItems.createWorkItem({ title: "Other open Todo", status: "executing" });
    const t = await tree("Shared");
    const byRun = await worker(t.root.id);
    openWorkItemRun({ workItemId: other.id, sessionId: byRun.id });
    const byRecord = await worker(t.root.id);
    const { swapEmployeeSession } = await import("../../work-items/employee-sessions.js");
    expect(swapEmployeeSession(other.id, "owner-dev", null, byRecord.id)).toBe(true);
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    expectArchived(t.ids);
    expectKept([byRun.id, byRecord.id]);
    // Once the other Todo is closed it holds nothing: the bulk action finds both.
    transition(other.id, "done", "operator", { human: true });
    const bulk = await call("POST", "/api/work-items/archive-done-sessions", { dryRun: true });
    expect(bulk.body.sessions).toBeGreaterThanOrEqual(2);
  });
});

describe("a session that is busy when its Todo is done", () => {
  async function busyTree(label: string, status: "running" | "waiting" = "running") {
    const t = await tree(label);
    registry.updateSession(t.childSession.id, { status });
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    return t;
  }

  it("is never interrupted or archived, and is queued until it settles", async () => {
    const t = await busyTree("Running");
    expectArchived([t.rootSession.id, t.delegate.id]);
    expect(archivedAt(t.childSession.id)).toBeFalsy();
    expect(registry.getSession(t.childSession.id)!.status).toBe("running");
    expect(pending.getPendingArchive(t.childSession.id)).toMatchObject({ rootWorkItemId: t.root.id });
  });

  /** The root's session waits on a delegate that is still running: both are deferred. */
  async function parentOverBusyChild(label: string) {
    const t = await tree(label);
    const busyChild = await worker(null, { parent: t.rootSession.id });
    registry.updateSession(busyChild.id, { status: "running" });
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    return { t, busyChild };
  }

  it("holds a parent back while a delegate beneath it is busy, and archives both when the delegate settles unwoken", async () => {
    const { t, busyChild } = await parentOverBusyChild("Unwoken parent");
    expectKept([t.rootSession.id, busyChild.id]);
    expect(pending.getPendingArchive(t.rootSession.id)).toMatchObject({ rootWorkItemId: t.root.id });
    expect(pending.getPendingArchive(busyChild.id)).toBeDefined();
    // The sibling delegate under the same parent is at rest, but it hangs below a session still held: it goes now.
    expectArchived([t.delegate.id]);
    events.length = 0;
    notifySessionSettled(registry.updateSession(busyChild.id, { status: "idle" })!);
    expectArchived([t.rootSession.id, busyChild.id]);
    expect(pending.listPendingArchives().filter((row) => row.rootWorkItemId === t.root.id)).toEqual([]);
    expect(archivedEvents().map((p) => p.sessionId).sort()).toEqual([busyChild.id, t.rootSession.id].sort());
  });

  it("keeps a parent the delegate's report woke until the wake turn has run", async () => {
    const { t, busyChild } = await parentOverBusyChild("Woken parent");
    const parent = registry.getSession(t.rootSession.id)!;
    // The settle has queued the report in the parent's queue before the listener runs.
    queuedKeys.add(parent.sessionKey || parent.sourceRef);
    notifySessionSettled(registry.updateSession(busyChild.id, { status: "idle" })!);
    expectArchived([busyChild.id]);
    expectKept([t.rootSession.id]);
    expect(pending.getPendingArchive(t.rootSession.id)).toBeDefined();
    // The wake turn runs and settles: now the parent goes.
    queuedKeys.clear();
    notifySessionSettled(registry.updateSession(t.rootSession.id, { status: "idle" })!);
    expectArchived([t.rootSession.id]);
    expect(pending.getPendingArchive(t.rootSession.id)).toBeUndefined();
  });

  it("keeps a parent waiting while a delegate beneath it is still busy after the first one settles", async () => {
    const t = await tree("Two delegates");
    const first = await worker(null, { parent: t.rootSession.id });
    const second = await worker(null, { parent: t.rootSession.id });
    registry.updateSession(first.id, { status: "running" });
    registry.updateSession(second.id, { status: "running" });
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    notifySessionSettled(registry.updateSession(first.id, { status: "idle" })!);
    expectArchived([first.id]);
    expectKept([t.rootSession.id, second.id]);
    expect(pending.getPendingArchive(t.rootSession.id)).toBeDefined();
    notifySessionSettled(registry.updateSession(second.id, { status: "idle" })!);
    expectArchived([second.id, t.rootSession.id]);
  });

  it("is archived by the real settle of a turn, not only by a direct call to the listener", async () => {
    const t = await tree("Real settle");
    const turn = registry.beginSessionAttempt(t.childSession.id)!;
    transition(t.child.id, "done", "operator", { human: true });
    transition(t.root.id, "done", "operator", { human: true });
    expectKept([t.childSession.id]);
    const { settleTurn } = await import("../../sessions/turn/completion.js");
    const silent = { started: async () => {}, delta: () => {}, notice: async () => {}, reply: async () => {}, waiting: async () => {}, settled: async () => {} };
    await settleTurn({ sessionId: turn.id, attemptToken: turn.attemptToken!, outcome: "succeeded", result: "done", surface: silent as never });
    expectArchived([t.childSession.id]);
    expect(pending.getPendingArchive(t.childSession.id)).toBeUndefined();
  });

  it("is archived when its running turn is stopped, which writes no settle receipt", async () => {
    const { parent, busy } = await (async () => {
      const t = await tree("Stopped");
      const busyChild = await worker(null, { parent: t.rootSession.id });
      registry.updateSession(busyChild.id, { status: "running" });
      transition(t.child.id, "done", "operator", { human: true });
      transition(t.root.id, "done", "operator", { human: true });
      return { parent: t.rootSession, busy: busyChild };
    })();
    expectKept([parent.id, busy.id]);
    const { interruptSessionTurn } = await import("../session-interrupt.js");
    interruptSessionTurn(context, registry.getSession(busy.id)!, "Interrupted: stopped", "Interrupted: stopped");
    expectArchived([busy.id, parent.id]);
  });

  it("holds a child with an interim reply held, and the parent it will wake, until the reply is relayed", async () => {
    const root = workItems.createWorkItem({ title: "Held reply root", status: "executing" });
    const sub = workItems.createWorkItem({ title: "Held reply sub", status: "executing", parentId: root.id });
    const parent = await worker(root.id);
    const child = await worker(sub.id, { parent: parent.id });
    touchLater(child.id);
    expect(registry.holdInterimReply(child.id, { text: "progress so far", workItemId: sub.id, at: 1 }, 25)).toBe(true);
    transition(sub.id, "done", "operator", { human: true });
    transition(root.id, "done", "operator", { human: true });
    expectKept([parent.id, child.id]);
    expect(pending.getPendingArchive(child.id)).toBeDefined();
    expect(pending.getPendingArchive(parent.id)).toBeDefined();
    // The relay hands the parent its wake; the child can go, the parent waits for the turn that wake runs.
    const { setHeldReplyRelay, flushHeldInterimReply } = await import("../../sessions/held-replies.js");
    const parentKey = registry.getSession(parent.id)!.sessionKey;
    setHeldReplyRelay({ maxChars: 1000, send: async () => { queuedKeys.add(parentKey); } });
    expect(await flushHeldInterimReply(child.id)).toBe(true);
    expectArchived([child.id]);
    expectKept([parent.id]);
    queuedKeys.clear();
    notifySessionSettled(registry.updateSession(parent.id, { status: "idle" })!);
    expectArchived([parent.id]);
  });

  it("holds a parent whose busy child, linked to a sub-Todo, was active more recently than it", async () => {
    const root = workItems.createWorkItem({ title: "Newer child root", status: "executing" });
    const sub = workItems.createWorkItem({ title: "Newer child sub", status: "executing", parentId: root.id });
    const parent = await worker(root.id);
    const child = await worker(sub.id, { parent: parent.id });
    registry.updateSession(child.id, { status: "running" });
    touchLater(child.id);
    const { listSessions } = await import("../../sessions/registry.js");
    const listed = listSessions({ includeArchived: true }).map((s) => s.id);
    expect(listed.indexOf(child.id)).toBeLessThan(listed.indexOf(parent.id));
    transition(sub.id, "done", "operator", { human: true });
    transition(root.id, "done", "operator", { human: true });
    expectKept([parent.id, child.id]);
    expect(pending.getPendingArchive(parent.id)).toBeDefined();
    // The child's report wakes the parent: the child goes, the parent waits for the turn the wake runs.
    const parentKey = registry.getSession(parent.id)!.sessionKey;
    queuedKeys.add(parentKey);
    notifySessionSettled(registry.updateSession(child.id, { status: "idle" })!);
    expectArchived([child.id]);
    expectKept([parent.id]);
    queuedKeys.clear();
    notifySessionSettled(registry.updateSession(parent.id, { status: "idle" })!);
    expectArchived([parent.id]);
  });

  it("keeps a parent whose busy child another open Todo holds, and archives it with neither a row nor a later wake", async () => {
    const root = workItems.createWorkItem({ title: "Held child root", status: "executing" });
    const other = workItems.createWorkItem({ title: "Held child other", status: "executing" });
    const parent = await worker(root.id);
    const child = await worker(other.id, { parent: parent.id });
    registry.updateSession(child.id, { status: "running" });
    transition(root.id, "done", "operator", { human: true });
    expectKept([parent.id, child.id]);
    expect(pending.getPendingArchive(parent.id)).toBeUndefined();
    expect(pending.getPendingArchive(child.id)).toBeUndefined();
    // The child settles and reports up: the parent is still there to take the report, and stays while the child is held.
    notifySessionSettled(registry.updateSession(child.id, { status: "idle" })!);
    expectKept([parent.id, child.id]);
    // The other Todo is done: archiving the first Todo's sessions again now takes the parent.
    transition(other.id, "done", "operator", { human: true });
    expectArchived([child.id]);
    const res = await call("POST", "/api/work-items/archive-done-sessions", {});
    expect(res.status).toBe(200);
    expectArchived([parent.id]);
  });

  it("holds a parent whose already archived child is still running", async () => {
    const root = workItems.createWorkItem({ title: "Archived child root", status: "executing" });
    const parent = await worker(root.id);
    const child = await worker(null, { parent: parent.id });
    registry.archiveSession(child.id);
    registry.updateSession(child.id, { status: "running" });
    transition(root.id, "done", "operator", { human: true });
    expectKept([parent.id]);
    expect(pending.getPendingArchive(parent.id)).toBeDefined();
    notifySessionSettled(registry.updateSession(child.id, { status: "idle" })!);
    expectArchived([parent.id]);
  });

  it("holds a parent that has a gateway wake parked in its durable queue, which the chat list's count leaves out", async () => {
    const { t, busyChild } = await parentOverBusyChild("Parked wake");
    const parent = registry.getSession(t.rootSession.id)!;
    const { enqueueQueueItem } = await import("../../sessions/queue-item-registry.js");
    const key = parent.sessionKey || parent.sourceRef;
    enqueueQueueItem(parent.id, key, "child report", { internal: true });
    notifySessionSettled(registry.updateSession(busyChild.id, { status: "idle" })!);
    expectKept([t.rootSession.id]);
    expect(pending.getPendingArchive(t.rootSession.id)).toBeDefined();
    initDb().prepare("DELETE FROM queue_items WHERE session_key = ?").run(key);
    notifySessionSettled(registry.getSession(t.rootSession.id)!);
    expectArchived([t.rootSession.id]);
  });

  it("holds a parent for a report waiting to be accepted into its queue", async () => {
    const { t, busyChild } = await parentOverBusyChild("Report pending");
    initDb().prepare(`INSERT INTO callback_deliveries (id, target_session_id, source_kind, source_id, source_attempt, source_outcome, source_version, delivery_kind, payload, status, created_at)
      VALUES ('cbd-pending-1', ?, 'session', ?, 'attempt-1', 'succeeded', 1, 'child-reply', '{"message":"m","displayMessage":"d"}', 'pending', ?)`)
      .run(t.rootSession.id, busyChild.id, new Date().toISOString());
    notifySessionSettled(registry.updateSession(busyChild.id, { status: "idle" })!);
    expectKept([t.rootSession.id]);
    initDb().prepare("UPDATE callback_deliveries SET status = 'accepted' WHERE id = 'cbd-pending-1'").run();
    notifySessionSettled(registry.getSession(t.rootSession.id)!);
    expectArchived([t.rootSession.id]);
  });

  it("is archived when it settles idle, and the row goes", async () => {
    const t = await busyTree("Settles");
    events.length = 0;
    notifySessionSettled(registry.getSession(t.childSession.id)!);
    expect(archivedAt(t.childSession.id)).toBeFalsy(); // still running: the settle listener found it busy
    const settled = registry.updateSession(t.childSession.id, { status: "idle" })!;
    notifySessionSettled(settled);
    expectArchived([t.childSession.id]);
    expect(pending.getPendingArchive(t.childSession.id)).toBeUndefined();
    expect(archivedEvents()).toEqual([{ sessionId: t.childSession.id, reason: "todo-done" }]);
  });

  it("waits while it still holds queued work, then archives when the queue is empty", async () => {
    const t = await busyTree("Queued");
    const idle = registry.updateSession(t.childSession.id, { status: "idle" })!;
    queuedKeys.add(idle.sessionKey || idle.sourceRef);
    notifySessionSettled(idle);
    expect(archivedAt(t.childSession.id)).toBeFalsy();
    expect(pending.getPendingArchive(t.childSession.id)).toBeDefined();
    queuedKeys.clear();
    notifySessionSettled(idle);
    expectArchived([t.childSession.id]);
  });

  it("is not archived when its Todo was reopened meanwhile, and the reopen drops the row at once", async () => {
    const t = await busyTree("Reopened");
    transition(t.root.id, "backlog", "operator", { human: true });
    expect(pending.getPendingArchive(t.childSession.id)).toBeUndefined();
    notifySessionSettled(registry.updateSession(t.childSession.id, { status: "idle" })!);
    expectKept([t.childSession.id]);
  });

  it("is not archived when it was picked up by another open Todo meanwhile", async () => {
    const t = await busyTree("Picked up");
    const other = workItems.createWorkItem({ title: "Takes it over", status: "executing" });
    openWorkItemRun({ workItemId: other.id, sessionId: t.childSession.id });
    notifySessionSettled(registry.updateSession(t.childSession.id, { status: "idle" })!);
    expectKept([t.childSession.id]);
    expect(pending.getPendingArchive(t.childSession.id)).toBeUndefined();
  });

  it("an explicit unarchive drops its row", async () => {
    const t = await busyTree("Unarchive");
    const res = await call("POST", `/api/sessions/${t.childSession.id}/unarchive`, {});
    expect(res.status).toBe(200);
    expect(pending.getPendingArchive(t.childSession.id)).toBeUndefined();
    notifySessionSettled(registry.updateSession(t.childSession.id, { status: "idle" })!);
    expectKept([t.childSession.id]);
  });

  it("is re-checked in one pass for several rows of one Todo", async () => {
    const { t, busyChild } = await parentOverBusyChild("Sweep");
    const second = await worker(null, { parent: t.rootSession.id });
    registry.updateSession(second.id, { status: "running" });
    // `second` went busy after the Todo was done: put its row where the sweep would find it.
    pending.addPendingArchive(second.id, t.root.id);
    registry.updateSession(busyChild.id, { status: "idle" });
    registry.updateSession(second.id, { status: "idle" });
    // One read of the whole session table for the sweep, however many rows it re-checks.
    const db = initDb();
    const prepare = db.prepare.bind(db);
    let tableReads = 0;
    const spy = vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      if (/FROM sessions\b/.test(sql) && /ORDER BY last_activity DESC$/.test(sql.trim())) tableReads += 1;
      return prepare(sql);
    }) as never);
    try {
      expect(recheckPendingArchives(env())).toBe(3);
    } finally {
      spy.mockRestore();
    }
    expect(tableReads).toBe(1);
    expectArchived([busyChild.id, second.id, t.rootSession.id]);
    expect(pending.listPendingArchives()).toEqual([]);
  });

  it("is re-checked at boot: archived when idle, dropped when its Todo is open or the session is gone", async () => {
    const t = await busyTree("Boot");
    const reopened = await busyTree("Boot reopened");
    registry.updateSession(t.childSession.id, { status: "idle" });
    registry.updateSession(reopened.childSession.id, { status: "idle" });
    // The reopen listener is not what this checks: put the row back as a crash between the two would leave it.
    transition(reopened.root.id, "backlog", "operator", { human: true });
    pending.addPendingArchive(reopened.childSession.id, reopened.root.id);
    pending.addPendingArchive("gone-session", t.root.id);
    expect(recheckPendingArchives(env())).toBe(1);
    expectArchived([t.childSession.id]);
    expectKept([reopened.childSession.id]);
    expect(pending.listPendingArchives()).toEqual([]);
  });
});

describe("POST /api/work-items/archive-done-sessions", () => {
  async function doneTodo(department: string, status: "running" | "idle" = "idle") {
    const root = workItems.createWorkItem({ title: `Old ${department}`, status: "executing", department });
    const s = await worker(root.id);
    const delegate = await worker(null, { parent: s.id });
    if (status === "running") registry.updateSession(delegate.id, { status });
    // Done before the trigger existed: nothing listening, as on a database from before.
    stop();
    try { transition(root.id, "done", "operator", { human: true }); } finally { stop = startTodoDoneArchive(env(), () => autoArchive); }
    return { root, ids: [s.id, delegate.id], s, delegate };
  }

  it("answers the counts a dry run would act on, writes nothing, and the real call matches", async () => {
    const a = await doneTodo("engineering");
    const b = await doneTodo("engineering", "running");
    expectKept([...a.ids, ...b.ids]);
    const dry = await call("POST", "/api/work-items/archive-done-sessions", { department: "engineering", dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.todos).toBeGreaterThanOrEqual(2);
    // The running delegate holds its parent back too: two sessions of the first Todo now, two waiting.
    expect(dry.body.sessions).toBeGreaterThanOrEqual(2);
    expect(dry.body.deferred).toBeGreaterThanOrEqual(2);
    expectKept([...a.ids, ...b.ids]);
    expect(pending.getPendingArchive(b.delegate.id)).toBeUndefined();
    const real = await call("POST", "/api/work-items/archive-done-sessions", { department: "engineering" });
    expect(real.body).toEqual(dry.body);
    expectArchived(a.ids);
    expectKept([b.s.id, b.delegate.id]);
    expect(pending.getPendingArchive(b.delegate.id)).toMatchObject({ rootWorkItemId: b.root.id });
    expect(pending.getPendingArchive(b.s.id)).toMatchObject({ rootWorkItemId: b.root.id });
    // Nothing is left to do: a second call is a no-op for archived work and keeps the busy ones pending.
    const again = await call("POST", "/api/work-items/archive-done-sessions", { department: "engineering" });
    expect(again.body.sessions).toBe(0);
    expect(again.body.deferred).toBe(2);
  });

  it("covers only the named board, and every board when none is named", async () => {
    const ops = await doneTodo("ops-board");
    const eng = await doneTodo("eng-board");
    const scoped = await call("POST", "/api/work-items/archive-done-sessions", { department: "ops-board" });
    expect(scoped.body).toMatchObject({ todos: 1, sessions: 2, deferred: 0 });
    expectArchived(ops.ids);
    expectKept(eng.ids);
    const all = await call("POST", "/api/work-items/archive-done-sessions", {});
    expect(all.status).toBe(200);
    expect(all.body.sessions).toBeGreaterThanOrEqual(2);
    expectArchived(eng.ids);
  });

  it("ignores Todos that are not top-level and done", async () => {
    const root = workItems.createWorkItem({ title: "Open root", status: "executing", department: "mixed-board" });
    const doneChild = workItems.createWorkItem({ title: "Done child", status: "executing", parentId: root.id });
    const s = await worker(doneChild.id);
    transition(doneChild.id, "done", "operator", { human: true });
    const res = await call("POST", "/api/work-items/archive-done-sessions", { department: "mixed-board" });
    expect(res.body).toEqual({ todos: 0, sessions: 0, deferred: 0 });
    expectKept([s.id]);
  });

  it("refuses a body that is not what it takes", async () => {
    for (const body of [{ department: "" }, { department: 7 }, { dryRun: "yes" }, [1]]) {
      const res = await call("POST", "/api/work-items/archive-done-sessions", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    // Neither an empty body nor a literal null is read as `{}`, which would archive on every board.
    for (const raw of ["", "null", "  "]) {
      const res = await callRaw("POST", "/api/work-items/archive-done-sessions", raw, { "content-type": "application/json" });
      expect(res.status, JSON.stringify(raw)).toBe(400);
    }
  });

  it("is refused to a session of an agent, to a department-scoped session, and to the remote MCP connector", async () => {
    const plain = await sessionOf("owner-dev");
    const plainRes = await as(plain.id)("POST", "/api/work-items/archive-done-sessions", { dryRun: true });
    expect(plainRes.status).toBe(403);
    expect(plainRes.body.error).toMatch(/operator-only/);

    const { writeScopedOrg } = await import("./department-scope-harness.js");
    writeScopedOrg();
    const { refreshOrg } = await import("../org-registry.js") as unknown as { refreshOrg: (config?: unknown) => unknown };
    refreshOrg(context.getConfig());
    const scoped = await sessionOf("side-dev");
    const scopedRes = await as(scoped.id)("POST", "/api/work-items/archive-done-sessions", { dryRun: true });
    expect(scopedRes.status).toBe(403);

    const { remoteMcpRouteAllowed } = await import("../remote-mcp/rules.js");
    expect(remoteMcpRouteAllowed("POST", "/api/work-items/archive-done-sessions")).toBe(false);
    const { matchScopedRoute } = await import("../department-scope/rules.js");
    expect(matchScopedRoute("POST", "/api/work-items/archive-done-sessions")).toBeUndefined();
  });

  it("is not read as a Todo id by the routes that take one", async () => {
    const get = await call("GET", "/api/work-items/archive-done-sessions");
    expect(get.status).toBe(400);
    const status = await call("POST", "/api/work-items/archive-done-sessions/status", { status: "done" });
    expect(status.status).not.toBe(200);
  });
});
