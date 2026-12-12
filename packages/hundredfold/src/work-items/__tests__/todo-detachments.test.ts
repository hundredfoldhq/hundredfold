import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-todo-detachments-"));
process.env.HUNDREDFOLD_HOME = home;

type Detachments = typeof import("../todo-detachments.js");
type Registry = typeof import("../../sessions/registry.js");
type Store = typeof import("../store.js");
type Records = typeof import("../employee-sessions.js");
type Delegation = typeof import("../employee-session-delegation.js");
type Claims = typeof import("../claims.js");
type Runs = typeof import("../runs.js");
type SessionDetachments = typeof import("../../sessions/detachments.js");
type QueueItems = typeof import("../../sessions/queue-item-registry.js");
type Departments = typeof import("../departments.js");

let detachments: Detachments;
let registry: Registry;
let store: Store;
let records: Records;
let delegation: Delegation;
let claims: Claims;
let runs: Runs;
let sessionDetachments: SessionDetachments;
let queueItems: QueueItems;
let departments: Departments;
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  detachments = await import("../todo-detachments.js");
  registry = await import("../../sessions/registry.js");
  store = await import("../store.js");
  records = await import("../employee-sessions.js");
  delegation = await import("../employee-session-delegation.js");
  claims = await import("../claims.js");
  runs = await import("../runs.js");
  sessionDetachments = await import("../../sessions/detachments.js");
  queueItems = await import("../../sessions/queue-item-registry.js");
  departments = await import("../departments.js");
  db = (await import("../../shared/db.js")).initDb();
});

function worker(todoId: string, employee: string | undefined, role: "execute" | "review" | "consult" = "execute", parentSessionId?: string) {
  const session = registry.createSession({
    engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web", employee, parentSessionId,
  });
  store.linkSession(todoId, session.id, null, role);
  return registry.getSession(session.id)!;
}

function readSession(id: string) {
  return registry.getSession(id)!;
}

describe("detachSessionFromTodo", () => {
  it("moves the link into the detachment row and clears the session's own", () => {
    const item = store.createWorkItem({ title: "move", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    const before = store.getWorkItem(item.id)!.version;

    const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator", stopRequested: true });

    expect(result.ok && result.alreadyDetached).toBe(false);
    expect(readSession(s.id).workItemId ?? null).toBeNull();
    expect(readSession(s.id).workItemRole ?? null).toBeNull();
    expect(registry.listSessionsByWorkItem(item.id)).toEqual([]);
    expect(detachments.openTodoDetachment(item.id, s.id)).toMatchObject({
      workItemId: item.id, sessionId: s.id, role: "execute", employee: "alpha", createdBy: "operator", stopRequested: true, stopped: false, reattachedAt: null,
    });
    expect(detachments.isDetachedFromTodo(s.id, item.id)).toBe(true);
    expect(detachments.detachedSessionIds(item.id)).toEqual([s.id]);
    expect(store.getWorkItem(item.id)!.version).toBeGreaterThan(before);
  });

  it("clears the self-started mark, the employee-session row and the briefs", () => {
    const item = store.createWorkItem({ title: "rows", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    registry.updateSession(s.id, { transportMeta: { [store.SELF_STARTED_META_KEY]: item.id, keep: "me" } });
    records.swapEmployeeSession(item.id, "alpha", null, s.id);
    delegation.recordLandedBrief({ briefKey: `b-${s.id}`, workItemId: item.id, employee: "alpha", sessionId: s.id, delegatorSessionId: "d1" });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(records.getEmployeeSessionRecord(item.id, "alpha")).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) FROM work_item_delegation_briefs WHERE session_id = ?").pluck().get(s.id)).toBe(0);
    expect(readSession(s.id).transportMeta).toEqual({ keep: "me" });
  });

  it("releases the claim only when the session holds it, and closes its open run abandoned/detached", () => {
    const item = store.createWorkItem({ title: "claim", assignee: "alpha", status: "executing" });
    const s = worker(item.id, "alpha");
    claims.claimWorkItem({ workItemId: item.id, owner: "dispatch:x", sessionId: s.id });
    const run = runs.openWorkItemRun({ workItemId: item.id, sessionId: s.id });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(claims.getWorkItemClaim(item.id)).toBeUndefined();
    const closed = runs.listWorkItemRuns(item.id).find((entry) => entry.id === run.id)!;
    expect(closed).toMatchObject({ outcome: "abandoned", error: "detached" });
    expect(closed.endedAt! >= closed.startedAt).toBe(true);
    expect(runs.isDetachClosedRun(closed)).toBe(true);

    const other = store.createWorkItem({ title: "someone else holds", assignee: "alpha", status: "executing" });
    const s2 = worker(other.id, "alpha");
    claims.claimWorkItem({ workItemId: other.id, owner: "delegation:y", sessionId: "not-s2" });
    detachments.detachSessionFromTodo({ todoId: other.id, sessionId: s2.id, by: "operator" });
    expect(claims.getWorkItemClaim(other.id)?.sessionId).toBe("not-s2");
  });

  it("writes session_detached with the actor, role and, for execute only, the evidence floor", () => {
    const item = store.createWorkItem({ title: "event", assignee: "alpha" });
    const exec = worker(item.id, "alpha");
    const review = worker(item.id, "beta", "review");
    registry.updateSession(exec.id, { lastActivity: "2026-01-01T00:00:00.000Z" });
    registry.updateSession(review.id, { lastActivity: "2026-01-02T00:00:00.000Z" });

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: exec.id, by: "user:u1" });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: review.id, by: "operator" });

    const events = store.listWorkItemEvents(item.id).filter((event) => event.kind === "session_detached");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ actor: "user:u1", toStatus: null, detail: { sessionId: exec.id, employee: "alpha", role: "execute", stopRequested: false, stopped: false, evidenceFloorAt: "2026-01-01T00:00:00.000Z" } });
    expect(events[1].detail).toMatchObject({ sessionId: review.id, role: "review" });
    expect(events[1].detail).not.toHaveProperty("evidenceFloorAt");
  });

  it("is a no-op success for an already detached session, checked before the root check", () => {
    const item = store.createWorkItem({ title: "twice" });
    const s = worker(item.id, "alpha");
    const first = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const eventsBefore = store.listWorkItemEvents(item.id).length;
    // The link is NULL now, so the root check would refuse: the repeat must answer before it.
    const again = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "user:u2", stopRequested: true });
    expect(again).toMatchObject({ ok: true, alreadyDetached: true, withdrawnQueueItems: 0 });
    expect(again.ok && again.detachment.id).toBe(first.ok && first.detachment.id);
    expect(store.listWorkItemEvents(item.id)).toHaveLength(eventsBefore);
  });

  it("refuses a session that is not a root of the Todo, and unknown ids", () => {
    const item = store.createWorkItem({ title: "a" });
    const other = store.createWorkItem({ title: "b" });
    const s = worker(other.id, "alpha");
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: false, code: "NOT_A_ROOT" });
    expect(readSession(s.id).workItemId).toBe(other.id);
    expect(detachments.detachSessionFromTodo({ todoId: item.id, sessionId: "nope", by: "operator" })).toMatchObject({ ok: false, code: "SESSION_NOT_FOUND" });
    expect(detachments.detachSessionFromTodo({ todoId: "ZZZ-999", sessionId: s.id, by: "operator" })).toMatchObject({ ok: false, code: "TODO_NOT_FOUND" });
  });

  it("withdraws queued rows made only of this Todo's work, and keeps a mixed row", () => {
    const item = store.createWorkItem({ title: "queue", assignee: "alpha" });
    const child = store.createWorkItem({ title: "child", parentId: item.id });
    const elsewhere = store.createWorkItem({ title: "elsewhere" });
    const s = worker(item.id, "alpha");
    const queue = (sourceId: string[]) => {
      const itemId = queueItems.enqueueQueueItem(s.id, `key-${s.id}`, "wake", { internal: true });
      for (const [index, id] of sourceId.entries()) {
        const { delivery } = registry.claimSessionDelivery({
          targetSessionId: s.id, sourceKind: "work-item", sourceId: id, sourceAttempt: `a-${itemId}-${index}`, sourceOutcome: "x", sourceVersion: 1,
          deliveryKind: "todo-mention", payload: { message: "m", displayMessage: "m" },
        });
        db.prepare("UPDATE callback_deliveries SET queue_item_id = ?, status = 'accepted' WHERE id = ?").run(itemId, delivery.id);
      }
      return itemId;
    };
    const own = queue([item.id]);
    const below = queue([child.id, item.id]);
    const mixed = queue([item.id, elsewhere.id]);
    const bare = queueItems.enqueueQueueItem(s.id, `key-${s.id}`, "operator typed this");

    const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(result.ok && result.withdrawnQueueItems).toBe(2);
    const status = (id: string) => db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(id);
    expect([own, below, mixed, bare].map(status)).toEqual(["cancelled", "cancelled", "pending", "pending"]);
    const reasons = db.prepare("SELECT last_error FROM callback_deliveries WHERE queue_item_id IN (?, ?) ORDER BY id").pluck().all(own, below);
    expect(reasons).toEqual(["todo-detached", "todo-detached", "todo-detached"]);
    expect(db.prepare("SELECT status FROM callback_deliveries WHERE queue_item_id = ? AND source_id = ?").pluck().all(mixed, item.id)).toEqual(["accepted"]);
  });

  it("keeps a queued ~ session tag, which the operator asked this session to answer, and withdraws an ordinary delivery beside it", () => {
    const item = store.createWorkItem({ title: "queue tag", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    const queue = (deliveryKind: string) => {
      const itemId = queueItems.enqueueQueueItem(s.id, `key-${s.id}`, "wake", { internal: true });
      const { delivery } = registry.claimSessionDelivery({
        targetSessionId: s.id, sourceKind: "work-item", sourceId: item.id, sourceAttempt: `a-${itemId}`, sourceOutcome: deliveryKind, sourceVersion: 1,
        deliveryKind, payload: { message: "m", displayMessage: "m" },
      });
      db.prepare("UPDATE callback_deliveries SET queue_item_id = ?, status = 'accepted' WHERE id = ?").run(itemId, delivery.id);
      return { itemId, deliveryId: delivery.id };
    };
    const tag = queue("todo-session-tag");
    const mention = queue("todo-mention");

    const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(result.ok && result.withdrawnQueueItems).toBe(1);
    const status = (id: string) => db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(id);
    expect([tag.itemId, mention.itemId].map(status)).toEqual(["pending", "cancelled"]);
    expect(db.prepare("SELECT status, last_error FROM callback_deliveries WHERE id = ?").get(tag.deliveryId)).toEqual({ status: "accepted", last_error: null });
    expect(db.prepare("SELECT last_error FROM callback_deliveries WHERE id = ?").pluck().get(mention.deliveryId)).toBe("todo-detached");
  });

  describe("the session's own delegates (step 7b)", () => {
    function delegateOf(parent: string, todoId: string, employee: string) {
      // Linked to the Todo, spawned by `parent`, and recorded as the employee's session reporting to it.
      const x = worker(todoId, employee, "execute", parent);
      records.swapEmployeeSession(todoId, employee, null, x.id);
      return x;
    }

    it("records a spec 010 detachment per delegate with this detachment's actor and clears who they report to", () => {
      const item = store.createWorkItem({ title: "delegates", assignee: "alpha" });
      const child = store.createWorkItem({ title: "delegated", parentId: item.id });
      const s = worker(item.id, "alpha");
      const x1 = delegateOf(s.id, child.id, "bravo");
      const x2 = delegateOf(s.id, item.id, "charlie");
      const unrelated = worker(child.id, "delta");
      delegation.recordLandedBrief({ briefKey: "k1", workItemId: child.id, employee: "bravo", sessionId: x1.id, delegatorSessionId: s.id });
      delegation.startBriefTurn(x1.id, ["k1"]);
      expect(records.getEmployeeSessionRecord(child.id, "bravo")).toMatchObject({ delegatorSessionId: s.id });

      const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
      expect(result.ok).toBe(true);
      const wid = result.ok ? result.detachment.id : "";

      const rows = sessionDetachments.activeDetachments(s.id);
      expect(rows.map((row) => row.childSessionId).sort()).toEqual([x1.id, x2.id].sort());
      expect(rows.every((row) => row.createdBy === `todo-detachment:${wid}`)).toBe(true);
      expect(sessionDetachments.activeDetachment(s.id, unrelated.id)).toBeUndefined();
      // The delegation time stays: a record with no delegator is a hop recorded as going to nobody.
      expect(records.getEmployeeSessionRecord(child.id, "bravo")).toMatchObject({ delegatorSessionId: null, delegatedAt: expect.any(String) });
    });

    it("finds a delegate that reports to the session only through the delegation record, before that record is cleared", () => {
      const item = store.createWorkItem({ title: "recorded delegator", assignee: "alpha" });
      const s = worker(item.id, "alpha");
      const elsewhere = registry.createSession({ engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web" });
      // Spawned by somebody else; a delegation from S landed in it, so S is who it reports to.
      const x = worker(item.id, "bravo", "execute", elsewhere.id);
      records.swapEmployeeSession(item.id, "bravo", null, x.id);
      delegation.recordLandedBrief({ briefKey: "k-rec", workItemId: item.id, employee: "bravo", sessionId: x.id, delegatorSessionId: s.id });
      delegation.startBriefTurn(x.id, ["k-rec"]);
      expect(delegation.reportingParentSessionId(readSession(x.id))).toBe(s.id);

      detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

      expect(sessionDetachments.activeDetachment(s.id, x.id)).toBeDefined();
      // Neither S nor the session that spawned it: the hop is recorded as going to nobody.
      expect(delegation.reportingParentSessionId(readSession(x.id))).toBeNull();
    });

    it("a reused delegate whose session parent is X, delegated by S, reports to neither once S is detached", async () => {
      const owner = "owner-bravo";
      const item = store.createWorkItem({ title: "reused delegate", assignee: owner });
      const s = worker(item.id, "alpha");
      // X owns the Todo from outside (it spawned the delegate); S delegated to the delegate afterwards.
      const x = registry.createSession({ engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web", employee: owner });
      const d = worker(item.id, "charlie", "execute", x.id);
      records.swapEmployeeSession(item.id, "charlie", null, d.id);
      delegation.recordLandedBrief({ briefKey: "k-reuse", workItemId: item.id, employee: "charlie", sessionId: d.id, delegatorSessionId: s.id });
      delegation.startBriefTurn(d.id, ["k-reuse"]);
      const { noticeTargetSessionId } = await import("../../sessions/turn-requester.js");
      const { owningEmployeeSession } = await import("../todo-owner-session.js");
      expect(noticeTargetSessionId(readSession(d.id))).toBe(s.id);
      detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

      // The delegate's completion notice goes nowhere, and X is not read as who started it (the child-settle wake's owner session).
      expect(noticeTargetSessionId(readSession(d.id))).toBeNull();
      expect(delegation.reportsToASession(readSession(d.id))).toBe(false);
      expect(delegation.reportsToNow(d.id)).toEqual([]);
      expect(sessionDetachments.reportingChildrenOf(s.id)).toEqual([]);
      expect(sessionDetachments.reportingChildrenOf(x.id)).toEqual([]);
      expect(owningEmployeeSession(store.getWorkItem(item.id)!, owner)).toBeUndefined();
      // Re-attach does not restore the record: S delegates again if it needs to.
      detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
      expect(noticeTargetSessionId(readSession(d.id))).toBeNull();
    });

    it("skips a delegate the operator already detached the session from, and leaves that row through re-attach", () => {
      const item = store.createWorkItem({ title: "own decision", assignee: "alpha" });
      const s = worker(item.id, "alpha");
      const own = delegateOf(s.id, item.id, "bravo");
      const cut = delegateOf(s.id, item.id, "charlie");
      sessionDetachments.detach(s.id, own.id, "operator");

      const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
      expect(sessionDetachments.activeDetachment(s.id, own.id)?.createdBy).toBe("operator");
      expect(sessionDetachments.activeDetachment(s.id, cut.id)?.createdBy).toBe(`todo-detachment:${result.ok ? result.detachment.id : ""}`);

      expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });
      expect(sessionDetachments.activeDetachment(s.id, own.id)?.createdBy).toBe("operator");
      expect(sessionDetachments.activeDetachment(s.id, cut.id)).toBeUndefined();
    });
  });
});

describe("reattachSessionToTodo", () => {
  it("restores the link and role, closes the row, takes the employee session and appends the event", () => {
    const item = store.createWorkItem({ title: "back", assignee: "alpha" });
    const s = worker(item.id, "alpha", "consult");
    records.swapEmployeeSession(item.id, "alpha", null, s.id);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(records.getEmployeeSessionRecord(item.id, "alpha")).toBeUndefined();

    const result = detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "user:u9" });

    expect(result).toEqual({ ok: true, alreadyAttached: false, employeeSession: true });
    expect(readSession(s.id)).toMatchObject({ workItemId: item.id, workItemRole: "consult" });
    expect(records.getEmployeeSessionRecord(item.id, "alpha")?.sessionId).toBe(s.id);
    expect(detachments.openTodoDetachment(item.id, s.id)).toBeUndefined();
    expect(detachments.listTodoDetachments(item.id)[0]).toMatchObject({ reattachedBy: "user:u9" });
    expect(store.listWorkItemEvents(item.id).at(-1)).toMatchObject({ kind: "session_reattached", actor: "user:u9", detail: { sessionId: s.id, role: "consult" } });
  });

  it("keeps a queue row that folded in a message of its own, whatever else it holds", () => {
    const item = store.createWorkItem({ title: "folded", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    const itemId = queueItems.enqueueQueueItem(s.id, `key-${s.id}`, "wake", { internal: true });
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: s.id, sourceKind: "work-item", sourceId: item.id, sourceAttempt: `a-${itemId}`, sourceOutcome: "x", sourceVersion: 1,
      deliveryKind: "todo-mention", payload: { message: "m", displayMessage: "m" },
    });
    db.prepare("UPDATE callback_deliveries SET queue_item_id = ?, status = 'accepted' WHERE id = ?").run(itemId, delivery.id);
    db.prepare("UPDATE queue_items SET dispatch_payload = ? WHERE id = ?").run(JSON.stringify({ foldedMessageIds: ["operator-message"] }), itemId);

    const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    expect(result.ok && result.withdrawnQueueItems).toBe(0);
    expect(db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(itemId)).toBe("pending");
    expect(db.prepare("SELECT status, last_error FROM callback_deliveries WHERE id = ?").get(delivery.id)).toEqual({ status: "accepted", last_error: null });
  });

  it("is a no-op success when already attached, and refuses a session that was never detached", () => {
    const item = store.createWorkItem({ title: "idempotent", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: false, code: "NOT_DETACHED" });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const eventsBefore = store.listWorkItemEvents(item.id).length;
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true, alreadyAttached: true });
    expect(store.listWorkItemEvents(item.id)).toHaveLength(eventsBefore);
  });

  it("refuses while another live session of the same employee works the Todo, naming it", () => {
    const item = store.createWorkItem({ title: "conflict", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const s2 = worker(item.id, "alpha");

    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" }))
      .toMatchObject({ ok: false, code: "REATTACH_CONFLICT", sessionId: s2.id });
    expect(readSession(s.id).workItemId ?? null).toBeNull();

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s2.id, by: "operator" });
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true, employeeSession: true });
  });

  it("re-attaches beside a live consult of the same employee, and refuses beside a live execute or review one", () => {
    const item = store.createWorkItem({ title: "consult beside", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const consult = worker(item.id, "alpha", "consult");
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });
    expect(readSession(consult.id).workItemId).toBe(item.id);

    // A consult S being restored is held to the same slot as any other consult of that employee.
    const spare = store.createWorkItem({ title: "consult against consult", assignee: "alpha" });
    const consultS = worker(spare.id, "alpha", "consult");
    detachments.detachSessionFromTodo({ todoId: spare.id, sessionId: consultS.id, by: "operator" });
    const otherConsult = worker(spare.id, "alpha", "consult");
    expect(detachments.reattachSessionToTodo({ todoId: spare.id, sessionId: consultS.id, by: "operator" }))
      .toMatchObject({ ok: false, code: "REATTACH_CONFLICT", sessionId: otherConsult.id });

    for (const role of ["execute", "review"] as const) {
      const again = store.createWorkItem({ title: `rival ${role}`, assignee: "alpha" });
      const first = worker(again.id, "alpha", role);
      detachments.detachSessionFromTodo({ todoId: again.id, sessionId: first.id, by: "operator" });
      const rival = worker(again.id, "alpha", role);
      expect(detachments.reattachSessionToTodo({ todoId: again.id, sessionId: first.id, by: "operator" }))
        .toMatchObject({ ok: false, code: "REATTACH_CONFLICT", sessionId: rival.id });
    }
  });

  it("does not count a dead or another employee's session as a conflict", () => {
    const item = store.createWorkItem({ title: "no conflict", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    const dead = worker(item.id, "alpha");
    registry.updateSession(dead.id, { status: "error" });
    worker(item.id, "bravo");
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });
  });

  it("holds the root slot for an employee-less root session", () => {
    const item = store.createWorkItem({ title: "root slot" });
    const make = () => {
      const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web", sessionKey: records.rootTodoSessionKey(item.id) });
      store.linkSession(item.id, session.id);
      return registry.getSession(session.id)!;
    };
    const root = make();
    expect(records.holderOf(root)).toBe("@root");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: root.id, by: "operator" });
    const second = make();
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: root.id, by: "operator" }))
      .toMatchObject({ ok: false, code: "REATTACH_CONFLICT", sessionId: second.id });
  });

  it("refuses a session that now carries another Todo", () => {
    const item = store.createWorkItem({ title: "first" });
    const next = store.createWorkItem({ title: "second" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    store.linkSession(next.id, s.id);
    expect(detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" }))
      .toMatchObject({ ok: false, code: "SESSION_LINKED_ELSEWHERE", workItemId: next.id });
  });

  it("refuses while the session is still detached from a Todo above, naming it, and writes nothing", () => {
    const parent = store.createWorkItem({ title: "above", assignee: "alpha" });
    const child = store.createWorkItem({ title: "below", parentId: parent.id, assignee: "alpha" });
    const s = worker(child.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: child.id, sessionId: s.id, by: "operator" });
    store.linkSession(parent.id, s.id);
    detachments.detachSessionFromTodo({ todoId: parent.id, sessionId: s.id, by: "operator" });

    const result = detachments.reattachSessionToTodo({ todoId: child.id, sessionId: s.id, by: "operator" });

    expect(result).toMatchObject({ ok: false, code: "ANCESTOR_DETACHED", sessionId: s.id, workItemId: parent.id });
    expect(!result.ok && result.message).toContain(parent.id);
    expect(readSession(s.id).workItemId ?? null).toBeNull();
    expect(detachments.openTodoDetachment(child.id, s.id)).toBeDefined();
    expect(store.listWorkItemEvents(child.id).some((event) => event.kind === "session_reattached")).toBe(false);

    // Re-attached above first, the same call goes through.
    expect(detachments.reattachSessionToTodo({ todoId: parent.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });
    db.prepare("UPDATE sessions SET work_item_id = NULL, work_item_role = NULL WHERE id = ?").run(s.id);
    expect(detachments.reattachSessionToTodo({ todoId: child.id, sessionId: s.id, by: "operator" })).toMatchObject({ ok: true });
  });

  it("runs the department checks the link makes: a session bound to another department is refused", () => {
    const item = store.createWorkItem({ title: "scoped", assignee: "alpha", department: "platform" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    db.prepare("UPDATE sessions SET scope_department = ? WHERE id = ?").run("elsewhere", s.id);

    // The link rule's own refusal, unchanged: thrown, not mapped to a re-attach code.
    let thrown: unknown;
    try { detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" }); } catch (err) { thrown = err; }
    expect(thrown).toMatchObject({ name: "DepartmentBoundaryError", code: "department-boundary" });
    expect((thrown as Error).message).toContain("elsewhere");
    expect(readSession(s.id).workItemId ?? null).toBeNull();
    expect(detachments.openTodoDetachment(item.id, s.id)).toBeDefined();
  });

  it("replays nothing: the withdrawn delivery stays dead-lettered", () => {
    const item = store.createWorkItem({ title: "no replay", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    const queueItem = queueItems.enqueueQueueItem(s.id, `k-${s.id}`, "mention", { internal: true });
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: s.id, sourceKind: "work-item", sourceId: item.id, sourceAttempt: "mention:c1", sourceOutcome: "x", sourceVersion: 1,
      deliveryKind: "todo-mention", payload: { message: "m", displayMessage: "m" },
    });
    db.prepare("UPDATE callback_deliveries SET queue_item_id = ?, status = 'accepted' WHERE id = ?").run(queueItem, delivery.id);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(db.prepare("SELECT status FROM callback_deliveries WHERE id = ?").pluck().get(delivery.id)).toBe("dead_letter");
    expect(db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(queueItem)).toBe("cancelled");
  });
});

describe("recordDetachmentStop", () => {
  it("writes stopped on the row and the event, and a failed stop leaves it false", () => {
    const item = store.createWorkItem({ title: "stop outcome" });
    const s = worker(item.id, "alpha");
    const result = detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator", stopRequested: true });
    const id = result.ok ? result.detachment.id : "";
    const eventDetail = () => store.listWorkItemEvents(item.id).find((event) => event.kind === "session_detached")!.detail;
    expect(eventDetail()).toMatchObject({ stopRequested: true, stopped: false });
    detachments.recordDetachmentStop(id, true);
    expect(detachments.openTodoDetachment(item.id, s.id)?.stopped).toBe(true);
    expect(eventDetail()).toMatchObject({ stopRequested: true, stopped: true, detachmentId: id });
  });
});

describe("spend and deletion follow the detachment", () => {
  it("keeps the Todo's, the tree's and the department's spend identical across a detach", () => {
    const item = store.createWorkItem({ title: "spend", assignee: "alpha", department: "eng" });
    const child = store.createWorkItem({ title: "spend child", parentId: item.id });
    const s = worker(item.id, "alpha");
    const c = worker(child.id, "bravo");
    db.prepare("UPDATE sessions SET total_cost = ? WHERE id = ?").run(1.5, s.id);
    db.prepare("UPDATE sessions SET total_cost = ? WHERE id = ?").run(0.25, c.id);
    const spend = () => ({
      todo: store.getWorkItemSpend(item.id),
      tree: store.getWorkItemTree(item.id)!.spendUsd,
      dept: departments.departmentSpend(db).get("eng"),
    });
    const before = spend();
    expect(before.todo).toBe(1.5);
    expect(before.tree).toBe(1.75);

    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(spend()).toEqual(before);

    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(spend()).toEqual(before);
  });

  it("moves with a relink and is never counted twice", () => {
    const item = store.createWorkItem({ title: "relink spend" });
    const other = store.createWorkItem({ title: "elsewhere" });
    const s = worker(item.id, "alpha");
    db.prepare("UPDATE sessions SET total_cost = ? WHERE id = ?").run(2, s.id);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(store.getWorkItemSpend(item.id)).toBe(2);

    store.linkSession(other.id, s.id);
    expect(store.getWorkItemSpend(item.id)).toBe(0);
    expect(store.getWorkItemSpend(other.id)).toBe(2);

    // Detached from both: counted once, under the newer detachment.
    detachments.detachSessionFromTodo({ todoId: other.id, sessionId: s.id, by: "operator" });
    expect(store.getWorkItemSpend(item.id) + store.getWorkItemSpend(other.id)).toBe(2);
    expect(store.getWorkItemSpend(other.id)).toBe(2);
  });

  it("refuses to delete a session that has a detachment row, open or closed", () => {
    const item = store.createWorkItem({ title: "delete" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    expect(registry.deleteSession(s.id)).toBe(false);
    expect(registry.deleteSessions([s.id])).toBe(0);
    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    detachments.reattachSessionToTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    store.linkSession(store.createWorkItem({ title: "x" }).id, s.id);
    expect(registry.getSession(s.id)).toBeDefined();
    const plain = registry.createSession({ engine: "claude", source: "web", sourceRef: `t:${crypto.randomUUID()}`, connector: "web" });
    expect(registry.deleteSession(plain.id)).toBe(true);
  });
});

describe("relinking a detached session (D4)", () => {
  it("refuses linking it to the Todo or any descendant, and allows a Todo outside the tree", () => {
    const root = store.createWorkItem({ title: "tree root" });
    const child = store.createWorkItem({ title: "tree child", parentId: root.id });
    const grandchild = store.createWorkItem({ title: "tree grandchild", parentId: child.id });
    const outside = store.createWorkItem({ title: "outside" });
    const s = worker(child.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: child.id, sessionId: s.id, by: "operator" });

    for (const target of [child.id, grandchild.id]) {
      expect(() => store.linkSession(target, s.id)).toThrowError(/detached/);
    }
    // The parent is above the detachment: only the Todo and what is below it are barred.
    expect(() => store.linkSession(root.id, s.id)).not.toThrow();
    store.linkSession(outside.id, s.id);
    expect(readSession(s.id).workItemId).toBe(outside.id);
  });

  it("the refusal carries the code and the Todo", async () => {
    const { SessionDetachedFromTodoError } = await import("../todo-detachments-schema.js");
    const item = store.createWorkItem({ title: "coded" });
    const s = worker(item.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });
    try {
      store.linkSession(item.id, s.id);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SessionDetachedFromTodoError);
      expect(error).toMatchObject({ code: "SESSION_DETACHED_FROM_TODO", workItemId: item.id });
    }
  });
});

describe("the predicates Part 2 reads", () => {
  it("answers by ancestor and lists detached sessions of the Todo and above", () => {
    const root = store.createWorkItem({ title: "p root" });
    const child = store.createWorkItem({ title: "p child", parentId: root.id });
    const s = worker(root.id, "alpha");
    detachments.detachSessionFromTodo({ todoId: root.id, sessionId: s.id, by: "operator" });
    expect(detachments.isDetachedFromTodo(s.id, child.id)).toBe(false);
    expect(detachments.isDetachedFromTodoOrAncestor(s.id, child.id)).toBe(true);
    expect(detachments.openTodoDetachmentByAncestor(s.id, child.id)?.workItemId).toBe(root.id);
    expect(detachments.detachedSessionIdsByAncestor(child.id)).toEqual([s.id]);
    expect(detachments.detachedSessionIds(child.id)).toEqual([]);
    expect(detachments.openTodoDetachmentOfSession(s.id)?.workItemId).toBe(root.id);
    detachments.reattachSessionToTodo({ todoId: root.id, sessionId: s.id, by: "operator" });
    expect(detachments.isDetachedFromTodoOrAncestor(s.id, child.id)).toBe(false);
  });
});

describe("resolveEmployeeSession after a detach", () => {
  it("never adopts the detached session: the employee's next start is a new session", () => {
    const item = store.createWorkItem({ title: "no adoption", assignee: "alpha" });
    const s = worker(item.id, "alpha");
    records.swapEmployeeSession(item.id, "alpha", null, s.id);
    detachments.detachSessionFromTodo({ todoId: item.id, sessionId: s.id, by: "operator" });

    const next = records.resolveEmployeeSession(item.id, "alpha", () => worker(item.id, "alpha"));

    expect(next.started).toBe(true);
    expect(next.session.id).not.toBe(s.id);
    expect(records.getEmployeeSessionRecord(item.id, "alpha")?.sessionId).toBe(next.session.id);
    expect(records.liveEmployeeSession(item.id, "alpha")?.id).toBe(next.session.id);
  });
});
