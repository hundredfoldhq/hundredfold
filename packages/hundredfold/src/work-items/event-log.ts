import { initDb } from '../shared/db.js';
import { parseTodoId } from './id.js';
import type { WorkItemEvent, WorkItemStatus } from './store.js';

/**
 * Reading the Todo audit trail.
 *
 * Appending an event is a write on the work-item table and stays in store.ts
 * beside the mutations that emit it; querying the trail afterwards is a separate
 * job with no writers, so it lives here. store.ts re-exports this surface, which
 * is why no caller had to move with it.
 *
 * Nothing here imports a VALUE from store.ts, and the derived-actor names live
 * here rather than there for that reason: store.ts re-exports this module, so a
 * value import back the other way would read a constant before it exists.
 */

/** Everything the trail can say. The vocabulary lives with the reader because
 *  every consumer of an event reads it from here; store.ts re-exports it beside
 *  the append that writes one. */
export type WorkItemEventKind =
  | 'created'
  | 'child_created'
  | 'comment_added'
  | 'comment_edited'
  | 'comment_deleted'
  | 'relation_added'
  | 'relation_removed'
  | 'label_changed'
  | 'sprint_changed'
  // Detail `{ project, from, reason?, origin? }`: project ids only, never names (project-membership.ts).
  | 'project_changed'
  | 'attachment_added'
  | 'attachment_removed'
  | 'metadata_edited'
  | 'status_change'
  | 'note'
  | 'session_linked'
  | 'session_detached'
  | 'session_reattached'
  // A delegation's brief landed in a session already linked to the Todo in that role, so no link changed.
  | 'delegation_landed'
  // History only: Todo approvals are gone, but an older gateway's rows remain.
  | 'approval_requested'
  | 'approval_decided'
  | 'verify_result'
  | 'escalated'
  | 'claim_rejected'
  | 'claim_expired'
  | 'respawn_guard_held'
  | 'availability_resumed'
  | 'kept_changed'
  | 'person_changed'
  | 'recovery_classified'
  | 'recovery_attempted'
  | 'recovery_exhausted'
  | 'anomaly_observed'
  | 'quiet_nudged'
  | 'quiet_escalated'
  // A scheduled dispatch (work-items/dispatch-schedule.ts): armed, cancelled, fired, skipped or failed at its time.
  | 'dispatch_scheduled'
  | 'dispatch_schedule_cancelled'
  | 'dispatch_schedule_fired'
  | 'dispatch_schedule_skipped'
  | 'dispatch_schedule_failed';

/** Actor recorded on the reconciler's own derived writes. */
export const RECONCILER_ACTOR = 'reconciler';
/** The actor a human's own writes carry. An employee is not a human here: the
 *  point of both readers below is that somebody outside the loop decided this. */
export const HUMAN_ACTOR = 'operator';
/** Actor recorded when a park's `parkedUntil` passes and the sweep puts the Todo
 *  back in the queue. A clock decided the move, on a date somebody
 *  chose when they parked it, so it is neither derived nor an agent's word. */
export const PARK_EXPIRY_ACTOR = 'park-expiry';
/** Actor recorded when the sweep sends a `dependency`-blocked Todo back to the
 *  queue because everything blocking it is done. The blocking session's own
 *  receipts predate that decision, so it raises an evidence floor like a
 *  park's expiry does. */
export const DEPENDENCY_RELEASE_ACTOR = 'policy:dependency-release';
/** Actor recorded when a board member's account is removed and the work of their employees is stood down: the Todo it was on goes back to
 *  the queue and comes off the employee. The run that was stopped is interrupted, and its receipts predate the decision, so this raises an
 *  evidence floor like a park's expiry: without it the reconciler would read the interrupted attempt and block the Todo. */
export const ACCOUNT_REMOVAL_ACTOR = 'policy:account-removal';
/** Actor recorded when a Workflow run reflects its own lifecycle onto its bound
 *  Todo. Derived, not declared: a status a phase set on purpose outranks it. */
export const WORKFLOW_RUN_ACTOR = 'workflow:run';

/** Actors whose transitions the system derived rather than a caller declaring. */
const DERIVED_ACTORS: ReadonlySet<string> = new Set([RECONCILER_ACTOR, WORKFLOW_RUN_ACTOR]);

/**
 * A close the operator undid never happened, as far as anyone asking about the Todo's state is concerned: who put it
 * where it is and why, since when, whether a person has looked at it since. Neither the undo nor the close it names
 * (`detail.undoneClose`) stands. The trail itself keeps both, and so does whoever is told of each move as it is made.
 */
const undoneCloseOf = (event: Pick<WorkItemEvent, 'detail'>): string | undefined =>
  typeof event.detail?.undoneClose === 'string' ? event.detail.undoneClose : undefined;

/** One Todo's events without the closes that were undone and their undoing. */
export function standingEvents(events: readonly WorkItemEvent[]): WorkItemEvent[] {
  const undone = new Set(events.map(undoneCloseOf));
  return events.filter((event) => undoneCloseOf(event) === undefined && !undone.has(event.id));
}

/** The same as SQL, for the event in `row`: the events table, or its alias. */
export function standsSql(row = 'work_item_events'): string {
  const undoes = `CASE WHEN json_valid(undo.detail) THEN json_extract(undo.detail, '$.undoneClose') END`;
  return `NOT EXISTS (SELECT 1 FROM work_item_events undo
    WHERE undo.work_item_id = ${row}.work_item_id AND undo.created_at >= ${row}.created_at
      AND ${undoes} IS NOT NULL AND ${row}.id IN (undo.id, ${undoes}))`;
}

interface StatusTransitionProvenance {
  fromStatus: WorkItemStatus | null;
  actor: string | null;
  detail: string | null;
  createdAt: string;
}

/** Read the newest transition into a status without loading the full audit trail. */
function latestStatusTransition(workItemId: string, toStatus: WorkItemStatus): StatusTransitionProvenance | undefined {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const row = db
    .prepare(
      `SELECT from_status, actor, detail, created_at FROM work_item_events
       WHERE work_item_id = ? AND to_status = ? AND ${standsSql()}
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(id, toStatus) as { from_status: WorkItemStatus | null; actor: string | null; detail: string | null; created_at: string } | undefined;
  return row
    ? {
        fromStatus: row.from_status,
        actor: row.actor,
        detail: row.detail,
        createdAt: row.created_at,
      }
    : undefined;
}

/**
 * Whether the current block was declared by a caller rather than derived from
 * attempt transport. Historical events without an explicit marker fall back to
 * actor provenance so existing rows retain their intended meaning.
 */
export function isBlockDeclared(workItemId: string): boolean {
  const row = latestStatusTransition(workItemId, 'blocked');
  if (!row) return false;
  if (row.detail) {
    try {
      const detail = JSON.parse(row.detail) as Record<string, unknown>;
      if (detail.declared === true) return true;
      if (detail.declared === false) return false;
    } catch {
      // Historical malformed detail falls through to actor provenance.
    }
  }
  return row.actor !== null && !DERIVED_ACTORS.has(row.actor);
}

/**
 * Whether the current execution state was explicitly reopened from review.
 * Inspect the newest transition into `executing` first so an older bounce
 * cannot outlive a later start or unblock.
 */
export function isReviewBounceDeclared(workItemId: string): boolean {
  const latest = latestStatusTransition(workItemId, 'executing');
  return latest?.fromStatus === 'in_review' && !isMemberStart(latest.detail);
}

/** Whether a move carries the gateway's mark that a board member's Start made it (`detail.memberStart`): their employee works the Todo again, which is no review bounce. */
function isMemberStart(detail: string | null | undefined): boolean {
  if (!detail) return false;
  try {
    return (JSON.parse(detail) as Record<string, unknown>).memberStart === true;
  } catch {
    return false;
  }
}

/**
 * Marks the newest move into `executing` as a member's Start, when something else made it a moment before the start returned (the reconciler, seeing the
 * run the start made, moves a blocked Todo itself). Written by the gateway in the same synchronous step as the start, never by a request.
 */
export function markMemberStart(workItemId: string): void {
  initDb().prepare(
    `UPDATE work_item_events SET detail = json_set(CASE WHEN json_valid(detail) THEN detail ELSE '{}' END, '$.memberStart', json('true'))
     WHERE rowid = (SELECT rowid FROM work_item_events WHERE work_item_id = ? AND to_status = 'executing' AND from_status IN ('blocked', 'in_review')
                    ORDER BY created_at DESC, rowid DESC LIMIT 1)`,
  ).run(parseTodoId(workItemId));
}

/**
 * When the Todo's own assignee last declared it `executing` and nothing has put
 * it into `executing` since, or undefined if that is not how it got there.
 *
 * `employeeOf` names the employee behind a session actor (`session:<id>`); the
 * mover counts as the assignee when it matches both the assignee recorded on the
 * event itself and the Todo's `currentAssignee`, so a Todo handed to somebody
 * else afterwards is no longer shielded by a move its new owner never made.
 * Moves by the reconciler, the operator (his own floor covers those) and
 * out of review (the bounce guard covers those) never count, and neither does a
 * mover that is not a session of the assignee: a stranger's `executing` is a
 * claim the attempt receipts may still overrule.
 *
 * Only the newest transition into `executing` is read, so a declaration cannot
 * outlive a later block-and-resume the reconciler made.
 */
export function latestAssigneeExecutingDeclaredAt(
  workItemId: string,
  currentAssignee: string | null,
  employeeOf: (sessionId: string) => string | undefined,
): string | undefined {
  const move = latestStatusTransition(workItemId, 'executing');
  const sessionId = move && move.fromStatus !== 'in_review' ? sessionIdOf(move.actor) : undefined;
  if (!move || !sessionId) return undefined;
  const detail = parseDetail(move.detail);
  const assignee = detail ? recordedAssignee(detail) : undefined;
  const mover = recordedMover(detail) ?? employeeOf(sessionId);
  return assignee && mover === assignee && assignee === currentAssignee ? move.createdAt : undefined;
}

/**
 * The session that made the newest move into `executing`, and whether anybody
 * else has changed the Todo's assignee since.
 *
 * A session with no employee behind it is held to the Todo by that move until
 * somebody else hands the Todo on: its own assignments are part of the work it
 * started (it may move the Todo to `executing` before it names an assignee),
 * while an assignment by the operator, a manager or any other session ends its
 * claim. Only the actor is compared, never the assignee the move recorded, so a
 * move made while the Todo was unassigned holds for whoever the session assigns
 * it to afterwards.
 */
export function latestExecutingMove(workItemId: string): { sessionId: string; handedOnByOther: boolean } | undefined {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const move = db
    .prepare(
      `SELECT rowid AS seq, actor, created_at FROM work_item_events
       WHERE work_item_id = ? AND to_status = 'executing' AND ${standsSql()}
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(id) as { seq: number; actor: string | null; created_at: string } | undefined;
  const sessionId = sessionIdOf(move?.actor ?? null);
  if (!move || !sessionId) return undefined;
  const later = db
    .prepare(
      `SELECT kind, detail FROM work_item_events
       WHERE work_item_id = ? AND kind IN ('note', 'metadata_edited', 'person_changed')
         AND (created_at > ? OR (created_at = ? AND rowid > ?))
         AND actor IS NOT ?`,
    )
    .all(id, move.created_at, move.created_at, move.seq, move.actor) as Array<{ kind: WorkItemEventKind; detail: string | null }>;
  return { sessionId, handedOnByOther: later.some(changesAssignee) };
}

/**
 * Whether an event records a change of the Todo's assignee: an assignment
 * (`detail.assignee`), an edit naming the field (`detail.updatedFields`), or the
 * person slot taking the operator out of it (`detail.assigneeCleared`).
 */
function changesAssignee(event: { kind: WorkItemEventKind; detail: string | null }): boolean {
  const detail = parseDetail(event.detail);
  if (!detail) return false;
  if (event.kind === 'person_changed') return detail.assigneeCleared === true;
  if (Array.isArray(detail.updatedFields) && detail.updatedFields.includes('assignee')) return true;
  return event.kind === 'note' && Object.prototype.hasOwnProperty.call(detail, 'assignee');
}

/** The employee the status route stamped on the event as its mover, if any. */
function recordedMover(detail: Record<string, unknown> | undefined): string | undefined {
  return typeof detail?.actorEmployee === 'string' ? detail.actorEmployee : undefined;
}

/** The assignee the event stamped on itself (`todoProvenance`), if any. */
function recordedAssignee(detail: Record<string, unknown>): string | undefined {
  const provenance = detail.todoProvenance as { assignee?: unknown } | undefined;
  return typeof provenance?.assignee === 'string' && provenance.assignee ? provenance.assignee : undefined;
}

function sessionIdOf(actor: string | null): string | undefined {
  return actor?.startsWith('session:') ? actor.slice('session:'.length) : undefined;
}

function parseDetail(raw: string | null): Record<string, unknown> | undefined {
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Actors whose status moves raise the reconciler's evidence floor. */
const EVIDENCE_FLOOR_ACTORS: readonly string[] = [HUMAN_ACTOR, PARK_EXPIRY_ACTOR, DEPENDENCY_RELEASE_ACTOR, ACCOUNT_REMOVAL_ACTOR];

/**
 * When this Todo was last put somewhere by a decision the attempt receipts must
 * not overrule, or undefined if it never was. Three kinds of move count:
 * - the operator's own, on his surface or through a session that carries his lane (the
 *   remote connector), whose event is marked `detail.operatorLane` because its actor stays
 *   that session;
 * - a board member's own move on their status route, whose event is marked
 *   `detail.memberMove` (written by the gateway, never by a request);
 * - the sweeps that put it back in the queue on their own: an expired park, and a
 *   dependency wait whose blockers are all done.
 * Any event carrying a `to_status` counts: a status change and an escalation are both a
 * decision about where the item belongs. One that was undone is not (`standsSql`).
 *
 * The reconciler reads this as an evidence floor: attempt receipts older than
 * the decision cannot describe what happened after it. Without the park half, a
 * Todo parked mid-work would come back from its park and be pulled straight into
 * `in_review` (or re-blocked) by the attempt it finished before it was parked.
 */
export function latestEvidenceFloorAt(workItemId: string): string | undefined {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const row = db
    .prepare(
      `SELECT created_at FROM work_item_events
       WHERE work_item_id = ? AND to_status IS NOT NULL AND ${standsSql()}
         AND (actor IN (${EVIDENCE_FLOOR_ACTORS.map(() => '?').join(', ')}) OR CASE WHEN json_valid(detail) THEN json_extract(detail, '$.operatorLane') END = 1
              OR CASE WHEN json_valid(detail) THEN json_extract(detail, '$.memberMove') END = 1)
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(id, ...EVIDENCE_FLOOR_ACTORS) as { created_at: string } | undefined;
  return maxInstant(row?.created_at, latestDetachEvidenceFloorAt(id));
}

/**
 * The highest `evidenceFloorAt` a `session_detached` event carries: the last activity of an
 * execute-role session the operator took off this Todo. Taking it out of the attempts would
 * unmask the next-older one, so attempts up to that point stop speaking, while a newer one
 * (a session that failed after the detached one last ran) still counts. A detach event has no
 * `to_status`, and a scoped human's actor is `user:<id>`, so the status clause above cannot see
 * it: whatever the actor, the detail carries the floor. The MAXIMUM, not the newest row's: a
 * later detach carries an earlier floor than its own time and must not lower one already raised.
 * A detachment a later re-attach closed no longer counts: its session is working the Todo again, so its own
 * existing receipt must speak (a re-detach lays a fresh floor from the session's then-last activity).
 */
function latestDetachEvidenceFloorAt(workItemId: string): string | undefined {
  const row = initDb()
    .prepare(
      `SELECT MAX(CASE WHEN json_valid(e.detail) THEN json_extract(e.detail, '$.evidenceFloorAt') END) AS floor
       FROM work_item_events e WHERE e.work_item_id = ? AND e.kind = 'session_detached'
         AND NOT EXISTS (
           SELECT 1 FROM work_item_session_detachments d
            WHERE d.reattached_at IS NOT NULL
              AND d.id = CASE WHEN json_valid(e.detail) THEN json_extract(e.detail, '$.detachmentId') END)`,
    )
    .get(workItemId) as { floor: string | null } | undefined;
  return typeof row?.floor === 'string' && row.floor ? row.floor : undefined;
}

/**
 * Whether `actor` has handed this Todo on: it linked a delegate (`session_linked`, `via: delegation`),
 * or its brief landed in a session that was already linked (`delegation_landed`). History only, so a
 * detach that deletes the delegate's rows, or a brief that was consumed, cannot un-spend the delegator.
 */
export function hasDelegationEventBy(workItemId: string, actor: string): boolean {
  const row = initDb()
    .prepare(
      `SELECT 1 FROM work_item_events
       WHERE work_item_id = ? AND actor = ?
         AND (kind = 'delegation_landed'
              OR (kind = 'session_linked' AND CASE WHEN json_valid(detail) THEN json_extract(detail, '$.via') END = 'delegation'))
       LIMIT 1`,
    )
    .get(workItemId, actor);
  return row !== undefined;
}

/**
 * Who has delegated this Todo to `sessionId`, by the actors of the hand-offs that hold: one the session has since
 * undone by linking itself to the Todo some other way (after a detach, or by starting it) no longer counts.
 */
export const delegationActorsTo = (workItemId: string, sessionId: string): string[] => handOffActorsTo(workItemId, sessionId, ['delegation']);

/** The same for hand-offs made in any of these ways. A link recorded without one is the session's own doing, or older than the record. */
export function handOffActorsTo(workItemId: string, sessionId: string, ways: ReadonlyArray<'delegation' | 'dispatch'>): string[] {
  return initDb()
    .prepare(
      `WITH links AS (
         SELECT rowid AS seq, actor, kind = 'delegation_landed' OR COALESCE(json_extract(detail, '$.via') IN (SELECT value FROM json_each(?)), 0) AS delegated
           FROM work_item_events
          WHERE work_item_id = ? AND kind IN ('session_linked', 'delegation_landed')
            AND (CASE WHEN json_valid(detail) THEN json_extract(detail, '$.sessionId') END) = ?)
       SELECT DISTINCT actor FROM links
        WHERE delegated AND actor IS NOT NULL AND seq > COALESCE((SELECT MAX(seq) FROM links WHERE NOT delegated), 0)`,
    )
    .pluck()
    .all(JSON.stringify(ways), workItemId, sessionId) as string[];
}

/** The later of two instants, either of which may be absent. ISO-8601 strings sort as time does. */
function maxInstant(a: string | undefined, b: string | undefined): string | undefined {
  return a && b ? (a >= b ? a : b) : a ?? b;
}

/**
 * When the operator last put this Todo back to work himself, or undefined if he
 * never has: resuming it out of `blocked`, or sending it back from review (the
 * bounce). Only those moves count: each is his answer to what came before, so a
 * run that ended before it cannot speak for the work after it. A note on the
 * stop, a block, or an agent's own unblock or take-back is no such answer, and
 * recovery keeps reading the runs across it. Same operator test as the floor
 * above: his actor, or a session carrying his lane. A review bounce by the
 * parent's owner (`detail.bounce`) answers the review the same way. A detach of an
 * execute-role session raises the floor to that session's last activity as well
 * (`latestDetachEvidenceFloorAt`), and the later of the two wins.
 */
export function latestOperatorResumeAt(workItemId: string): string | undefined {
  const db = initDb();
  const id = parseTodoId(workItemId);
  const row = db
    .prepare(
      `SELECT created_at FROM work_item_events
       WHERE work_item_id = ? AND kind = 'status_change' AND from_status IN ('blocked', 'in_review') AND to_status = 'executing'
         AND (actor = ? OR CASE WHEN json_valid(detail) THEN json_extract(detail, '$.operatorLane') END = 1
              OR CASE WHEN json_valid(detail) THEN json_extract(detail, '$.memberStart') END = 1
              OR CASE WHEN json_valid(detail) THEN json_extract(detail, '$.bounce') END = 1)
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(id, HUMAN_ACTOR) as { created_at: string } | undefined;
  return maxInstant(row?.created_at, latestDetachEvidenceFloorAt(id));
}

/**
 * All a Todo's history says of why a scheduler run changed it. A run's own words can name any Todo it was shown, and the
 * history is read by whoever reads this one, so they stay in the run's record, which asks who is reading.
 */
export const RUN_ESTIMATE_REASON = 'Estimate changed by the scheduler';

/** Events stored before a run stopped writing its words here still hold them, so they are replaced as they are read. */
function withoutRunWords(actor: string | null, detail: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!actor?.startsWith('run:') || !detail || !('reason' in detail)) return detail;
  return { ...detail, reason: RUN_ESTIMATE_REASON };
}

function rowToWorkItemEvent(row: Record<string, unknown>): WorkItemEvent {
  let detail: Record<string, unknown> | null = null;
  if (typeof row.detail === 'string' && row.detail) {
    try {
      detail = JSON.parse(row.detail) as Record<string, unknown>;
    } catch {
      detail = null;
    }
  }
  return {
    id: row.id as string,
    workItemId: row.work_item_id as string,
    kind: row.kind as WorkItemEventKind,
    fromStatus: (row.from_status as WorkItemStatus) ?? null,
    toStatus: (row.to_status as WorkItemStatus) ?? null,
    actor: (row.actor as string) ?? null,
    detail: withoutRunWords((row.actor as string) ?? null, detail),
    createdAt: row.created_at as string,
  };
}

/** List audit trails for several items with one query, oldest-first within
 * each item. Unknown ids receive an empty entry. */
export function listWorkItemEventsForItems(workItemIds: readonly string[]): Map<string, WorkItemEvent[]> {
  const ids = [...new Set(workItemIds.map((id) => parseTodoId(id)))];
  const eventsById = new Map(ids.map((id) => [id, [] as WorkItemEvent[]]));
  if (ids.length === 0) return eventsById;
  const db = initDb();
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT * FROM work_item_events WHERE work_item_id IN (${placeholders}) ORDER BY created_at, rowid`)
    .all(...ids) as Record<string, unknown>[];
  for (const row of rows) {
    const event = rowToWorkItemEvent(row);
    eventsById.get(event.workItemId)?.push(event);
  }
  return eventsById;
}

/** List an item's audit trail, oldest-first (the story reads top-down). */
export function listWorkItemEvents(workItemId: string): WorkItemEvent[] {
  const id = parseTodoId(workItemId);
  return listWorkItemEventsForItems([id]).get(id) ?? [];
}
