import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-detachments-"));
process.env.HUNDREDFOLD_HOME = home;

// Passthrough spies: the fast-path test counts how often the walk reaches them.
vi.mock("../../work-items/employee-session-delegation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../work-items/employee-session-delegation.js")>();
  return { ...actual, reportingParentSessionId: vi.fn(actual.reportingParentSessionId), reportsToNow: vi.fn(actual.reportsToNow) };
});
vi.mock("../registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../registry.js")>();
  return { ...actual, getSession: vi.fn(actual.getSession) };
});

type Detachments = typeof import("../detachments.js");
type Registry = typeof import("../registry.js");
type Delegation = typeof import("../../work-items/employee-session-delegation.js");
type WorkItems = typeof import("../../work-items/store.js");
let commentAdd: typeof import("../../work-items/comment-add.js");

let detachments: Detachments;
let registry: Registry;
let delegation: Delegation;
let workItems: WorkItems;
let db: Database.Database;
let recordNewDelegateSession: Delegation["recordNewDelegateSession"];

beforeAll(async () => {
  detachments = await import("../detachments.js");
  registry = await import("../registry.js");
  delegation = await import("../../work-items/employee-session-delegation.js");
  workItems = await import("../../work-items/store.js");
  commentAdd = await import("../../work-items/comment-add.js");
  db = (await import("../../shared/db.js")).initDb();
  recordNewDelegateSession = delegation.recordNewDelegateSession;
});

afterAll(() => {
  db.close();
});

beforeEach(() => {
  db.prepare("DELETE FROM session_detachments").run();
});

let seq = 0;
function session(parentSessionId?: string, extra: { employee?: string } = {}) {
  return registry.createSession({ engine: "claude", source: "web", sourceRef: `dt-${++seq}`, parentSessionId, ...extra });
}

/** A chain of sessions, each the parent of the next; `chain(2)` is [top, child, grandchild]. */
function chain(depth: number) {
  const ids = [session().id];
  for (let i = 0; i < depth; i++) ids.push(session(ids[i]).id);
  return ids;
}

describe("detach, reattach and the active set", () => {
  it("records a detachment once and says so on a repeat", () => {
    const [p, c] = chain(1) as [string, string];
    const first = detachments.detach(p, c, `session:${p}`);
    expect(first.alreadyDetached).toBe(false);
    expect(first.detachment).toMatchObject({ parentSessionId: p, childSessionId: c, createdBy: `session:${p}`, suppressed: 0 });
    const again = detachments.detach(p, c, "operator");
    expect(again.alreadyDetached).toBe(true);
    expect(again.detachment.createdBy).toBe(`session:${p}`); // the first record stands
    expect(detachments.activeDetachments(p)).toHaveLength(1);
  });

  it("answers hasActiveDetachments per parent, and drops it on reattach", () => {
    const [p, c] = chain(1) as [string, string];
    expect(detachments.hasActiveDetachments(p)).toBe(false);
    detachments.detach(p, c, "operator");
    expect(detachments.hasActiveDetachments(p)).toBe(true);
    expect(detachments.hasActiveDetachments(c)).toBe(false);
    expect(detachments.reattach(p, c, "operator").reattached).toBe(true);
    expect(detachments.hasActiveDetachments(p)).toBe(false);
    expect(detachments.activeDetachments(p)).toEqual([]);
  });

  it("keeps the row as the audit record on reattach, and a repeat reattach is a no-op", () => {
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, "creation");
    detachments.noteSuppressed(p, c);
    const done = detachments.reattach(p, c, `session:${p}`, "2026-01-01T00:00:00.000Z");
    expect(done).toEqual({ reattached: true, suppressed: 1 });
    expect(db.prepare("SELECT reattached_at, reattached_by, created_by FROM session_detachments").get())
      .toEqual({ reattached_at: "2026-01-01T00:00:00.000Z", reattached_by: `session:${p}`, created_by: "creation" });
    expect(detachments.reattach(p, c, "operator")).toEqual({ reattached: false, suppressed: 1 });
    expect(detachments.reattach(p, "never-detached", "operator")).toEqual({ reattached: false, suppressed: 0 });
  });

  it("reactivates a reattached pair on a new detach, with the new actor and the old suppressed count", () => {
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, `session:${p}`);
    detachments.noteSuppressed(p, c);
    detachments.reattach(p, c, `session:${p}`);
    expect(detachments.detachedSourceFor(p, c)).toBeUndefined();
    const again = detachments.detach(p, c, "operator", "2026-02-02T00:00:00.000Z");
    expect(again.alreadyDetached).toBe(false);
    expect(again.detachment).toMatchObject({ createdBy: "operator", createdAt: "2026-02-02T00:00:00.000Z", suppressed: 1 });
    expect(detachments.detachedSourceFor(p, c)?.childSessionId).toBe(c);
    expect(db.prepare("SELECT reattached_at FROM session_detachments").pluck().get()).toBeNull();
  });

  it("counts a suppressed wake only against an active detachment", () => {
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, "operator");
    detachments.noteSuppressed(p, c);
    detachments.noteSuppressed(p, c);
    expect(detachments.activeDetachments(p)[0]!.suppressed).toBe(2);
    detachments.reattach(p, c, "operator");
    detachments.noteSuppressed(p, c);
    expect(db.prepare("SELECT suppressed FROM session_detachments").pluck().get()).toBe(2);
  });
});

describe("detachedSourceFor", () => {
  it("matches the child itself, a grandchild and a great-grandchild, and names the detachment", () => {
    const [p, c, g, gg] = chain(3) as [string, string, string, string];
    detachments.detach(p, c, "operator");
    for (const source of [c, g, gg]) expect(detachments.detachedSourceFor(p, source)).toMatchObject({ parentSessionId: p, childSessionId: c });
  });

  it("does not match an unrelated session, the parent itself, or a sibling the parent still listens to", () => {
    const [p, c] = chain(1) as [string, string];
    const sibling = session(p).id;
    const unrelated = session().id;
    detachments.detach(p, c, "operator");
    expect(detachments.detachedSourceFor(p, unrelated)).toBeUndefined();
    expect(detachments.detachedSourceFor(p, p)).toBeUndefined();
    expect(detachments.detachedSourceFor(p, sibling)).toBeUndefined();
    expect(detachments.detachedSourceFor(p, "no-such-session")).toBeUndefined();
  });

  it("is one-directional: the detached child still reports to its own descendants, and upward nothing changes", () => {
    const [p, c, g] = chain(2) as [string, string, string];
    detachments.detach(p, c, "operator");
    // A wake for the child from its own child is not a wake for the parent.
    expect(detachments.detachedSourceFor(c, g)).toBeUndefined();
    // Nor does the parent's detachment name the parent's own ancestors.
    const above = session().id;
    expect(detachments.detachedSourceFor(above, p)).toBeUndefined();
  });

  it("detaching a grandchild leaves its parent attached", () => {
    const [p, c, g, gg] = chain(3) as [string, string, string, string];
    detachments.detach(p, g, "operator");
    expect(detachments.detachedSourceFor(p, c)).toBeUndefined();
    expect(detachments.detachedSourceFor(p, g)).toBeDefined();
    expect(detachments.detachedSourceFor(p, gg)).toBeDefined();
  });

  it("follows the recorded delegator, not the session parent, for a child with two parents", () => {
    const p = session().id;
    const q = session().id;
    const todo = workItems.createWorkItem({ title: "delegated", source: "human" });
    const child = session(q, { employee: "worker" }).id;
    workItems.linkSession(todo.id, child, null, "execute");
    recordNewDelegateSession(todo.id, "worker", child, p);
    expect(delegation.reportingParentSessionId(registry.getSession(child)!)).toBe(p);

    detachments.detach(p, child, "operator");
    expect(detachments.detachedSourceFor(p, child)).toBeDefined();
    // It reports to P, so Q hears of it as it always did.
    detachments.detach(q, session().id, "operator");
    expect(detachments.detachedSourceFor(q, child)).toBeUndefined();
  });

  it("reportingChildrenOf lists a child under the one session it reports to, not under its session parent", () => {
    const p = session().id;
    const q = session().id;
    const todo = workItems.createWorkItem({ title: "delegated", source: "human" });
    const child = session(q, { employee: "worker" }).id;
    workItems.linkSession(todo.id, child, null, "execute");
    recordNewDelegateSession(todo.id, "worker", child, p);
    const plain = session(q).id;

    expect(detachments.reportingChildrenOf(p)).toEqual([child]);
    expect(detachments.reportingChildrenOf(q)).toEqual([plain]);
  });

  it("reportingChildrenOf ignores a recorded delegator whose brief has not been delegated yet", () => {
    const p = session().id;
    const q = session().id;
    const todo = workItems.createWorkItem({ title: "delegated", source: "human" });
    const child = session(q, { employee: "worker" }).id;
    workItems.linkSession(todo.id, child, null, "execute");
    recordNewDelegateSession(todo.id, "worker", child, p);
    db.prepare("UPDATE work_item_employee_sessions SET delegated_at = NULL WHERE session_id = ?").run(child);
    expect(detachments.reportingChildrenOf(p)).not.toContain(child);
  });

  it("ends on a cycle in the reporting chain instead of looping", () => {
    const p = session().id;
    const a = session().id;
    const b = session(a).id;
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(b, a);
    detachments.detach(p, session(p).id, "operator");
    const spy = vi.mocked(delegation.reportsToNow);
    spy.mockClear();
    expect(detachments.detachedSourceFor(p, a)).toBeUndefined();
    expect(spy.mock.calls.length).toBeLessThan(5);
  });

  it("gives up past the hop cap and finds nothing", () => {
    const ids = chain(detachments.DETACHMENT_WALK_MAX_HOPS + 6);
    const p = ids[0]!;
    detachments.detach(p, ids[1]!, "operator");
    expect(detachments.detachedSourceFor(p, ids[10]!)).toBeDefined();
    expect(detachments.detachedSourceFor(p, ids[ids.length - 1]!)).toBeUndefined();
  });

  it("costs one query and no walk for a target with no active detachment", () => {
    const [p, c, g] = chain(2) as [string, string, string];
    const walk = vi.mocked(delegation.reportsToNow);
    const read = vi.mocked(registry.getSession);
    walk.mockClear();
    read.mockClear();
    expect(detachments.detachedSourceFor(p, g)).toBeUndefined();
    expect(walk).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();

    // The same call with a detachment on the target does walk.
    detachments.detach(p, c, "operator");
    expect(detachments.detachedSourceFor(p, g)).toBeDefined();
    expect(read).toHaveBeenCalled();
    expect(walk).toHaveBeenCalled();

    // And a target whose only detachment was re-attached is back on the fast path.
    detachments.reattach(p, c, "operator");
    walk.mockClear();
    read.mockClear();
    expect(detachments.detachedSourceFor(p, g)).toBeUndefined();
    expect(walk).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("detachedTodoSourceFor", () => {
  function todoOf(sessionId: string, parentId?: string) {
    const todo = workItems.createWorkItem({ title: "work", source: "human", ...(parentId ? { parentId } : {}) });
    workItems.linkSession(todo.id, sessionId, null, "execute");
    return todo;
  }

  it("matches a Todo executed in the detached subtree, and one below it, and not another child's", () => {
    const [p, c, g] = chain(2) as [string, string, string];
    const other = session(p).id;
    const cTodo = todoOf(c);
    const gTodo = todoOf(g, cTodo.id);
    const below = workItems.createWorkItem({ title: "unstarted", source: "human", parentId: cTodo.id });
    const otherTodo = todoOf(other);
    const bare = workItems.createWorkItem({ title: "no session", source: "human" });
    detachments.detach(p, c, "operator");
    expect(detachments.detachedTodoSourceFor(p, cTodo.id)?.childSessionId).toBe(c);
    expect(detachments.detachedTodoSourceFor(p, gTodo.id)?.childSessionId).toBe(c);
    expect(detachments.detachedTodoSourceFor(p, below.id)?.childSessionId).toBe(c);
    expect(detachments.detachedTodoSourceFor(p, otherTodo.id)).toBeUndefined();
    expect(detachments.detachedTodoSourceFor(p, bare.id)).toBeUndefined();
    expect(detachments.detachedTodoSourceFor(p, "ZZZ-99999")).toBeUndefined();
  });

  it("ignores a session that only consulted on the Todo", () => {
    const [p, c] = chain(1) as [string, string];
    const todo = workItems.createWorkItem({ title: "reviewed", source: "human" });
    workItems.linkSession(todo.id, c, null, "consult");
    detachments.detach(p, c, "operator");
    expect(detachments.detachedTodoSourceFor(p, todo.id)).toBeUndefined();
  });

  it("is on the fast path for a parent with no detachments", () => {
    const [p, , g] = chain(2) as [string, string, string];
    const todo = todoOf(g);
    const read = vi.mocked(registry.getSession);
    read.mockClear();
    expect(detachments.detachedTodoSourceFor(p, todo.id)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("deleting a session removes its detachments; stopping it does not", () => {
  const rows = () => db.prepare("SELECT parent_session_id AS p, child_session_id AS c FROM session_detachments ORDER BY c").all();

  it("deleteSession drops the rows where the session is the child or the parent, and no others", () => {
    const p = session().id;
    const [c1, c2, c3] = [session(p).id, session(p).id, session(p).id];
    const outsider = session().id;
    detachments.detach(p, c1, "operator");
    detachments.detach(p, c2, "operator");
    detachments.detach(c3, outsider, "operator");
    detachments.reattach(p, c2, "operator"); // an audit row goes too

    expect(registry.deleteSession(c1)).toBe(true);
    expect(rows()).toEqual(expect.not.arrayContaining([{ p, c: c1 }]));
    expect(rows()).toHaveLength(2);

    expect(registry.deleteSession(p)).toBe(true);
    expect(rows()).toEqual([{ p: c3, c: outsider }]);
  });

  it("deleteSessions drops them for a whole batch, on either side", () => {
    const p = session().id;
    const c = session(p).id;
    const [a, b] = [session().id, session().id];
    detachments.detach(p, c, "operator");
    detachments.detach(a, b, "operator");
    expect(registry.deleteSessions([c, a])).toBe(2);
    expect(rows()).toEqual([]);
  });

  it("deleteSessions keeps working past half of SQLite's variable limit", () => {
    // The detachment cleanup must not bind the id list twice in one statement.
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, "operator");
    const ids: string[] = [c];
    const insert = db.prepare("INSERT INTO sessions (id, engine, source, source_ref, status, created_at, last_activity) VALUES (?, 'claude', 'web', ?, 'idle', ?, ?)");
    const now = new Date().toISOString();
    db.transaction(() => {
      for (let i = 0; i < 16400; i++) {
        const id = `bulk-${i}-${seq}`;
        insert.run(id, `bulk-${i}`, now, now);
        ids.push(id);
      }
    })();
    expect(registry.deleteSessions(ids)).toBe(ids.length);
    expect(rows()).toEqual([]);
  });

  it("a stop leaves them in place, for the child and for the parent", async () => {
    const { markSessionStopped } = await import("../stopped-marker.js");
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, "operator");
    markSessionStopped(c);
    markSessionStopped(p);
    expect(detachments.detachedSourceFor(p, c)).toBeDefined();
    expect(rows()).toEqual([{ p, c }]);
  });
});

describe("withdrawDetachedOnlyQueueItems", () => {
  /** An accepted delivery from `source` to `target`, as the message route leaves it, and the queue row it made. */
  function accept(target: string, source: string, kind = "parent-completion", attempt = `a-${++seq}`) {
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: target,
      sourceKind: "session",
      sourceId: source,
      sourceAttempt: attempt,
      sourceOutcome: "completed",
      sourceVersion: 1,
      deliveryKind: kind,
      payload: { message: `${source} reports`, displayMessage: `${source} reports` },
    });
    const accepted = registry.acceptSessionDelivery(delivery.id, target, `key-${target}`);
    return { id: delivery.id, queueItemId: accepted.delivery.queueItemId! };
  }

  const queueStatus = (id: string) => db.prepare("SELECT status FROM queue_items WHERE id = ?").pluck().get(id);
  const delivery = (id: string) => db.prepare("SELECT status, last_error AS error FROM callback_deliveries WHERE id = ?").get(id);

  it("cancels a queue row whose only delivery is from a detached child, and dead-letters it `detached`", () => {
    const [p, c] = chain(1) as [string, string];
    const { id, queueItemId } = accept(p, c);
    detachments.detach(p, c, "operator");
    const out = detachments.withdrawDetachedOnlyQueueItems(p);
    expect(out).toEqual({ queueItemIds: [queueItemId], deliveryIds: [id] });
    expect(queueStatus(queueItemId)).toBe("cancelled");
    expect(delivery(id)).toEqual({ status: "dead_letter", error: "detached" });
    expect(detachments.activeDetachments(p)[0]!.suppressed).toBe(1);
  });

  it("withdraws a batched row when every delivery folded into it is detached, counting each", () => {
    const [p, c, g] = chain(2) as [string, string, string];
    const first = accept(p, c);
    const second = accept(p, g);
    expect(second.queueItemId).toBe(first.queueItemId); // completion batching folded them into one row
    detachments.detach(p, c, "operator");
    const out = detachments.withdrawDetachedOnlyQueueItems(p);
    expect(out.queueItemIds).toEqual([first.queueItemId]);
    expect(out.deliveryIds.sort()).toEqual([first.id, second.id].sort());
    expect(delivery(first.id)).toMatchObject({ error: "detached" });
    expect(delivery(second.id)).toMatchObject({ error: "detached" });
    expect(detachments.activeDetachments(p)[0]!.suppressed).toBe(2);
  });

  it("leaves a batched row alone when one delivery on it is from a child the parent still listens to", () => {
    const p = session().id;
    const [c, live] = [session(p).id, session(p).id];
    const first = accept(p, c);
    const second = accept(p, live);
    expect(second.queueItemId).toBe(first.queueItemId);
    detachments.detach(p, c, "operator");
    expect(detachments.withdrawDetachedOnlyQueueItems(p)).toEqual({ queueItemIds: [], deliveryIds: [] });
    expect(queueStatus(first.queueItemId)).toBe("pending");
    expect(delivery(first.id)).toMatchObject({ status: "accepted" });
    expect(delivery(second.id)).toMatchObject({ status: "accepted" });
    expect(detachments.activeDetachments(p)[0]!.suppressed).toBe(0);
  });

  it("leaves a row alone when a delivery on it is of a kind no detachment silences", () => {
    const [p, c] = chain(1) as [string, string];
    const visibility = accept(p, c, "manager-visibility");
    detachments.detach(p, c, "operator");
    expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([]);
    expect(queueStatus(visibility.queueItemId)).toBe("pending");
  });

  it("withdraws every silenced kind: reports, rate-limit notices, recovery, and a stall notice about the parent's own message", () => {
    const [p, c] = chain(1) as [string, string];
    const kinds = ["parent-external-turn", "rate-limited", "rate-limit-resumed", "delegation-completion-recovery", "lateral-send-stalled"];
    const queued = kinds.map((kind) => accept(p, c, kind));
    // A kind that does not fold gets its own row each; either way each is cancelled.
    detachments.detach(p, c, "operator");
    const out = detachments.withdrawDetachedOnlyQueueItems(p);
    expect(out.deliveryIds.sort()).toEqual(queued.map((entry) => entry.id).sort());
    for (const entry of queued) expect(delivery(entry.id)).toMatchObject({ error: "detached" });
  });

  it("leaves rows with no delivery (a person's message), rows from other sources and rows running or done", () => {
    const [p, c] = chain(1) as [string, string];
    const other = session().id;
    const operatorItem = registry.enqueueQueueItem(p, `key-${p}`, "operator message");
    const fromOther = accept(p, other);
    const detached = accept(p, c, "rate-limited");
    registry.markQueueItemRunning(detached.queueItemId);
    detachments.detach(p, c, "operator");
    expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([]);
    expect(queueStatus(operatorItem)).toBe("pending");
    expect(queueStatus(fromOther.queueItemId)).toBe("pending");
    expect(queueStatus(detached.queueItemId)).toBe("running");
  });

  it("leaves a row that has a person's message folded into it", async () => {
    const { serializeDispatchPayload } = await import("../queue-dispatch.js");
    const [p, c] = chain(1) as [string, string];
    const queued = accept(p, c);
    db.prepare("UPDATE queue_items SET dispatch_payload = ? WHERE id = ?")
      .run(serializeDispatchPayload({ attachments: [], speechDerived: false, foldedMessageIds: ["m-1"] }), queued.queueItemId);
    detachments.detach(p, c, "operator");
    expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([]);
    expect(queueStatus(queued.queueItemId)).toBe("pending");
  });

  it("only touches the named rows when given some", () => {
    const [p, c] = chain(1) as [string, string];
    const one = accept(p, c, "rate-limited");
    const two = accept(p, c, "lateral-send-stalled");
    detachments.detach(p, c, "operator");
    const out = detachments.withdrawDetachedOnlyQueueItems(p, { queueItemIds: [two.queueItemId] });
    expect(out.queueItemIds).toEqual([two.queueItemId]);
    expect(queueStatus(one.queueItemId)).toBe("pending");
  });

  it("does nothing, and reads no delivery, for a parent with no detachment", () => {
    const [p, c] = chain(1) as [string, string];
    const queued = accept(p, c);
    expect(detachments.withdrawDetachedOnlyQueueItems(p)).toEqual({ queueItemIds: [], deliveryIds: [] });
    expect(queueStatus(queued.queueItemId)).toBe("pending");
  });

  describe("Todo wakes", () => {
    function todoDelivery(target: string, kind: string, sourceId: string, attempt: string) {
      const { delivery: claimed } = registry.claimSessionDelivery({
        targetSessionId: target,
        sourceKind: "work-item",
        sourceId,
        sourceAttempt: attempt,
        sourceOutcome: "settled",
        sourceVersion: 1,
        deliveryKind: kind,
        payload: { message: kind, displayMessage: kind },
      });
      const accepted = registry.acceptSessionDelivery(claimed.id, target, `key-${target}`);
      return { id: claimed.id, queueItemId: accepted.delivery.queueItemId! };
    }

    function settleRow(parentId: string, childId: string, deliveryId: string) {
      db.prepare(
        `INSERT INTO work_item_child_settles (parent_id, child_id, event_id, from_status, to_status, actor, created_at, flushed_at, outcome, delivery_id)
         VALUES (?, ?, ?, 'executing', 'done', 'system', ?, ?, 'woken', ?)`,
      ).run(parentId, childId, `evt-${++seq}`, new Date().toISOString(), new Date().toISOString(), deliveryId);
    }

    it("withdraws a child-settled wake when every child it reports on is a detached source, and keeps it when one is live", () => {
      const p = session().id;
      const [c, live] = [session(p).id, session(p).id];
      const parentTodo = workItems.createWorkItem({ title: "parent", source: "human" });
      const detachedTodo = workItems.createWorkItem({ title: "c", source: "human", parentId: parentTodo.id });
      workItems.linkSession(detachedTodo.id, c, null, "execute");
      const liveTodo = workItems.createWorkItem({ title: "live", source: "human", parentId: parentTodo.id });
      workItems.linkSession(liveTodo.id, live, null, "execute");
      detachments.detach(p, c, "operator");

      const onlyDetached = todoDelivery(p, "todo-child-settled", parentTodo.id, "child-settles:1-1");
      settleRow(parentTodo.id, detachedTodo.id, onlyDetached.id);
      const mixed = todoDelivery(p, "todo-child-settled", parentTodo.id, "child-settles:2-3");
      settleRow(parentTodo.id, detachedTodo.id, mixed.id);
      settleRow(parentTodo.id, liveTodo.id, mixed.id);
      expect(mixed.queueItemId).toBe(onlyDetached.queueItemId); // folded together

      // The folded row carries one wake that reports on a live child too: it stays.
      expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([]);
      // Take the live child's settle off the second wake, and now every report is detached.
      db.prepare("DELETE FROM work_item_child_settles WHERE child_id = ?").run(liveTodo.id);
      expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([onlyDetached.queueItemId]);
    });

    /** A parent Todo `employee` owns in `status`, one detached child of `p` executing a step of it, and the wake about that step queued for `p`. */
    function queuedSettleWake(status: "executing" | "in_review") {
      const employee = `owner-${++seq}`;
      const p = session(undefined, { employee }).id;
      const c = session(p).id;
      const parentTodo = workItems.createWorkItem({ title: "plan", source: "human", status, assignee: employee });
      workItems.linkSession(parentTodo.id, p, null, "execute");
      const stepTodo = workItems.createWorkItem({ title: "step", source: "human", parentId: parentTodo.id });
      workItems.linkSession(stepTodo.id, c, null, "execute");
      detachments.detach(p, c, "operator");
      const queued = todoDelivery(p, "todo-child-settled", parentTodo.id, `child-settles:${seq}-${seq}`);
      settleRow(parentTodo.id, stepTodo.id, queued.id);
      return { p, queued };
    }

    it("keeps a child-settled wake about a Todo its target owns and is working", () => {
      const { p, queued } = queuedSettleWake("executing");
      expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([]);
      expect(queueStatus(queued.queueItemId)).toBe("pending");
    });

    it("withdraws a child-settled wake about a Todo that has left executing", () => {
      const { p, queued } = queuedSettleWake("in_review");
      expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([queued.queueItemId]);
      expect(queueStatus(queued.queueItemId)).toBe("cancelled");
    });

    it("withdraws a quiet escalation about a detached Todo, and not one about the parent's own Todo", () => {
      const [p, c] = chain(1) as [string, string];
      const detachedTodo = workItems.createWorkItem({ title: "c", source: "human" });
      workItems.linkSession(detachedTodo.id, c, null, "execute");
      const ownTodo = workItems.createWorkItem({ title: "mine", source: "human" });
      workItems.linkSession(ownTodo.id, p, null, "execute");
      detachments.detach(p, c, "operator");
      const own = todoDelivery(p, "todo-quiet-escalation", ownTodo.id, "quiet-escalation:1");
      const detached = todoDelivery(p, "todo-quiet-escalation", detachedTodo.id, "quiet-escalation:2");
      expect(own.queueItemId).not.toBe(detached.queueItemId); // escalations do not fold
      const out = detachments.withdrawDetachedOnlyQueueItems(p);
      expect(out.queueItemIds).toEqual([detached.queueItemId]);
      expect(queueStatus(own.queueItemId)).toBe("pending");
    });

    it("withdraws a mention or reply whose comment was written by a detached session", () => {
      const [p, c] = chain(1) as [string, string];
      const other = session().id;
      const todo = workItems.createWorkItem({ title: "thread", source: "human" });
      const byChild = commentAdd.addComment({ workItemId: todo.id, body: "hey @p", author: "worker", authorKind: "employee", sessionId: c });
      const byOther = commentAdd.addComment({ workItemId: todo.id, body: "hey @p", author: "someone", authorKind: "employee", sessionId: other });
      detachments.detach(p, c, "operator");
      const mention = todoDelivery(p, "todo-mention", todo.id, `mention:${byChild.id}`);
      const reply = todoDelivery(p, "todo-reply", todo.id, `reply:${byOther.id}`);
      expect(reply.queueItemId).not.toBe(mention.queueItemId); // comment wakes do not fold
      const out = detachments.withdrawDetachedOnlyQueueItems(p);
      expect(out.queueItemIds).toEqual([mention.queueItemId]);
      expect(queueStatus(reply.queueItemId)).toBe("pending");
    });

    it("withdraws a mention written by a session that works a Todo below a detached child's Todo, though no session chain connects them", () => {
      const [p, c] = chain(1) as [string, string];
      const dispatched = session().id;
      const step = workItems.createWorkItem({ title: "step", source: "human" });
      workItems.linkSession(step.id, c, null, "execute");
      const below = workItems.createWorkItem({ title: "below", source: "human", parentId: step.id });
      workItems.linkSession(below.id, dispatched, null, "execute");
      const byDispatched = commentAdd.addComment({ workItemId: below.id, body: "hey @p", author: "worker", authorKind: "employee", sessionId: dispatched });
      detachments.detach(p, c, "operator");
      const mention = todoDelivery(p, "todo-mention", below.id, `mention:${byDispatched.id}`);

      expect(detachments.withdrawDetachedOnlyQueueItems(p).queueItemIds).toEqual([mention.queueItemId]);
    });
  });
});

describe("sessionDetachmentView", () => {
  it("reports [] and null for a session with no detachment on either side", () => {
    const view = detachments.sessionDetachmentView(session());
    expect(view).toEqual({ detachments: [], parentDetached: null });
  });

  it("lists a parent's detachments, and tells the child its parent stopped listening", () => {
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, `session:${p}`, "2026-03-03T00:00:00.000Z");
    detachments.noteSuppressed(p, c);
    expect(detachments.sessionDetachmentView(registry.getSession(p)!).detachments)
      .toEqual([{ childSessionId: c, createdAt: "2026-03-03T00:00:00.000Z", createdBy: `session:${p}`, suppressed: 1 }]);
    expect(detachments.sessionDetachmentView(registry.getSession(c)!).parentDetached)
      .toEqual({ parentSessionId: p, createdAt: "2026-03-03T00:00:00.000Z" });
    // The same answer from the one-query index a session list uses.
    const index = detachments.activeDetachmentIndex();
    expect(detachments.sessionDetachmentView(registry.getSession(c)!, index).parentDetached?.parentSessionId).toBe(p);
    expect(detachments.sessionDetachmentView(registry.getSession(p)!, index).detachments).toHaveLength(1);
  });

  it("is not set for a child whose detachment is by a session it does not report to", () => {
    const [p, c, g] = chain(2) as [string, string, string];
    detachments.detach(p, g, "operator"); // p is not g's reporting parent; c is
    expect(detachments.sessionDetachmentView(registry.getSession(g)!).parentDetached).toBeNull();
    expect(c).toBeTruthy();
  });

  it("is empty again after a reattach", () => {
    const [p, c] = chain(1) as [string, string];
    detachments.detach(p, c, "operator");
    detachments.reattach(p, c, "operator");
    expect(detachments.sessionDetachmentView(registry.getSession(c)!).parentDetached).toBeNull();
    expect(detachments.sessionDetachmentView(registry.getSession(p)!).detachments).toEqual([]);
  });
});
