import { initDb } from "../shared/db.js";
import { deadLetterSessionDelivery, getSession, listChildSessions, listSessionsByWorkItem } from "./registry.js";
import { parseDispatchPayload } from "./queue-dispatch.js";
import { LATERAL_STALL_DELIVERY_KIND } from "./lateral-notice-staleness.js";
import { isExecutionAttempt } from "../work-items/link-role.js";
import { employeeSessionsTable } from "../work-items/employee-sessions.js";
import { reportingParentSessionId, reportsToNow, sessionsWithBriefFrom } from "../work-items/employee-session-delegation.js";
import { getWorkItem } from "../work-items/store.js";
import { ownsOpenTodo } from "../work-items/todo-owner-session.js";
import { getComment } from "../work-items/comments.js";

/**
 * A session's choice to stop hearing about one of its children (`session_detachments`).
 *
 * `P` detaches from `C`: nothing `C`, or anything that reports up through `C`,
 * does automatically wakes `P` any more. The children keep running. This
 * module is the store and the one predicate every wake path asks; the gates
 * that ask it live where each wake is decided. A deliberate `send_to_session`
 * is never gated.
 */

/** Who made the change: the parent itself, the operator, the spawn that created the child detached, or the Todo detachment that cut a delegate off its delegator. */
export type DetachmentActor = `session:${string}` | "operator" | "creation" | `todo-detachment:${string}`;

export interface Detachment {
  parentSessionId: string;
  childSessionId: string;
  createdAt: string;
  createdBy: string;
  suppressed: number;
}

interface DetachmentRow {
  parent_session_id: string;
  child_session_id: string;
  created_at: string;
  created_by: string;
  reattached_at: string | null;
  reattached_by: string | null;
  suppressed: number;
}

function toDetachment(row: DetachmentRow): Detachment {
  return {
    parentSessionId: row.parent_session_id,
    childSessionId: row.child_session_id,
    createdAt: row.created_at,
    createdBy: row.created_by,
    suppressed: row.suppressed,
  };
}

/** How far up the reporting chain a source is followed before the walk gives up. Real chains are shorter than 6. */
export const DETACHMENT_WALK_MAX_HOPS = 32;

/**
 * The outbox kinds a detachment silences: every automatic update a session
 * sends up to whoever it reports to, and the notices about the parent's own
 * message to it. Not `manager-visibility` (about a delegation, sent to a
 * manager), nor the session's own resume, restart, background-task and
 * heartbeat deliveries.
 */
export const DETACHABLE_SESSION_DELIVERY_KINDS: ReadonlySet<string> = new Set([
  "parent-completion",
  "parent-external-turn",
  "delegation-completion-recovery",
  "delegation-completion-nudge",
  "rate-limited",
  "rate-limit-resumed",
  LATERAL_STALL_DELIVERY_KIND,
]);

/** The dead-letter reason of a delivery a detachment silenced; `callback_deliveries.last_error` carries it. */
export const DETACHED_DELIVERY_REASON = "detached";

/** Whether the parent has any active detachment: one indexed read, the whole cost of the common case. */
export function hasActiveDetachments(parentId: string): boolean {
  return initDb().prepare(
    "SELECT 1 FROM session_detachments WHERE parent_session_id = ? AND reattached_at IS NULL LIMIT 1",
  ).get(parentId) !== undefined;
}

/** The parent's active detachments, newest first. */
export function activeDetachments(parentId: string): Detachment[] {
  return (initDb().prepare(
    "SELECT * FROM session_detachments WHERE parent_session_id = ? AND reattached_at IS NULL ORDER BY created_at DESC, child_session_id",
  ).all(parentId) as DetachmentRow[]).map(toDetachment);
}

/** The active detachment of this pair, if there is one. */
export function activeDetachment(parentId: string, childId: string): Detachment | undefined {
  const row = initDb().prepare(
    "SELECT * FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ? AND reattached_at IS NULL",
  ).get(parentId, childId) as DetachmentRow | undefined;
  return row ? toDetachment(row) : undefined;
}

/** The active detachments in which this session is the child: who has stopped listening to it. */
export function activeDetachmentsOfChild(childId: string): Detachment[] {
  return (initDb().prepare(
    "SELECT * FROM session_detachments WHERE child_session_id = ? AND reattached_at IS NULL ORDER BY created_at DESC",
  ).all(childId) as DetachmentRow[]).map(toDetachment);
}

/**
 * Detach `parentId` from `childId`. Idempotent: an active detachment is left as
 * it is (`alreadyDetached`); one that was re-attached is reactivated with the
 * new time and actor, keeping its suppressed count. Run it inside the caller's
 * transaction when it must land with another write.
 */
export function detach(parentId: string, childId: string, by: DetachmentActor, now = new Date().toISOString()): { detachment: Detachment; alreadyDetached: boolean } {
  const db = initDb();
  return db.transaction(() => {
    const existing = activeDetachment(parentId, childId);
    if (existing) return { detachment: existing, alreadyDetached: true };
    db.prepare(`
      INSERT INTO session_detachments (parent_session_id, child_session_id, created_at, created_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(parent_session_id, child_session_id) DO UPDATE SET
        created_at = excluded.created_at, created_by = excluded.created_by, reattached_at = NULL, reattached_by = NULL
    `).run(parentId, childId, now, by);
    return { detachment: activeDetachment(parentId, childId)!, alreadyDetached: false };
  })();
}

/**
 * Re-attach: the detachment stays as the audit record with `reattached_at` set.
 * Queues nothing. `reattached` is false when there was nothing to remove;
 * `suppressed` is what the detachment kept from the wakes it dropped.
 */
export function reattach(parentId: string, childId: string, by: DetachmentActor, now = new Date().toISOString()): { reattached: boolean; suppressed: number } {
  const db = initDb();
  return db.transaction(() => {
    const row = db.prepare(
      "SELECT suppressed FROM session_detachments WHERE parent_session_id = ? AND child_session_id = ?",
    ).get(parentId, childId) as { suppressed: number } | undefined;
    const changed = db.prepare(
      "UPDATE session_detachments SET reattached_at = ?, reattached_by = ? WHERE parent_session_id = ? AND child_session_id = ? AND reattached_at IS NULL",
    ).run(now, by, parentId, childId).changes;
    return { reattached: changed > 0, suppressed: row?.suppressed ?? 0 };
  })();
}

/** Count one wake dropped because of the active detachment of this pair. */
export function noteSuppressed(parentId: string, childId: string): void {
  initDb().prepare(
    "UPDATE session_detachments SET suppressed = suppressed + 1 WHERE parent_session_id = ? AND child_session_id = ? AND reattached_at IS NULL",
  ).run(parentId, childId);
}

/**
 * The sessions that report to `parentId` now or will once a brief that has landed in
 * them starts: ones it spawned, ones a delegation of its own landed in or is waiting
 * to start in. Judged by the one reporting walk (`reportsToNow`), so a child whose
 * recorded delegator is not its session parent is counted once, with the session it
 * really reports to.
 */
export function reportingChildrenOf(parentId: string): string[] {
  const delegated = employeeSessionsTable()
    .prepare("SELECT session_id FROM work_item_employee_sessions WHERE delegator_session_id = ? AND delegated_at IS NOT NULL")
    .pluck().all(parentId) as string[];
  const candidates = new Set([...listChildSessions(parentId).map((session) => session.id), ...delegated, ...sessionsWithBriefFrom(parentId)]);
  return [...candidates].filter((id) => !!getSession(id) && reportsToNow(id).includes(parentId));
}

/** The walk behind both predicates: follow `sourceSessionId` up the one reporting walk and return the entry of `byChild` it meets first. */
function walkUpToAny<T>(targetId: string, sourceSessionId: string, byChild: ReadonlyMap<string, T>): T | undefined {
  const visited = new Set<string>();
  let depth: string[] = [sourceSessionId];
  for (let hops = 0; depth.length > 0 && hops <= DETACHMENT_WALK_MAX_HOPS; hops++) {
    const next: string[] = [];
    for (const current of depth) {
      if (current === targetId || visited.has(current)) continue;
      visited.add(current);
      const match = byChild.get(current);
      if (match) return match;
      if (getSession(current)) next.push(...reportsToNow(current));
    }
    depth = next;
  }
  return undefined;
}

/** The Todo, and every Todo above it, searched for a session executing it that the walk finds below one of `byChild`. */
function todoWalkUpToAny<T>(targetId: string, workItemId: string, byChild: ReadonlyMap<string, T>): T | undefined {
  const seen = new Set<string>();
  let todo = getWorkItem(workItemId);
  for (let depth = 0; todo && depth <= DETACHMENT_WALK_MAX_HOPS && !seen.has(todo.id); depth++) {
    seen.add(todo.id);
    for (const session of listSessionsByWorkItem(todo.id)) {
      if (!isExecutionAttempt(session)) continue;
      const match = walkUpToAny(targetId, session.id, byChild);
      if (match) return match;
    }
    todo = todo.parentId ? getWorkItem(todo.parentId) : undefined;
  }
  return undefined;
}

const activeByChild = (targetId: string): Map<string, Detachment> =>
  new Map(activeDetachments(targetId).map((detachment) => [detachment.childSessionId, detachment]));

/**
 * Whether `sourceSessionId` lies below a child `targetId` has detached from,
 * and the detachment if so. The source is checked, then whoever it reports to,
 * up the same chain every relay follows, until `targetId` is reached. A walk
 * that runs out of parents, repeats a session or passes the hop cap finds none.
 * A target with no active detachment costs one indexed read and no walk.
 */
export function detachedSourceFor(targetId: string, sourceSessionId: string): Detachment | undefined {
  if (!hasActiveDetachments(targetId)) return undefined;
  return walkUpToAny(targetId, sourceSessionId, activeByChild(targetId));
}

/**
 * Gate G1, the message route's callback branch: a claimed delivery that comes
 * from a detached source is given up on. It is dead-lettered `detached` and
 * counted, so no retry or boot replay can deliver it later. Session-sourced
 * deliveries of the kinds in `DETACHABLE_SESSION_DELIVERY_KINDS` are judged, and
 * so are the Todo-sourced ones in `TODO_DELIVERY_DETACHMENT` (a replayed quiet-child
 * escalation, a Todo-tree wake): they are judged the way the queue judges them
 * (`detachmentOfQueuedDelivery`). Everything else, and a deliberate
 * `send_to_session` (which never has a delivery row), passes. Returns the
 * detachment that silenced it.
 */
export function suppressDetachedDelivery(
  delivery: { id: string; targetSessionId: string; sourceKind: string; sourceId: string; sourceAttempt?: string; deliveryKind: string },
): Detachment | undefined {
  const detachment = detachmentOfQueuedDelivery(delivery.targetSessionId, {
    id: delivery.id, source_kind: delivery.sourceKind, source_id: delivery.sourceId, source_attempt: delivery.sourceAttempt ?? "", delivery_kind: delivery.deliveryKind,
  });
  if (!detachment) return undefined;
  initDb().transaction(() => {
    if (deadLetterSessionDelivery(delivery.id, DETACHED_DELIVERY_REASON)) noteSuppressed(detachment.parentSessionId, detachment.childSessionId);
  })();
  return detachment;
}

/**
 * The same question for a Todo: it lies below a detached child when a session
 * executing it, or any Todo above it, does. The first such detachment is returned.
 */
export function detachedTodoSourceFor(targetId: string, workItemId: string): Detachment | undefined {
  if (!hasActiveDetachments(targetId)) return undefined;
  return todoWalkUpToAny(targetId, workItemId, activeByChild(targetId));
}

/**
 * Whether the Todo would lie below one of `childIds` if `targetId` detached
 * from them, before any detachment is written: the question a refusal has to
 * answer ahead of the write.
 */
export function todoBelowChildren(targetId: string, workItemId: string, childIds: ReadonlySet<string>): boolean {
  return todoWalkUpToAny(targetId, workItemId, new Map([...childIds].map((id) => [id, id]))) !== undefined;
}

interface QueuedDeliveryRow {
  id: string;
  source_kind: string;
  source_id: string;
  source_attempt: string;
  delivery_kind: string;
}

type DeliveryDetachment = (parentId: string, row: QueuedDeliveryRow) => Detachment | undefined;

/**
 * Whether a comment's author lies below a child `targetId` has detached from: the author's reporting chain reaches
 * one, or the author works the Todo it commented on (a session the Dispatcher started on it reports to nobody) and
 * that Todo lies below one, the way the Todo-tree wake and the quiet-child escalation judge it.
 */
export function detachedCommentSourceFor(targetId: string, comment: { sessionId?: string | null; workItemId: string }): Detachment | undefined {
  if (!comment.sessionId) return undefined;
  const bySession = detachedSourceFor(targetId, comment.sessionId);
  if (bySession) return bySession;
  const worksTheTodo = listSessionsByWorkItem(comment.workItemId).some((author) => author.id === comment.sessionId && isExecutionAttempt(author));
  return worksTheTodo ? detachedTodoSourceFor(targetId, comment.workItemId) : undefined;
}

/** A comment wake's outbox row names the comment in `source_attempt`, not its author. */
const commentWake: DeliveryDetachment = (parentId, row) => {
  const commentId = /^(?:mention|reply):(.+)$/.exec(row.source_attempt)?.[1];
  const comment = commentId ? getComment(commentId) : undefined;
  return comment ? detachedCommentSourceFor(parentId, comment) : undefined;
};

/**
 * One wake can carry several children's settles; every one must be below a detached child. A wake about a Todo
 * its target owns and is working (executing, or blocked on someone) is never silenced: the detach refusal is
 * checked once, and the Todo can change after it.
 */
const childSettledWake: DeliveryDetachment = (parentId, row) => {
  if (ownsOpenTodo(getWorkItem(row.source_id), parentId)) return undefined;
  const settled = initDb().prepare("SELECT child_id FROM work_item_child_settles WHERE delivery_id = ?").pluck().all(row.id) as string[];
  const matches = settled.map((childId) => detachedTodoSourceFor(parentId, childId));
  return settled.length > 0 && matches.every(Boolean) ? matches[0] : undefined;
};

/** The Todo-sourced deliveries a detachment silences, by kind. */
const TODO_DELIVERY_DETACHMENT: Readonly<Record<string, DeliveryDetachment>> = {
  "todo-quiet-escalation": (parentId, row) => detachedTodoSourceFor(parentId, row.source_id),
  "todo-mention": commentWake,
  "todo-reply": commentWake,
  "todo-agent-reply": commentWake,
  "todo-child-settled": childSettledWake,
};

/** The detachment a queued delivery to `parentId` comes from, or undefined when it comes from anyone else or from something no detachment silences. */
function detachmentOfQueuedDelivery(parentId: string, row: QueuedDeliveryRow): Detachment | undefined {
  if (!hasActiveDetachments(parentId)) return undefined;
  if (row.source_kind === "session") {
    return DETACHABLE_SESSION_DELIVERY_KINDS.has(row.delivery_kind) ? detachedSourceFor(parentId, row.source_id) : undefined;
  }
  return row.source_kind === "work-item" ? TODO_DELIVERY_DETACHMENT[row.delivery_kind]?.(parentId, row) : undefined;
}

export interface WithdrawnQueueItems {
  /** The queue rows cancelled. */
  queueItemIds: string[];
  /** The delivery rows dead-lettered `detached`. */
  deliveryIds: string[];
}

/**
 * Withdraw the wakes queued for `parentId` that have not started and that carry
 * only updates from detached sources. Completion batching folds several
 * deliveries into one queue row, so every delivery on a row is judged, and a
 * row that carries anything else (a live child's update, an operator message
 * folded in, a delivery nothing silences) stays. A withdrawn row is cancelled
 * and each of its deliveries is dead-lettered `detached` and counted against
 * its detachment; their transcript banners stay, as a stop leaves them.
 *
 * `options.queueItemIds` narrows it to those rows (a queued wake judged at the
 * moment it would run). `options.running` lets those rows be judged after the
 * queue has taken them: their deliveries are dead-lettered and the row is left
 * for the queue, which closes it when the turn that was never started returns.
 * Runs inside the caller's transaction when there is one.
 */
export function withdrawDetachedOnlyQueueItems(
  parentId: string,
  options: { queueItemIds?: readonly string[]; running?: boolean } = {},
): WithdrawnQueueItems {
  const withdrawn: WithdrawnQueueItems = { queueItemIds: [], deliveryIds: [] };
  if (!hasActiveDetachments(parentId)) return withdrawn;
  const db = initDb();
  return db.transaction(() => {
    const pending = db.prepare(`SELECT id, dispatch_payload, status FROM queue_items WHERE session_id = ? AND status IN ('pending'${options.running ? ", 'running'" : ""}) ORDER BY position, created_at`)
      .all(parentId) as Array<{ id: string; dispatch_payload: string | null; status: string }>;
    const only = options.queueItemIds ? new Set(options.queueItemIds) : undefined;
    for (const item of pending) {
      if (only && !only.has(item.id)) continue;
      const rows = detachedOnlyDeliveries(parentId, item);
      if (rows && cancelDetachedItem(parentId, item.id, rows, item.status === "running")) {
        withdrawn.queueItemIds.push(item.id);
        withdrawn.deliveryIds.push(...rows.map(({ row }) => row.id));
      }
    }
    return withdrawn;
  })();
}

/** The row's deliveries with the detachment each comes from, when every one of them is detached and nothing else rides on the row. */
function detachedOnlyDeliveries(parentId: string, item: { id: string; dispatch_payload: string | null }): Array<{ row: QueuedDeliveryRow; detachment: Detachment }> | undefined {
  if ((parseDispatchPayload(item.dispatch_payload)?.foldedMessageIds?.length ?? 0) > 0) return undefined;
  const rows = initDb().prepare("SELECT id, source_kind, source_id, source_attempt, delivery_kind FROM callback_deliveries WHERE queue_item_id = ?")
    .all(item.id) as QueuedDeliveryRow[];
  const matched = rows.map((row) => ({ row, detachment: detachmentOfQueuedDelivery(parentId, row) }));
  const detachedOnly = matched.filter((entry): entry is { row: QueuedDeliveryRow; detachment: Detachment } => !!entry.detachment);
  return rows.length > 0 && detachedOnly.length === rows.length ? detachedOnly : undefined;
}

/** Cancel the row if it has not started (one the queue already took is left to it), dead-letter its deliveries and count each against its detachment. */
function cancelDetachedItem(parentId: string, itemId: string, deliveries: ReadonlyArray<{ row: QueuedDeliveryRow; detachment: Detachment }>, running: boolean): boolean {
  const db = initDb();
  if (!running && db.prepare("UPDATE queue_items SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(itemId).changes !== 1) return false;
  const now = Date.now();
  const deadLetter = db.prepare(`
    UPDATE callback_deliveries
    SET status = 'dead_letter', next_attempt_at = NULL, last_error = 'detached', dead_lettered_at = ?,
        attempt_count = MAX(attempt_count, 1), last_attempt_at = COALESCE(last_attempt_at, ?)
    WHERE id = ? AND status = 'accepted'
  `);
  for (const { row, detachment } of deliveries) {
    deadLetter.run(now, now, row.id);
    noteSuppressed(parentId, detachment.childSessionId);
  }
  return true;
}

/** Every active detachment, grouped both ways, so a list of sessions is read with one query. */
export interface DetachmentIndex {
  byParent: ReadonlyMap<string, readonly Detachment[]>;
  byChild: ReadonlyMap<string, readonly Detachment[]>;
}

export function activeDetachmentIndex(): DetachmentIndex {
  const rows = (initDb().prepare(
    "SELECT * FROM session_detachments WHERE reattached_at IS NULL ORDER BY created_at DESC, child_session_id",
  ).all() as DetachmentRow[]).map(toDetachment);
  const byParent = new Map<string, Detachment[]>();
  const byChild = new Map<string, Detachment[]>();
  for (const row of rows) {
    byParent.set(row.parentSessionId, [...(byParent.get(row.parentSessionId) ?? []), row]);
    byChild.set(row.childSessionId, [...(byChild.get(row.childSessionId) ?? []), row]);
  }
  return { byParent, byChild };
}

export interface SessionDetachmentView {
  /** The children this session has detached from. */
  detachments: Array<Pick<Detachment, "childSessionId" | "createdAt" | "createdBy" | "suppressed">>;
  /** Set when the session it reports to has stopped listening to it. */
  parentDetached: { parentSessionId: string; createdAt: string } | null;
}

/** What a session read says about detachments: always both fields, `[]` and `null` when there are none. */
export function sessionDetachmentView(session: Parameters<typeof reportingParentSessionId>[0], index?: DetachmentIndex): SessionDetachmentView {
  const asParent = index ? [...(index.byParent.get(session.id) ?? [])] : activeDetachments(session.id);
  const asChild = index ? [...(index.byChild.get(session.id) ?? [])] : activeDetachmentsOfChild(session.id);
  const reportsTo = asChild.length > 0 ? reportingParentSessionId(session) : null;
  const above = reportsTo ? asChild.find((row) => row.parentSessionId === reportsTo) : undefined;
  return {
    detachments: asParent.map(({ childSessionId, createdAt, createdBy, suppressed }) => ({ childSessionId, createdAt, createdBy, suppressed })),
    parentDetached: above ? { parentSessionId: above.parentSessionId, createdAt: above.createdAt } : null,
  };
}
