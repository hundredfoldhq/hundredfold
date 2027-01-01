import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { keepLinkMark } from "../calendar/privacy/marks.js";
import { keepTodoPeople } from "../notes/human/chat-people.js";
import { initDb } from "../shared/db.js";
import type { Session, WorkItemLinkRole } from "../shared/types.js";
import { deadLetterSessionDelivery, getSession, listSessionsByWorkItem } from "../sessions/registry.js";
import { parseDispatchPayload } from "../sessions/queue-dispatch.js";
import { detach as detachSessionFromSession, type DetachmentActor } from "../sessions/detachments.js";
import { toWorkItemLinkRole } from "./link-role.js";
import { assertSessionMayLink } from "./department-guard.js";
import { appendWorkItemEvent, getWorkItem, SELF_STARTED_META_KEY } from "./store.js";
import { releaseWorkItemClaimHeldBySession } from "./claims.js";
import { closeWorkItemRun, listWorkItemRuns } from "./runs.js";
import { forgetBriefsOfSession, reportingParentSessionId } from "./employee-session-delegation.js";
import {
  canMessageSession, employeeSessionsTable, getEmployeeSessionRecord, holderOf, isConsult, isLiveEmployeeSession, swapEmployeeSession,
} from "./employee-sessions.js";
import { DETACHED_RUN_ERROR, SessionDetachedFromTodoError, TODO_ANCESTRY_CTE_SQL, TODO_DETACHED_DELIVERY_REASON, TODO_SESSION_TAG_DELIVERY_KIND, TODO_SUBTREE_CTE_SQL } from "./todo-detachments-schema.js";

/**
 * A session the operator detached from a Todo (`work_item_session_detachments`).
 *
 * Detaching MOVES the link: the session's own `work_item_id` and role are cleared,
 * so every reader that asks "is this session linked to the Todo" now says no, and
 * this row holds the link of record (the Todo, the role it had, who and when) for
 * spend, history, the self-review ban and re-attach. This module is the store and
 * the one set of predicates every gate asks; the gates live where each wake or
 * write is decided.
 */

export interface TodoDetachment {
  id: string;
  workItemId: string;
  sessionId: string;
  /** The link role at detach: restored on re-attach. */
  role: WorkItemLinkRole;
  employee: string | null;
  createdAt: string;
  createdBy: string;
  stopRequested: boolean;
  stopped: boolean;
  reattachedAt: string | null;
  reattachedBy: string | null;
}

interface DetachmentRow {
  id: string;
  work_item_id: string;
  session_id: string;
  role: string;
  employee: string | null;
  created_at: string;
  created_by: string;
  stop_requested: number;
  stopped: number;
  reattached_at: string | null;
  reattached_by: string | null;
}

function toDetachment(row: DetachmentRow): TodoDetachment {
  return {
    id: row.id,
    workItemId: row.work_item_id,
    sessionId: row.session_id,
    role: toWorkItemLinkRole(row.role),
    employee: row.employee,
    createdAt: row.created_at,
    createdBy: row.created_by,
    stopRequested: row.stop_requested === 1,
    stopped: row.stopped === 1,
    reattachedAt: row.reattached_at,
    reattachedBy: row.reattached_by,
  };
}

/** The actor stamped on a gateway-to-session detachment a Todo detach wrote for the session's delegates. */
export const todoDetachmentActor = (detachmentId: string): DetachmentActor => `todo-detachment:${detachmentId}`;

export { TODO_DETACHED_DELIVERY_REASON, TODO_SESSION_TAG_DELIVERY_KIND };

/* ── Reads ─────────────────────────────────────────────────────────────────── */

/** The open detachment of this session from this Todo, if there is one: one indexed read. */
export function openTodoDetachment(todoId: string, sessionId: string): TodoDetachment | undefined {
  const row = initDb().prepare(
    "SELECT * FROM work_item_session_detachments WHERE work_item_id = ? AND session_id = ? AND reattached_at IS NULL",
  ).get(todoId, sessionId) as DetachmentRow | undefined;
  return row ? toDetachment(row) : undefined;
}

/** Every open detachment of this session, newest first. */
export function openTodoDetachmentsOfSession(sessionId: string): TodoDetachment[] {
  return (initDb().prepare(
    "SELECT * FROM work_item_session_detachments WHERE session_id = ? AND reattached_at IS NULL ORDER BY created_at DESC, rowid DESC",
  ).all(sessionId) as DetachmentRow[]).map(toDetachment);
}

/** The newest open detachment of this session, whichever Todo it is from. */
export function openTodoDetachmentOfSession(sessionId: string): TodoDetachment | undefined {
  return openTodoDetachmentsOfSession(sessionId)[0];
}

/** Whether this session is detached from this Todo. */
export function isDetachedFromTodo(sessionId: string, todoId: string): boolean {
  return openTodoDetachment(todoId, sessionId) !== undefined;
}

/** The open detachment of this session from the Todo or any Todo above it. */
export function openTodoDetachmentByAncestor(sessionId: string, todoId: string): TodoDetachment | undefined {
  const row = initDb().prepare(
    `${TODO_ANCESTRY_CTE_SQL}
     SELECT d.* FROM work_item_session_detachments d
      WHERE d.session_id = ? AND d.reattached_at IS NULL AND d.work_item_id IN (SELECT id FROM todo_ancestry)
      ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1`,
  ).get(todoId, sessionId) as DetachmentRow | undefined;
  return row ? toDetachment(row) : undefined;
}

/** Whether this session is detached from the Todo or any Todo above it. */
export function isDetachedFromTodoOrAncestor(sessionId: string, todoId: string): boolean {
  return openTodoDetachmentByAncestor(sessionId, todoId) !== undefined;
}

/**
 * Gate T4, the message route's callback branch: a claimed `work-item` delivery whose target is
 * detached from the Todo it comes from (or any Todo above it) is given up on, dead-lettered
 * `todo-detached`, so no retry or boot replay can deliver it later. This covers rows claimed
 * before the detach, which the claim gate (T3) never saw. Returns whether it was given up on.
 * Anything else, and a deliberate `send_to_session` (which has no delivery row), passes.
 */
export function suppressTodoDetachedDelivery(delivery: { id: string; targetSessionId: string; sourceKind: string; sourceId: string; deliveryKind?: string }): boolean {
  if (delivery.sourceKind !== "work-item") return false;
  // A `~` session tag is a deliberate message to that session, detached or not.
  if (delivery.deliveryKind === TODO_SESSION_TAG_DELIVERY_KIND) return false;
  if (!isDetachedFromTodoOrAncestor(delivery.targetSessionId, delivery.sourceId)) return false;
  deadLetterSessionDelivery(delivery.id, TODO_DETACHED_DELIVERY_REASON);
  return true;
}

/** The sessions with an open detachment from this Todo. */
export function detachedSessionIds(todoId: string): string[] {
  return initDb().prepare(
    "SELECT session_id FROM work_item_session_detachments WHERE work_item_id = ? AND reattached_at IS NULL ORDER BY created_at, rowid",
  ).pluck().all(todoId) as string[];
}

/** The sessions with an open detachment from this Todo or any Todo above it. */
export function detachedSessionIdsByAncestor(todoId: string): string[] {
  return initDb().prepare(
    `${TODO_ANCESTRY_CTE_SQL}
     SELECT DISTINCT session_id FROM work_item_session_detachments
      WHERE reattached_at IS NULL AND work_item_id IN (SELECT id FROM todo_ancestry)`,
  ).pluck().all(todoId) as string[];
}

/** The open detachments from this Todo, oldest first. */
export function openTodoDetachments(todoId: string): TodoDetachment[] {
  return (initDb().prepare(
    "SELECT * FROM work_item_session_detachments WHERE work_item_id = ? AND reattached_at IS NULL ORDER BY created_at, rowid",
  ).all(todoId) as DetachmentRow[]).map(toDetachment);
}

/** Every detachment of this Todo, open or not, oldest first: the history. */
export function listTodoDetachments(todoId: string): TodoDetachment[] {
  return (initDb().prepare(
    "SELECT * FROM work_item_session_detachments WHERE work_item_id = ? ORDER BY created_at, rowid",
  ).all(todoId) as DetachmentRow[]).map(toDetachment);
}

/** Whether the session has any detachment row, open or closed: it is history a delete would erase. */
export function hasTodoDetachmentRow(sessionId: string): boolean {
  return initDb().prepare("SELECT 1 FROM work_item_session_detachments WHERE session_id = ? LIMIT 1").get(sessionId) !== undefined;
}

/** Every open detachment, grouped by session, so a list of sessions is read with one query. */
export function openTodoDetachmentIndex(): ReadonlyMap<string, TodoDetachment> {
  const rows = (initDb().prepare(
    "SELECT * FROM work_item_session_detachments WHERE reattached_at IS NULL ORDER BY created_at DESC, rowid DESC",
  ).all() as DetachmentRow[]).map(toDetachment);
  const bySession = new Map<string, TodoDetachment>();
  for (const row of rows) if (!bySession.has(row.sessionId)) bySession.set(row.sessionId, row);
  return bySession;
}

function subtreeIds(db: DatabaseType, todoId: string): string[] {
  return db.prepare(`${TODO_SUBTREE_CTE_SQL} SELECT id FROM todo_subtree`).pluck().all(todoId) as string[];
}

/* ── Detach ────────────────────────────────────────────────────────────────── */

export type DetachResult =
  | { ok: true; alreadyDetached: boolean; detachment: TodoDetachment; withdrawnQueueItems: number }
  | { ok: false; code: "TODO_NOT_FOUND" | "SESSION_NOT_FOUND" | "NOT_A_ROOT"; message: string };

export interface DetachSessionInput {
  todoId: string;
  sessionId: string;
  /** `operator` or `user:<id>`: session callers never detach. */
  by: string;
  /** The caller asked for the stop as well; whether it happened is recorded after. */
  stopRequested?: boolean;
  now?: string;
}

/**
 * Withdraw S's unstarted queue rows whose every delivery comes from the Todo or one
 * of its descendants, and dead-letter those deliveries `todo-detached` (the pattern
 * of spec 010's `withdrawDetachedOnlyQueueItems`). A row carrying anything else
 * (an operator message folded in, a delivery from elsewhere) stays.
 */
function withdrawTodoQueueItems(db: DatabaseType, sessionId: string, todoIds: ReadonlySet<string>): number {
  const pending = db.prepare("SELECT id, dispatch_payload FROM queue_items WHERE session_id = ? AND status = 'pending' ORDER BY position, created_at")
    .all(sessionId) as Array<{ id: string; dispatch_payload: string | null }>;
  const now = Date.now();
  const deadLetter = db.prepare(`
    UPDATE callback_deliveries
    SET status = 'dead_letter', next_attempt_at = NULL, last_error = ?, dead_lettered_at = ?,
        attempt_count = MAX(attempt_count, 1), last_attempt_at = COALESCE(last_attempt_at, ?)
    WHERE id = ? AND status IN ('pending', 'accepted')`);
  let withdrawn = 0;
  for (const item of pending) {
    if ((parseDispatchPayload(item.dispatch_payload)?.foldedMessageIds?.length ?? 0) > 0) continue;
    const rows = db.prepare("SELECT id, source_kind, source_id, delivery_kind FROM callback_deliveries WHERE queue_item_id = ?")
      .all(item.id) as Array<{ id: string; source_kind: string; source_id: string; delivery_kind: string }>;
    // A `~` session tag is a deliberate message to this session: a detach does not take it back.
    if (rows.length === 0 || !rows.every((row) => row.source_kind === "work-item" && todoIds.has(row.source_id) && row.delivery_kind !== TODO_SESSION_TAG_DELIVERY_KIND)) continue;
    if (db.prepare("UPDATE queue_items SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(item.id).changes !== 1) continue;
    for (const row of rows) deadLetter.run(TODO_DETACHED_DELIVERY_REASON, now, now, row.id);
    withdrawn += 1;
  }
  return withdrawn;
}

/**
 * The sessions the detach cuts off from the rest of the Todo's work: linked to the
 * Todo or a Todo below it, and reporting to `sessionId` (computed before any
 * `delegator_session_id` is cleared).
 */
function delegatesOf(db: DatabaseType, sessionId: string, todoIds: readonly string[]): string[] {
  if (todoIds.length === 0) return [];
  const placeholders = todoIds.map(() => "?").join(", ");
  const linked = db.prepare(`SELECT id FROM sessions WHERE work_item_id IN (${placeholders}) AND id <> ?`)
    .pluck().all(...todoIds, sessionId) as string[];
  return linked.filter((id) => {
    const session = getSession(id);
    return !!session && reportingParentSessionId(session) === sessionId;
  });
}

/** Steps 3 to 6: the session's own link is cleared, and what it held on the Todo is let go. */
function releaseTodoHolds(db: DatabaseType, todoId: string, sessionId: string, now: string): void {
  // 3. The session's own link is cleared, and the self-started mark with it.
  keepLinkMark(db, sessionId);
  keepTodoPeople(db, sessionId);
  db.prepare(`UPDATE sessions SET work_item_id = NULL, work_item_role = NULL, transport_meta = json_remove(transport_meta, '$.${SELF_STARTED_META_KEY}') WHERE id = ?`).run(sessionId);
  // 4. It is no longer the employee's session on the Todo.
  employeeSessionsTable().prepare("DELETE FROM work_item_employee_sessions WHERE work_item_id = ? AND session_id = ?").run(todoId, sessionId);
  // 5. The briefs that landed in it will not run for this Todo.
  forgetBriefsOfSession(todoId, sessionId);
  // 6. The claim it held, and its open run, close at the detach.
  releaseWorkItemClaimHeldBySession(todoId, sessionId);
  for (const run of listWorkItemRuns(todoId)) {
    if (run.sessionId !== sessionId || run.endedAt !== null) continue;
    closeWorkItemRun(run.id, { outcome: "abandoned", error: DETACHED_RUN_ERROR, endedAt: now >= run.startedAt ? now : run.startedAt });
  }
}

/**
 * Step 7b: the session's delegates stop reporting to it, and it stops hearing from them. A pair the operator (or the
 * session itself) already detached is left exactly as it is: `detach` keeps an open row's actor, so that decision is
 * never overwritten here and never undone by this detachment's re-attach. `delegates` was computed before this runs.
 */
function cutOffDelegates(db: DatabaseType, input: { sessionId: string; detachmentId: string; delegates: readonly string[]; subtree: readonly string[]; now: string }): void {
  const { sessionId, detachmentId, delegates, subtree, now } = input;
  for (const delegate of delegates) detachSessionFromSession(sessionId, delegate, todoDetachmentActor(detachmentId), now);
  if (subtree.length === 0) return;
  // `delegated_at` stays: a record with a delegation time and no delegator is a hop recorded as going to nobody,
  // so the delegate does not fall back to reporting to its session parent. Re-attach does not restore the record.
  db.prepare(`UPDATE work_item_employee_sessions SET delegator_session_id = NULL, updated_at = ?
    WHERE delegator_session_id = ? AND work_item_id IN (${subtree.map(() => "?").join(", ")})`).run(now, sessionId, ...subtree);
}

/** Step 8: the audit event; the evidence floor is the session's own last activity, for the execute role only (D2a). */
function appendDetachedEvent(input: { todoId: string; session: Session; role: WorkItemLinkRole; detachmentId: string; by: string; stopRequested: boolean }): void {
  const { session, role } = input;
  appendWorkItemEvent({
    workItemId: input.todoId,
    kind: "session_detached",
    actor: input.by,
    detail: {
      sessionId: session.id,
      ...(session.employee ? { employee: session.employee } : {}),
      role,
      detachmentId: input.detachmentId,
      stopRequested: input.stopRequested,
      stopped: false,
      ...(role === "execute" && session.lastActivity ? { evidenceFloorAt: session.lastActivity } : {}),
    },
    versionEffect: "state",
  });
}

/** What stops a detach before it writes: an open one (a repeat succeeds), an unknown Todo or session, or a session that is not a root of the Todo. */
function detachPrecheck(todoId: string, sessionId: string): DetachResult | { session: Session } {
  const existing = openTodoDetachment(todoId, sessionId);
  if (existing) return { ok: true, alreadyDetached: true, detachment: existing, withdrawnQueueItems: 0 };
  if (!getWorkItem(todoId)) return { ok: false, code: "TODO_NOT_FOUND", message: `Todo ${todoId} not found` };
  const session = getSession(sessionId);
  if (!session) return { ok: false, code: "SESSION_NOT_FOUND", message: `session ${sessionId} not found` };
  if (session.workItemId !== todoId) {
    return { ok: false, code: "NOT_A_ROOT", message: `session ${sessionId} is not linked to Todo ${todoId}, so there is nothing to detach it from` };
  }
  return { session };
}

/**
 * Detach a session from a Todo (D2): one immediate transaction, so it serialises with
 * `resolveEmployeeSession`. The already-detached check comes first, because a detached
 * session's link is already NULL.
 */
export function detachSessionFromTodo(input: DetachSessionInput): DetachResult {
  const db = initDb();
  const { todoId, sessionId } = input;
  return db.transaction((): DetachResult => {
    const checked = detachPrecheck(todoId, sessionId);
    if (!("session" in checked)) return checked;
    const { session } = checked;
    const now = input.now ?? new Date().toISOString();
    const role = toWorkItemLinkRole(session.workItemRole);
    const id = `wid_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const subtree = subtreeIds(db, todoId);
    const delegates = delegatesOf(db, sessionId, subtree);
    const stopRequested = input.stopRequested === true;

    // 2. The row that holds the link now.
    db.prepare(`INSERT INTO work_item_session_detachments (id, work_item_id, session_id, role, employee, created_at, created_by, stop_requested)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, todoId, sessionId, role, session.employee ?? null, now, input.by, stopRequested ? 1 : 0);
    releaseTodoHolds(db, todoId, sessionId, now);
    // 7a. Nothing the Todo's work queued for it will run.
    const withdrawn = withdrawTodoQueueItems(db, sessionId, new Set(subtree));
    cutOffDelegates(db, { sessionId, detachmentId: id, delegates, subtree, now });
    appendDetachedEvent({ todoId, session, role, detachmentId: id, by: input.by, stopRequested });
    const row = db.prepare("SELECT * FROM work_item_session_detachments WHERE id = ?").get(id) as DetachmentRow;
    return { ok: true, alreadyDetached: false, detachment: toDetachment(row), withdrawnQueueItems: withdrawn };
  }).immediate();
}

/**
 * Record how the stop that followed a detach went (D5): the row's `stopped` column and the
 * event's detail. Written after `stopSession`, so a failed stop leaves `stopped` false and
 * the detach in place.
 */
export function recordDetachmentStop(detachmentId: string, stopped: boolean): void {
  const db = initDb();
  db.transaction(() => {
    const row = db.prepare("SELECT work_item_id FROM work_item_session_detachments WHERE id = ?").get(detachmentId) as { work_item_id: string } | undefined;
    if (!row) return;
    db.prepare("UPDATE work_item_session_detachments SET stopped = ? WHERE id = ?").run(stopped ? 1 : 0, detachmentId);
    db.prepare(`UPDATE work_item_events SET detail = json_set(detail, '$.stopped', json(?))
      WHERE work_item_id = ? AND kind = 'session_detached' AND json_valid(detail) AND json_extract(detail, '$.detachmentId') = ?`)
      .run(stopped ? "true" : "false", row.work_item_id, detachmentId);
  })();
}

/* ── Re-attach ─────────────────────────────────────────────────────────────── */

export type ReattachResult =
  | { ok: true; alreadyAttached: boolean; employeeSession: boolean }
  | { ok: false; code: "TODO_NOT_FOUND" | "SESSION_NOT_FOUND" | "NOT_DETACHED"; message: string }
  | { ok: false; code: "REATTACH_CONFLICT"; message: string; sessionId: string }
  | { ok: false; code: "ANCESTOR_DETACHED"; message: string; sessionId: string; workItemId: string }
  | { ok: false; code: "SESSION_LINKED_ELSEWHERE"; message: string; workItemId: string };

export interface ReattachSessionInput {
  todoId: string;
  sessionId: string;
  by: string;
  now?: string;
}

/** The other live session of the holder slot working the Todo, if there is one (FR-008). */
function conflictingSession(todoId: string, session: Session, role: WorkItemLinkRole): Session | undefined {
  const holder = holderOf({ ...session, workItemId: todoId });
  if (!holder) return undefined;
  const restoredConsult = role === "consult";
  const rival = (other: Session | undefined): other is Session => !!other && other.id !== session.id
    && isLiveEmployeeSession(other, todoId, holder) && (restoredConsult || !isConsult(other));
  const recorded = getEmployeeSessionRecord(todoId, holder);
  const named = recorded ? getSession(recorded.sessionId) : undefined;
  if (rival(named)) return named;
  return listSessionsByWorkItem(todoId).find(rival);
}

/** What stops a re-attach before it writes; the open detachment when none does. */
function reattachPrecheck(todoId: string, sessionId: string): ReattachResult | { session: Session; open: TodoDetachment } {
  if (!getWorkItem(todoId)) return { ok: false, code: "TODO_NOT_FOUND", message: `Todo ${todoId} not found` };
  const session = getSession(sessionId);
  if (!session) return { ok: false, code: "SESSION_NOT_FOUND", message: `session ${sessionId} not found` };
  const open = openTodoDetachment(todoId, sessionId);
  if (!open) {
    const ever = initDb().prepare("SELECT 1 FROM work_item_session_detachments WHERE work_item_id = ? AND session_id = ? LIMIT 1").get(todoId, sessionId);
    if (!ever) return { ok: false, code: "NOT_DETACHED", message: `session ${sessionId} was never detached from Todo ${todoId}` };
    const holder = holderOf(session);
    return { ok: true, alreadyAttached: true, employeeSession: !!holder && getEmployeeSessionRecord(todoId, holder)?.sessionId === sessionId };
  }
  if (session.workItemId) {
    return { ok: false, code: "SESSION_LINKED_ELSEWHERE", workItemId: session.workItemId,
      message: `session ${sessionId} now carries Todo ${session.workItemId}; it cannot be re-attached to ${todoId} while it does` };
  }
  return reattachConflict(session, todoId, open) ?? { session, open };
}

/**
 * The 409 for a re-attach that cannot go ahead: a rival session on the Todo, or the session still detached from a
 * Todo above. Any other refusal of the link checks (a department or scope rule) is thrown as the link rule throws it.
 */
function reattachConflict(session: Session, todoId: string, open: TodoDetachment): ReattachResult | undefined {
  const rival = conflictingSession(todoId, session, open.role);
  if (rival) {
    return { ok: false, code: "REATTACH_CONFLICT", sessionId: rival.id,
      message: `${rival.employee ?? "another session"} already has a live session working Todo ${todoId} (${rival.id}); detach it first to re-attach this one` };
  }
  return ancestorDetachedRefusal(session, todoId, open);
}

/**
 * Re-attaching is linking: the checks every link makes apply, less this detachment's own open row. The session
 * may still be detached from a Todo above this one (it was linked higher up and detached there since): that is
 * answered here, naming the Todo. Every other refusal (a department or scope rule) propagates unchanged.
 */
function ancestorDetachedRefusal(session: Session, todoId: string, open: TodoDetachment): ReattachResult | undefined {
  try {
    assertSessionMayLink(initDb(), session.id, todoId, open.role, { exceptDetachmentId: open.id });
    return undefined;
  } catch (err) {
    if (!(err instanceof SessionDetachedFromTodoError)) throw err;
    return { ok: false, code: "ANCESTOR_DETACHED", sessionId: session.id, workItemId: err.workItemId,
      message: `session ${session.id} is still detached from Todo ${err.workItemId}, above ${todoId}; re-attach it there first` };
  }
}

/** Take the employee-session row for the restored session when it can take a message; false when it cannot or another holds it. */
function takeEmployeeSession(todoId: string, session: Session): boolean {
  const holder = holderOf({ ...session, workItemId: todoId });
  if (!holder || !canMessageSession(session)) return false;
  return swapEmployeeSession(todoId, holder, getEmployeeSessionRecord(todoId, holder)?.sessionId ?? null, session.id);
}

/** Re-attach only the delegates this detachment cut off, by the actor it stamped; the operator's own rows are not its to close. */
function reattachCutOffDelegates(db: DatabaseType, sessionId: string, detachmentId: string, by: string, now: string): void {
  const cutOff = db.prepare("SELECT child_session_id FROM session_detachments WHERE parent_session_id = ? AND created_by = ? AND reattached_at IS NULL")
    .pluck().all(sessionId, todoDetachmentActor(detachmentId)) as string[];
  for (const child of cutOff) {
    db.prepare("UPDATE session_detachments SET reattached_at = ?, reattached_by = ? WHERE parent_session_id = ? AND child_session_id = ? AND reattached_at IS NULL")
      .run(now, by, sessionId, child);
  }
}

/**
 * Re-attach (D4), one immediate transaction. Refused while another live session of the same
 * holder slot works the Todo, and while the session carries another Todo. Restores the link
 * and role, closes the row, takes the employee-session row when the session can take a
 * message, and re-attaches only the delegates this detach cut off. Nothing suppressed while
 * detached is replayed.
 */
export function reattachSessionToTodo(input: ReattachSessionInput): ReattachResult {
  const db = initDb();
  const { todoId, sessionId } = input;
  return db.transaction((): ReattachResult => {
    const checked = reattachPrecheck(todoId, sessionId);
    if (!("open" in checked)) return checked;
    const { session, open } = checked;
    const now = input.now ?? new Date().toISOString();
    db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = ? WHERE id = ?").run(todoId, open.role, sessionId);
    db.prepare("UPDATE work_item_session_detachments SET reattached_at = ?, reattached_by = ? WHERE id = ?").run(now, input.by, open.id);
    const employeeSession = takeEmployeeSession(todoId, session);
    reattachCutOffDelegates(db, sessionId, open.id, input.by, now);
    appendWorkItemEvent({
      workItemId: todoId,
      kind: "session_reattached",
      actor: input.by,
      detail: { sessionId, ...(session.employee ? { employee: session.employee } : {}), role: open.role, detachmentId: open.id },
      versionEffect: "state",
    });
    return { ok: true, alreadyAttached: false, employeeSession };
  }).immediate();
}
