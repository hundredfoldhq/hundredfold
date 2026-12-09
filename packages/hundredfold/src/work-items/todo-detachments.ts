import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import type { Session, WorkItemLinkRole } from "../shared/types.js";
import { getSession, listSessionsByWorkItem } from "../sessions/registry.js";
import { parseDispatchPayload } from "../sessions/queue-dispatch.js";
import { detach as detachSessionFromSession, type DetachmentActor } from "../sessions/detachments.js";
import { toWorkItemLinkRole } from "./link-role.js";
import { appendWorkItemEvent, getWorkItem, SELF_STARTED_META_KEY } from "./store.js";
import { releaseWorkItemClaimHeldBySession } from "./claims.js";
import { closeWorkItemRun, listWorkItemRuns } from "./runs.js";
import { forgetBriefsOfSession, reportingParentSessionId } from "./employee-session-delegation.js";
import {
  canMessageSession, employeeSessionsTable, getEmployeeSessionRecord, holderOf, isConsult, isLiveEmployeeSession, swapEmployeeSession,
} from "./employee-sessions.js";
import { DETACHED_RUN_ERROR, TODO_ANCESTRY_CTE_SQL, TODO_SUBTREE_CTE_SQL } from "./todo-detachments-schema.js";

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

/** The dead-letter reason of a Todo delivery a Todo detachment withdrew. */
export const TODO_DETACHED_DELIVERY_REASON = "todo-detached";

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
    const rows = db.prepare("SELECT id, source_kind, source_id FROM callback_deliveries WHERE queue_item_id = ?")
      .all(item.id) as Array<{ id: string; source_kind: string; source_id: string }>;
    if (rows.length === 0 || !rows.every((row) => row.source_kind === "work-item" && todoIds.has(row.source_id))) continue;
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

/**
 * Detach a session from a Todo (D2): one immediate transaction, so it serialises with
 * `resolveEmployeeSession`. The already-detached check comes first, because a detached
 * session's link is already NULL.
 */
export function detachSessionFromTodo(input: DetachSessionInput): DetachResult {
  const db = initDb();
  const { todoId, sessionId } = input;
  return db.transaction((): DetachResult => {
    const existing = openTodoDetachment(todoId, sessionId);
    if (existing) return { ok: true, alreadyDetached: true, detachment: existing, withdrawnQueueItems: 0 };
    if (!getWorkItem(todoId)) return { ok: false, code: "TODO_NOT_FOUND", message: `Todo ${todoId} not found` };
    const session = getSession(sessionId);
    if (!session) return { ok: false, code: "SESSION_NOT_FOUND", message: `session ${sessionId} not found` };
    if (session.workItemId !== todoId) {
      return { ok: false, code: "NOT_A_ROOT", message: `session ${sessionId} is not linked to Todo ${todoId}, so there is nothing to detach it from` };
    }
    const now = input.now ?? new Date().toISOString();
    const role = toWorkItemLinkRole(session.workItemRole);
    const id = `wid_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const subtree = subtreeIds(db, todoId);
    const delegates = delegatesOf(db, sessionId, subtree);

    // 2. The row that holds the link now.
    db.prepare(`INSERT INTO work_item_session_detachments (id, work_item_id, session_id, role, employee, created_at, created_by, stop_requested)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, todoId, sessionId, role, session.employee ?? null, now, input.by, input.stopRequested ? 1 : 0);
    // 3. The session's own link is cleared, and the self-started mark with it.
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
    // 7a. Nothing the Todo's work queued for it will run.
    const withdrawn = withdrawTodoQueueItems(db, sessionId, new Set(subtree));
    // 7b. Its delegates stop reporting to it, and it stops hearing from them.
    // A pair the operator (or the session itself) already detached is left exactly as it is: `detach` keeps an open row's actor,
    // so that decision is never overwritten here and never undone by this detachment's re-attach.
    for (const delegate of delegates) detachSessionFromSession(sessionId, delegate, todoDetachmentActor(id), now);
    if (subtree.length > 0) {
      db.prepare(`UPDATE work_item_employee_sessions SET delegator_session_id = NULL, delegated_at = NULL, updated_at = ?
        WHERE delegator_session_id = ? AND work_item_id IN (${subtree.map(() => "?").join(", ")})`).run(now, sessionId, ...subtree);
    }
    // 8. The audit event; the evidence floor is the session's own last activity, for the execute role only (D2a).
    appendWorkItemEvent({
      workItemId: todoId,
      kind: "session_detached",
      actor: input.by,
      detail: {
        sessionId,
        ...(session.employee ? { employee: session.employee } : {}),
        role,
        detachmentId: id,
        stopRequested: input.stopRequested === true,
        stopped: false,
        ...(role === "execute" && session.lastActivity ? { evidenceFloorAt: session.lastActivity } : {}),
      },
      versionEffect: "state",
    });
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

/**
 * Re-attach (D4), one immediate transaction. Refused while another live session of the
 * same holder slot works the Todo, and while the session carries another Todo. Restores the
 * link and role, closes the row, takes the employee-session row when the session can take a
 * message, and re-attaches only the delegates this detach cut off. Nothing suppressed while
 * detached is replayed.
 */
export function reattachSessionToTodo(input: ReattachSessionInput): ReattachResult {
  const db = initDb();
  const { todoId, sessionId } = input;
  return db.transaction((): ReattachResult => {
    if (!getWorkItem(todoId)) return { ok: false, code: "TODO_NOT_FOUND", message: `Todo ${todoId} not found` };
    const session = getSession(sessionId);
    if (!session) return { ok: false, code: "SESSION_NOT_FOUND", message: `session ${sessionId} not found` };
    const open = openTodoDetachment(todoId, sessionId);
    if (!open) {
      const ever = db.prepare("SELECT 1 FROM work_item_session_detachments WHERE work_item_id = ? AND session_id = ? LIMIT 1").get(todoId, sessionId);
      if (!ever) return { ok: false, code: "NOT_DETACHED", message: `session ${sessionId} was never detached from Todo ${todoId}` };
      const holder = holderOf(session);
      return { ok: true, alreadyAttached: true, employeeSession: !!holder && getEmployeeSessionRecord(todoId, holder)?.sessionId === sessionId };
    }
    if (session.workItemId) {
      return { ok: false, code: "SESSION_LINKED_ELSEWHERE", workItemId: session.workItemId,
        message: `session ${sessionId} now carries Todo ${session.workItemId}; it cannot be re-attached to ${todoId} while it does` };
    }
    const rival = conflictingSession(todoId, session, open.role);
    if (rival) {
      return { ok: false, code: "REATTACH_CONFLICT", sessionId: rival.id,
        message: `${rival.employee ?? "another session"} already has a live session working Todo ${todoId} (${rival.id}); detach it first to re-attach this one` };
    }
    const now = input.now ?? new Date().toISOString();
    db.prepare("UPDATE sessions SET work_item_id = ?, work_item_role = ? WHERE id = ?").run(todoId, open.role, sessionId);
    db.prepare("UPDATE work_item_session_detachments SET reattached_at = ?, reattached_by = ? WHERE id = ?").run(now, input.by, open.id);
    let employeeSession = false;
    const holder = holderOf({ ...session, workItemId: todoId });
    if (holder && canMessageSession(session)) {
      const expected = getEmployeeSessionRecord(todoId, holder)?.sessionId ?? null;
      employeeSession = swapEmployeeSession(todoId, holder, expected, sessionId);
    }
    const cutOff = db.prepare("SELECT child_session_id FROM session_detachments WHERE parent_session_id = ? AND created_by = ? AND reattached_at IS NULL")
      .pluck().all(sessionId, todoDetachmentActor(open.id)) as string[];
    for (const child of cutOff) {
      db.prepare("UPDATE session_detachments SET reattached_at = ?, reattached_by = ? WHERE parent_session_id = ? AND child_session_id = ? AND reattached_at IS NULL")
        .run(now, input.by, sessionId, child);
    }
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
