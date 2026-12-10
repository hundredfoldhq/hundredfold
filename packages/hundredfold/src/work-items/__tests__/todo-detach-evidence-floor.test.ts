import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-detach-floor-"));
process.env.HUNDREDFOLD_HOME = home;

type Detachments = typeof import("../todo-detachments.js");
type Registry = typeof import("../../sessions/registry.js");
type Store = typeof import("../store.js");
type Runs = typeof import("../runs.js");
type Controller = typeof import("../recovery-controller.js");
type Rows = typeof import("../recovery-rows.js");
type Reconcile = typeof import("../reconcile.js");
type EventLog = typeof import("../event-log.js");
type Transitions = typeof import("../transitions.js");

let detachments: Detachments;
let registry: Registry;
let store: Store;
let runs: Runs;
let controller: Controller;
let rows: Rows;
let reconcile: Reconcile;
let eventLog: EventLog;
let transitions: Transitions;

beforeAll(async () => {
  detachments = await import("../todo-detachments.js");
  registry = await import("../../sessions/registry.js");
  store = await import("../store.js");
  runs = await import("../runs.js");
  controller = await import("../recovery-controller.js");
  rows = await import("../recovery-rows.js");
  reconcile = await import("../reconcile.js");
  eventLog = await import("../event-log.js");
  transitions = await import("../transitions.js");
  await (await import("../../shared/db.js")).initDb();
});

const T0 = "2026-01-01T00:00:00.000Z";
const T0_END = "2026-01-01T00:05:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const T2 = "2026-01-03T00:00:00.000Z";

function attempt(todoId: string, input: { status: "idle" | "error"; lastActivity: string; failed?: boolean; role?: "execute" | "review" }) {
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web", employee: "alpha" });
  store.linkSession(todoId, session.id, null, input.role ?? "execute");
  registry.updateSession(session.id, {
    status: input.status, lastActivity: input.lastActivity,
    ...(input.failed ? { attemptOutcome: "failed" as const, lastError: "the build step exited with code 1" } : {}),
  });
  return registry.getSession(session.id)!;
}

function failedRun(todoId: string, sessionId: string, endedAt: string) {
  const run = runs.openWorkItemRun({ workItemId: todoId, sessionId });
  runs.closeWorkItemRun(run.id, { outcome: "crashed", endedAt, error: "the build step exited with code 1" });
}

function sweeps(todoId: string) {
  const rearmed: string[] = [];
  reconcile.reconcileWorkItem(todoId);
  controller.sweepTodoRecovery({ mode: "auto", rearm: (id) => { rearmed.push(id); return { status: "executing" }; } });
  // The sweep covers every open Todo in the database: only this one's re-arms are the test's business.
  return { status: store.getWorkItem(todoId)!.status, rearmed: rearmed.filter((id) => id === todoId), recovery: rows.getWorkItemRecovery(todoId) };
}

const executing = (title: string) => store.createWorkItem({ title, status: "executing", assignee: "alpha" });

describe("detaching an execute attempt raises the evidence floor to its last activity (D2a)", () => {
  it("an idle S with an open run and an older failed attempt E: both sweeps leave the Todo executing with no incident", () => {
    const item = executing("masked failure");
    const e = attempt(item.id, { status: "error", lastActivity: T0, failed: true });
    failedRun(item.id, e.id, T0_END);
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    runs.openWorkItemRun({ workItemId: item.id, sessionId: s.id });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const after = sweeps(item.id);

    expect(after.status).toBe("executing");
    expect(after.rearmed).toEqual([]);
    expect(after.recovery?.class).not.toBe("code");
    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(T1);
    expect(eventLog.latestOperatorResumeAt(item.id)).toBe(T1);
    expect(controller.classifyWorkItem(store.getWorkItem(item.id)!).class).not.toBe("code");
  });

  it("a failure of a newer session S2, after S last ran, still counts", () => {
    const item = executing("newer failure");
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    const s2 = attempt(item.id, { status: "error", lastActivity: T2, failed: true });
    failedRun(item.id, s2.id, T2);

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(reconcile.reconcileWorkItem(item.id)?.item.status).toBe("blocked");
    expect(controller.classifyWorkItem(store.getWorkItem(item.id)!)).toMatchObject({ class: "code" });
  });

  it("a re-attach closes the detachment's floor: the session's own existing receipt speaks again, and a re-detach lays a fresh one", () => {
    const item = executing("reattached floor");
    const e = attempt(item.id, { status: "error", lastActivity: T0, failed: true });
    failedRun(item.id, e.id, T0_END);
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(T1);

    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });

    expect(eventLog.latestEvidenceFloorAt(item.id)).toBeUndefined();
    expect(eventLog.latestOperatorResumeAt(item.id)).toBeUndefined();

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(T1);
  });

  it("closing one session's detachment leaves another session's floor in place", () => {
    const item = executing("two floors");
    const a = attempt(item.id, { status: "idle", lastActivity: T0 });
    const b = attempt(item.id, { status: "idle", lastActivity: T1 });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: a.id, by: "operator" });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: b.id, by: "operator" });

    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: b.id, by: "operator" });

    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(T0);
  });

  it("a review root raises no floor", () => {
    const item = executing("review root");
    const review = attempt(item.id, { status: "idle", lastActivity: T1, role: "review" });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: review.id, by: "operator" });

    expect(eventLog.latestEvidenceFloorAt(item.id)).toBeUndefined();
    expect(eventLog.latestOperatorResumeAt(item.id)).toBeUndefined();
    expect(store.listWorkItemEvents(item.id).find((event) => event.kind === "session_detached")?.detail).not.toHaveProperty("evidenceFloorAt");
  });

  it("an operator floor first, then a detach whose last activity is earlier: the floor stays the operator's", () => {
    const item = store.createWorkItem({ title: "operator floor", status: "blocked", assignee: "alpha" });
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    transitions.transition(item.id, "executing", "operator", { manual: true, human: true });
    const operatorFloor = eventLog.latestEvidenceFloorAt(item.id)!;
    expect(operatorFloor > T1).toBe(true);
    const resumeFloor = eventLog.latestOperatorResumeAt(item.id)!;
    expect(resumeFloor).toBe(operatorFloor);

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(operatorFloor);
    expect(eventLog.latestOperatorResumeAt(item.id)).toBe(operatorFloor);
  });

  it("takes the later of the operator's floor and the detach's, whichever it is", () => {
    const item = store.createWorkItem({ title: "later floor", status: "blocked", assignee: "alpha" });
    transitions.transition(item.id, "executing", "operator", { manual: true, human: true });
    const operatorFloor = eventLog.latestEvidenceFloorAt(item.id)!;
    const future = new Date(Date.parse(operatorFloor) + 3_600_000).toISOString();
    const s = attempt(item.id, { status: "idle", lastActivity: future });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(future);
    expect(eventLog.latestOperatorResumeAt(item.id)).toBe(future);
  });

  it("a later detach with an earlier last activity does not lower a floor an earlier detach raised", () => {
    const item = executing("two detaches");
    const late = attempt(item.id, { status: "idle", lastActivity: T2 });
    const early = attempt(item.id, { status: "idle", lastActivity: T1 });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: late.id, by: "operator" });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: early.id, by: "operator" });
    expect(eventLog.latestEvidenceFloorAt(item.id)).toBe(T2);
    expect(eventLog.latestOperatorResumeAt(item.id)).toBe(T2);
  });

  it("a brief that landed in S and opened its run before the turn began: recovery drops the detach-closed run, with no incident", () => {
    const item = executing("brief then detach");
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    // The run opened after S's last activity, so the floor alone cannot hide it.
    runs.openWorkItemRun({ workItemId: item.id, sessionId: s.id });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const closed = runs.listWorkItemRuns(item.id)[0];
    expect(closed).toMatchObject({ outcome: "abandoned", error: "detached" });
    expect(closed.endedAt! > T1).toBe(true);
    const after = sweeps(item.id);

    expect(after.status).toBe("executing");
    expect(after.rearmed).toEqual([]);
    expect(after.recovery?.class).not.toBe("code");
    expect(controller.classifyWorkItem(store.getWorkItem(item.id)!).class).not.toBe("code");
  });

  it("an abandoned run that is not a detach's still classifies as a failed attempt", () => {
    const item = executing("ordinary abandoned");
    const s = attempt(item.id, { status: "idle", lastActivity: T1 });
    const run = runs.openWorkItemRun({ workItemId: item.id, sessionId: s.id });
    runs.closeWorkItemRun(run.id, { outcome: "abandoned", error: "interrupted by the operator" });
    expect(controller.classifyWorkItem(store.getWorkItem(item.id)!)).toMatchObject({ class: "code" });
  });
});
