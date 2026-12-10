import { describe, it, expect, beforeAll, vi } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

// Throwaway registry (SESSIONS_DB resolves from HUNDREDFOLD_HOME at module load).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-dependency-block-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Store = typeof import("../store.js");
type Transitions = typeof import("../transitions.js");
type Blocks = typeof import("../blocks.js");
type Reconcile = typeof import("../reconcile.js");
type Release = typeof import("../dependency-release.js");
type Wait = typeof import("../dependency-wait.js");
type Relations = typeof import("../relations.js");
type Runs = typeof import("../runs.js");
type Controller = typeof import("../recovery-controller.js");
type Rows = typeof import("../recovery-rows.js");
type StopCause = typeof import("../stop-cause.js");
type Payload = typeof import("../../gateway/work-item-payload.js");
type Member = typeof import("../../accounts/member-serialise.js");
type StatusFields = typeof import("../../gateway/work-item-status-fields.js");

let store: Store;
let tr: Transitions;
let blocks: Blocks;
let reconcile: Reconcile;
let release: Release;
let wait: Wait;
let relations: Relations;
let runs: Runs;
let controller: Controller;
let rows: Rows;
let sc: StopCause;
let payload: Payload;
let member: Member;
let statusFields: StatusFields;
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  tr = await import("../transitions.js");
  blocks = await import("../blocks.js");
  reconcile = await import("../reconcile.js");
  release = await import("../dependency-release.js");
  wait = await import("../dependency-wait.js");
  relations = await import("../relations.js");
  runs = await import("../runs.js");
  controller = await import("../recovery-controller.js");
  rows = await import("../recovery-rows.js");
  sc = await import("../stop-cause.js");
  payload = await import("../../gateway/work-item-payload.js");
  member = await import("../../accounts/member-serialise.js");
  statusFields = await import("../../gateway/work-item-status-fields.js");
  db = (await import("../../shared/db.js")).initDb();
});

const RELEASE_ACTOR = "policy:dependency-release";
const AGENT = "session:agent-1";
const long = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

const mk = (status: "backlog" | "executing" = "backlog", extra: Record<string, unknown> = {}) =>
  store.createWorkItem({ title: `t-${Math.random().toString(36).slice(2, 8)}`, status, ...extra });

const statusOf = (id: string) => store.getWorkItem(id)?.status;
const record = (id: string) => blocks.readBlockRecord(db, id);
const events = (id: string) => store.listWorkItemEvents(id);
const finish = (id: string) => tr.transition(id, "done", "operator", { human: true });
const cancel = (id: string) => tr.transition(id, "cancelled", "operator", { human: true });
const blockedBy = (blocker: string, waiting: string) => relations.addRelation(blocker, waiting, "blocks", "operator");

/** A session of an employee, linked to the Todo as its executor, the way a Dispatcher is. */
function executorSession(id: string, workItemId: string, state: { status: "running" | "idle" | "error"; at: string; outcome?: "succeeded" | "failed" | null }): void {
  db.prepare(
    `INSERT INTO sessions (id, engine, source, source_ref, status, attempt_outcome, work_item_id, work_item_role, employee, created_at, last_activity)
     VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'execute', 'platform-worker', ?, ?)`,
  ).run(id, `web:${id}`, state.status, state.outcome ?? null, workItemId, state.at, state.at);
}

function settle(sessionId: string, outcome: "succeeded" | "failed", at = new Date().toISOString()): void {
  db.prepare("UPDATE sessions SET status = ?, attempt_outcome = ?, last_activity = ? WHERE id = ?").run(outcome === "succeeded" ? "idle" : "error", outcome, at, sessionId);
}

/** The agent lane's move to blocked, from the session that is working the Todo. */
const blockOnDependency = (id: string, sessionId: string) =>
  tr.transition(id, "blocked", `session:${sessionId}`, { agent: true, blockKind: "dependency", callerSessionId: sessionId });

/** A Todo B that is blocked by an open A and was blocked by its own running session. */
function waitingTodo(sessionStatus: "running" | "idle" = "running") {
  const a = mk("backlog");
  const b = mk("executing");
  blockedBy(a.id, b.id);
  const sessionId = `dispatcher-${b.id}`;
  executorSession(sessionId, b.id, { status: sessionStatus, at: long(1), outcome: sessionStatus === "idle" ? "succeeded" : null });
  blockOnDependency(b.id, sessionId);
  return { a, b, sessionId };
}

describe("a dependency block stays in blocked", () => {
  it("lands in blocked, and survives the blocking session running on and settling", () => {
    const { b, sessionId } = waitingTodo("running");
    expect(statusOf(b.id)).toBe("blocked");
    expect(record(b.id)).toMatchObject({ kind: "dependency", recurrences: 0 });

    // The session that declared the block is still in flight: it must not undo it.
    expect(reconcile.reconcileWorkItem(b.id)).toMatchObject({ changed: false, item: { status: "blocked" } });

    settle(sessionId, "succeeded");
    expect(reconcile.reconcileWorkItem(b.id)).toMatchObject({ changed: false, item: { status: "blocked" } });
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("blocked");
  });

  it("is not undone when the blocking session settles failed", () => {
    const { b, sessionId } = waitingTodo("running");
    settle(sessionId, "failed");
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("blocked");
  });
});

describe("re-blocking an already-blocked Todo", () => {
  it("is a no-op for every kind: no recurrence, no event", () => {
    for (const kind of ["dependency", "needs_input", "capability", "transient"] as const) {
      const wi = mk("executing");
      tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: kind });
      const before = events(wi.id).length;
      const again = tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: kind });
      expect(again.item.status).toBe("blocked");
      expect(again.escalated).toBe(false);
      expect(events(wi.id)).toHaveLength(before);
      expect(record(wi.id)).toMatchObject({ kind, recurrences: 0 });
    }
  });

  it("a different explicit kind updates the record, with no status event and the count restarted", () => {
    const wi = mk("executing");
    tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: "needs_input" });
    db.prepare("UPDATE work_item_blocks SET recurrences = 1 WHERE work_item_id = ?").run(wi.id);
    const before = events(wi.id).length;

    tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    expect(statusOf(wi.id)).toBe("blocked");
    expect(record(wi.id)).toMatchObject({ kind: "dependency", recurrences: 0 });
    expect(events(wi.id)).toHaveLength(before);

    // And a re-block that names no kind leaves the record as it is.
    tr.transition(wi.id, "blocked", AGENT, { agent: true });
    expect(record(wi.id)?.kind).toBe("dependency");
  });

  it("the loop breaker still ends a block-unblock-block cycle in an escalation", () => {
    const wi = mk("executing");
    const cycle = () => {
      tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
      tr.transition(wi.id, "executing", AGENT, { agent: true });
    };
    cycle();
    cycle();
    const third = tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    expect(third.escalated).toBe(true);
    expect(third.item.status).toBe("blocked");
  });
});

describe("releaseFinishedDependencies", () => {
  it("sends a finished wait to backlog as its own actor, and old receipts cannot pull it back", () => {
    const { a, b, sessionId } = waitingTodo("running");
    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(b.id)).toBe("blocked");

    // The blocking session settled clean a while ago; its receipt predates the release.
    settle(sessionId, "succeeded", long(1));
    finish(a.id);
    expect(release.releaseFinishedDependencies()).toBe(1);
    expect(statusOf(b.id)).toBe("backlog");
    expect(events(b.id).at(-1)).toMatchObject({ kind: "status_change", fromStatus: "blocked", toStatus: "backlog", actor: RELEASE_ACTOR, detail: { reason: "dependencies-finished" } });
    expect(JSON.stringify(events(b.id).at(-1)?.detail)).not.toMatch(/[A-Z]{3}-\d/);

    // The session's receipts predate the release: neither executing nor in_review.
    expect(reconcile.reconcileWorkItem(b.id)).toMatchObject({ changed: false, item: { status: "backlog" } });
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("backlog");
    // The same sweep finds nothing more to do.
    expect(release.releaseFinishedDependencies()).toBe(0);
  });

  it("holds a finished wait while the blocking session is still in flight, and releases it on the first tick after it settles", () => {
    // The blocker is already done when the running session blocks: the sweep could release at once.
    const a = mk("backlog");
    finish(a.id);
    const b = mk("executing");
    blockedBy(a.id, b.id);
    const sessionId = `dispatcher-${b.id}`;
    executorSession(sessionId, b.id, { status: "running", at: long(1) });
    blockOnDependency(b.id, sessionId);
    const heartbeat = (msAhead: number) =>
      db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(new Date(Date.now() + msAhead).toISOString(), sessionId);

    // The turn keeps running, and its heartbeat keeps last_activity fresh, past any floor a release would set.
    heartbeat(1_000);
    expect(release.releaseFinishedDependencies()).toBe(0);
    reconcile.reconcileWorkItem(b.id);
    expect(statusOf(b.id)).toBe("blocked");
    heartbeat(2_000);
    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(b.id)).toBe("blocked");

    // A session paused on a rate limit (`waiting`) is in flight too.
    db.prepare("UPDATE sessions SET status = 'waiting' WHERE id = ?").run(sessionId);
    expect(release.releaseFinishedDependencies()).toBe(0);

    // It settles clean; the next tick releases, and nothing pulls the Todo back to executing.
    settle(sessionId, "succeeded", new Date(Date.now() + 3_000).toISOString());
    reconcile.reconcileWorkItem(b.id);
    expect(statusOf(b.id)).toBe("blocked");
    expect(release.releaseFinishedDependencies()).toBe(1);
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("holds a finished wait across a gateway restart while the blocking turn awaits its resume", async () => {
    const registry = await import("../../sessions/registry.js");
    const a = mk("backlog");
    finish(a.id);
    const b = mk("executing");
    blockedBy(a.id, b.id);
    const sessionId = `dispatcher-${b.id}`;
    executorSession(sessionId, b.id, { status: "running", at: new Date().toISOString() });
    blockOnDependency(b.id, sessionId);

    // The restart stamps the running turn interrupted, marked for resume; the boot sweep must not read that as settled.
    registry.recoverStaleSessions();
    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(b.id)).toBe("blocked");

    // The resumed turn runs on, then settles clean; the next tick releases and the Todo stays in backlog.
    db.prepare("UPDATE sessions SET status = 'running', attempt_outcome = NULL, last_activity = ? WHERE id = ?").run(new Date(Date.now() + 1_000).toISOString(), sessionId);
    expect(release.releaseFinishedDependencies()).toBe(0);
    settle(sessionId, "succeeded", new Date(Date.now() + 2_000).toISOString());
    expect(release.releaseFinishedDependencies()).toBe(1);
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("holds a finished wait while a failed blocking attempt is still owed a queued turn", () => {
    const a = mk("backlog");
    finish(a.id);
    const b = mk("executing");
    blockedBy(a.id, b.id);
    const sessionId = `dispatcher-${b.id}`;
    executorSession(sessionId, b.id, { status: "running", at: long(1) });
    blockOnDependency(b.id, sessionId);
    settle(sessionId, "failed", long(0.5));
    const queueId = `q-${b.id}`;
    db.prepare("INSERT INTO queue_items (id, session_id, session_key, prompt, status, position, created_at) VALUES (?, ?, ?, 'resume', 'pending', 1, ?)").run(
      queueId,
      sessionId,
      `web:${sessionId}`,
      new Date().toISOString(),
    );

    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(b.id)).toBe("blocked");

    // Once the turn is no longer owed, the failed receipt is settled and the wait is released.
    db.prepare("UPDATE queue_items SET status = 'completed' WHERE id = ?").run(queueId);
    expect(release.releaseFinishedDependencies()).toBe(1);
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("does not release while a sub-task is open, and releases once the last one closes", () => {
    const a = mk("backlog");
    const p = mk("executing");
    const child = store.createWorkItem({ title: "sub-task", parentId: p.id });
    const other = store.createWorkItem({ title: "sub-task 2", parentId: p.id });
    blockedBy(a.id, p.id);
    tr.transition(p.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });

    finish(a.id);
    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(p.id)).toBe("blocked");
    expect(wait.dependencyWaitOn(p.id)).toEqual([child.id, other.id]);

    finish(child.id);
    cancel(other.id);
    expect(release.releaseFinishedDependencies()).toBe(1);
    expect(statusOf(p.id)).toBe("backlog");
  });

  it("an old failed attempt does not re-block a released Todo", () => {
    const { a, b, sessionId } = waitingTodo("running");
    settle(sessionId, "failed", long(1));
    finish(a.id);
    release.releaseFinishedDependencies();
    reconcile.reconcileActiveWorkItems();
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("releases an autoStart:false Todo to backlog and starts nothing", async () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    (await import("../auto-start.js")).writeAutoStartRow(db, b.id, false, new Date().toISOString());
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    finish(a.id);
    release.releaseFinishedDependencies();
    expect(statusOf(b.id)).toBe("backlog");
    expect(events(b.id).some((event) => event.kind === "session_linked")).toBe(false);
  });

  it("does not release for a cancelled blocker", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    cancel(a.id);
    release.releaseFinishedDependencies();
    expect(statusOf(b.id)).toBe("blocked");
  });

  it("does not release while one of two blockers is still open", () => {
    const done = mk("backlog");
    const open = mk("backlog");
    const b = mk("executing");
    blockedBy(done.id, b.id);
    blockedBy(open.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    finish(done.id);
    release.releaseFinishedDependencies();
    expect(statusOf(b.id)).toBe("blocked");
    finish(open.id);
    release.releaseFinishedDependencies();
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("does not release an escalated dependency block", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    const cycle = () => {
      tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
      tr.transition(b.id, "executing", AGENT, { agent: true });
    };
    cycle();
    cycle();
    expect(tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" }).escalated).toBe(true);
    finish(a.id);
    release.releaseFinishedDependencies();
    expect(statusOf(b.id)).toBe("blocked");
  });

  it("does not release a dependency block with no blocks edge, nor any other kind", () => {
    const orphan = mk("executing");
    tr.transition(orphan.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    const a = mk("backlog");
    const asked = mk("executing");
    blockedBy(a.id, asked.id);
    tr.transition(asked.id, "blocked", AGENT, { agent: true, blockKind: "needs_input" });
    finish(a.id);
    release.releaseFinishedDependencies();
    expect(statusOf(orphan.id)).toBe("blocked");
    expect(statusOf(asked.id)).toBe("blocked");
  });

  it("keeps a Todo with an unexpired park blocked until the park ends, then releases it", () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency", stopCause: { parkedUntil: until } });
    finish(a.id);

    expect(release.releaseFinishedDependencies()).toBe(0);
    expect(statusOf(b.id)).toBe("blocked");
    expect(sc.readStopCause(db, b.id)?.parkedUntil).toBe(until);

    // The park ending puts it back, by either sweep: here the dependency one, with the clock past the date.
    expect(release.releaseFinishedDependencies(new Date(Date.parse(until) + 1_000))).toBe(1);
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("an expired park does not hold a finished wait", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency", stopCause: { parkedUntil: new Date(Date.now() + 60_000).toISOString() } });
    // A park whose date has passed is no park, as the board reads it.
    db.prepare("UPDATE work_item_stop_cause SET parked_until = ? WHERE work_item_id = ?").run(new Date(Date.now() - 60_000).toISOString(), b.id);
    finish(a.id);
    expect(release.releaseFinishedDependencies()).toBe(1);
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("is wired into the reconciler's periodic tick", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    finish(a.id);
    vi.useFakeTimers();
    const stop = reconcile.startWorkItemReconciler(1_000);
    try {
      vi.advanceTimersByTime(1_000);
    } finally {
      stop();
      vi.useRealTimers();
    }
    expect(statusOf(b.id)).toBe("backlog");
  });

  it("is wired into the reconciler's boot pass", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    finish(a.id);
    reconcile.reconcileWorkItemsOnStartup();
    expect(statusOf(b.id)).toBe("backlog");
  });
});

describe("a dependency wait is not waiting on a person", () => {
  it("is waiting only while a blocker or sub-task is open", () => {
    const a = mk("backlog");
    const b = mk("executing");
    blockedBy(a.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    expect(wait.isDependencyWait(b.id)).toBe(true);
    expect(wait.dependencyWaitOn(b.id)).toEqual([a.id]);
    cancel(a.id);
    expect(wait.isDependencyWait(b.id)).toBe(false);

    const parent = mk("executing");
    const child = store.createWorkItem({ title: "sub", parentId: parent.id });
    tr.transition(parent.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    expect(wait.dependencyWaitOn(parent.id)).toEqual([child.id]);
    finish(child.id);
    expect(wait.isDependencyWait(parent.id)).toBe(false);
  });

  it("is not one for another kind, an escalation, or a Todo that is not blocked", () => {
    const a = mk("backlog");
    const other = mk("executing");
    blockedBy(a.id, other.id);
    tr.transition(other.id, "blocked", AGENT, { agent: true, blockKind: "needs_input" });
    expect(wait.isDependencyWait(other.id)).toBe(false);

    const loop = mk("executing");
    blockedBy(a.id, loop.id);
    const cycle = () => {
      tr.transition(loop.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
      tr.transition(loop.id, "executing", AGENT, { agent: true });
    };
    cycle();
    cycle();
    tr.transition(loop.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    expect(wait.isDependencyWait(loop.id)).toBe(false);

    // Once back at work it keeps its dependency record, but it is not blocked, so it waits on nothing.
    const resumed = mk("executing");
    blockedBy(a.id, resumed.id);
    tr.transition(resumed.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    tr.transition(resumed.id, "executing", AGENT, { agent: true });
    expect(record(resumed.id)?.kind).toBe("dependency");
    expect(wait.isDependencyWait(resumed.id)).toBe(false);
  });

  it("names open blockers first, then open sub-tasks, at most five, in one batched call", () => {
    const b = mk("executing");
    const blockers = Array.from({ length: 4 }, () => mk("backlog"));
    for (const blocker of blockers) blockedBy(blocker.id, b.id);
    const sub1 = store.createWorkItem({ title: "sub1", parentId: b.id });
    store.createWorkItem({ title: "sub2", parentId: b.id });
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });

    const waits = wait.dependencyWaitsFor([b.id, blockers[0].id]);
    expect(waits.get(b.id)).toEqual([...blockers.map((blocker) => blocker.id), sub1.id]);
    expect(waits.has(blockers[0].id)).toBe(false);
  });

  it("classifies as waiting on other work, not a failed attempt, and auto mode does not re-arm it", () => {
    const { a, b, sessionId } = waitingTodo("running");
    settle(sessionId, "succeeded");
    const run = runs.openWorkItemRun({ workItemId: b.id, sessionId });
    runs.closeWorkItemRun(run.id, { outcome: "blocked", endedAt: new Date().toISOString(), error: null });

    expect(controller.classifyWorkItem(store.getWorkItem(b.id)!)).toEqual({ class: "operator", lane: "operator", reason: "waiting on other work to finish" });

    const rearm: string[] = [];
    controller.sweepTodoRecovery({ mode: "auto", rearm: (id) => { rearm.push(id); return { status: "executing" }; } });
    expect(rearm).not.toContain(b.id);
    expect(rows.getWorkItemRecovery(b.id)).toMatchObject({ class: "operator", lane: "operator", reason: "waiting on other work to finish" });

    // With nothing left open it is no dependency wait, and reads as it always did.
    cancel(a.id);
    expect(controller.classifyWorkItem(store.getWorkItem(b.id)!)).toMatchObject({ class: "code", lane: "manager" });
  });

  it("keeps a parent waiting on its own open sub-task out of Needs you, and puts it back when that closes", () => {
    const parent = mk("executing");
    const child = store.createWorkItem({ title: "sub", parentId: parent.id });
    tr.transition(parent.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });
    const queue = () => store.listWorkItems({ needsAttentionFor: "operator", needsAttentionOperator: true }).map((item) => item.id);

    expect(queue()).not.toContain(parent.id);
    expect(payload.compactWorkItem(store.getWorkItem(parent.id)!).attentionLane).toBeNull();
    finish(child.id);
    // Nothing is left open and no blocker released it: it needs a person to look.
    expect(queue()).toContain(parent.id);
  });

  it("has no attention lane, and stays out of Needs you while a person's own block does not", () => {
    const { a, b } = waitingTodo("running");
    const asked = mk("executing");
    tr.transition(asked.id, "blocked", AGENT, { agent: true, blockKind: "needs_input" });
    // A stale lane left by the run that blocked it must not put it on a desk.
    rows.upsertWorkItemRecovery({ workItemId: b.id, incidentId: "stale", class: "code", lane: "manager", reason: "the attempt failed in the work itself" });

    const queue = () => store.listWorkItems({ needsAttentionFor: "operator", needsAttentionOperator: true }).map((item) => item.id);
    expect(queue()).toContain(asked.id);
    expect(queue()).not.toContain(b.id);
    expect(payload.compactWorkItem(store.getWorkItem(b.id)!).attentionLane).toBeNull();
    expect(payload.fullWorkItemPayload(store.getWorkItem(b.id)!).attentionLane).toBeNull();

    // Once nothing is open it is an ordinary stop again, with the lane recovery gave it.
    cancel(a.id);
    expect(queue()).toContain(b.id);
    expect(payload.compactWorkItem(store.getWorkItem(b.id)!).attentionLane).toBe("manager");
  });
});

describe("waitingOn on the wire", () => {
  it("is on the compact row, the page, and the detail, only for a dependency wait", () => {
    const { a, b } = waitingTodo("running");
    const plain = mk("backlog");

    expect(payload.compactWorkItem(store.getWorkItem(b.id)!)).toMatchObject({ waitingOn: [a.id] });
    expect(payload.compactWorkItem(plain)).not.toHaveProperty("waitingOn");
    expect(payload.fullWorkItemPayload(store.getWorkItem(b.id)!)).toMatchObject({ waitingOn: [a.id] });
    expect(payload.fullWorkItemPayload(plain)).not.toHaveProperty("waitingOn");

    const page = payload.workItemPagePayload(store.queryWorkItems({ limit: 200 })) as { workItems: Array<{ id: string; waitingOn?: string[] }> };
    expect(page.workItems.find((row) => row.id === b.id)?.waitingOn).toEqual([a.id]);
    expect(page.workItems.find((row) => row.id === plain.id)).not.toHaveProperty("waitingOn");
  });

  it("is read in one batched query per page, however many Todos wait", () => {
    for (let i = 0; i < 3; i++) waitingTodo("running");
    const prepared: string[] = [];
    const originalPrepare = db.prepare.bind(db);
    (db as { prepare: typeof db.prepare }).prepare = ((sql: string) => {
      prepared.push(sql);
      return originalPrepare(sql);
    }) as typeof db.prepare;
    try {
      payload.workItemPagePayload(store.queryWorkItems({ limit: 500 }));
    } finally {
      (db as { prepare: typeof db.prepare }).prepare = originalPrepare;
    }
    // One for the blocked flag, one for what the waits wait on: not one per row.
    expect(prepared.filter((sql) => sql.includes("work_item_relations"))).toHaveLength(2);
  });

  it("is scrubbed for a member to the Todos they may read, and absent when none is left", () => {
    const readable = mk("backlog");
    const hidden = mk("backlog");
    const b = mk("executing");
    blockedBy(hidden.id, b.id);
    blockedBy(readable.id, b.id);
    tr.transition(b.id, "blocked", AGENT, { agent: true, blockKind: "dependency" });

    const viewerFor = (allowed: Set<string>) => {
      const viewer = new member.Viewer(db, "user:reader");
      viewer.holdsTodo = (id: string) => allowed.has(id);
      return viewer;
    };
    const rowOf = (viewer: InstanceType<typeof member.Viewer>) => {
      const page = member.memberPagePayload(store.queryWorkItems({ limit: 500 }), viewer) as { workItems: Array<{ id: string; waitingOn?: string[] }> };
      return page.workItems.find((row) => row.id === b.id)!;
    };

    expect(rowOf(viewerFor(new Set([readable.id]))).waitingOn).toEqual([readable.id]);
    expect(rowOf(viewerFor(new Set()))).not.toHaveProperty("waitingOn");
    expect(member.memberDetailPayload(viewerFor(new Set([readable.id])), store.getWorkItem(b.id)!).waitingOn).toEqual([readable.id]);
    expect(member.memberDetailPayload(viewerFor(new Set()), store.getWorkItem(b.id)!)).not.toHaveProperty("waitingOn");
  });
});

describe("a park may ride a dependency block", () => {
  it("accepts parkedUntil with blockKind dependency, on the route's parse and the store's write", () => {
    const until = new Date(Date.now() + 86_400_000).toISOString();
    expect(sc.parkRefusal(until, "blocked")).toBeUndefined();
    expect(sc.parkRefusal(until, "backlog")).toBe(sc.PARKED_UNTIL_NEEDS_STOP);
    expect(statusFields.parseStatusUpdateFields({ parkedUntil: until, blockKind: "dependency" }, "blocked", false)).toMatchObject({ ok: true, blockKind: "dependency", stopCause: { parkedUntil: until } });

    const wi = mk("executing");
    tr.transition(wi.id, "blocked", AGENT, { agent: true, blockKind: "dependency", stopCause: { parkedUntil: until } });
    expect(statusOf(wi.id)).toBe("blocked");
    expect(sc.readStopCause(db, wi.id)?.parkedUntil).toBe(until);
  });
});
