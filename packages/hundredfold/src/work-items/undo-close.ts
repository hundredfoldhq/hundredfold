import type { Database as DatabaseType } from 'better-sqlite3';
import { initDb } from '../shared/db.js';
import { restoreOccurrence, type DroppedDispatch } from '../calendar/occurrence-dispatch.js';
import { reopenDecisionOfTodo } from '../decisions/todo-hook.js';
import type { DecisionRow } from '../decisions/types.js';
import { DEFAULT_BLOCK_KIND, readStoredBlock, recordBlock, restoreStoredBlock, type StoredBlock } from './blocks.js';
import { dropPendingChildSettle } from './child-settles.js';
import { readStopCause, writeStopCause, type TodoStopCause } from './stop-cause.js';
import type { WorkItemStatus } from './store.js';
import { transition, TransitionError } from './transitions.js';

/**
 * Taking back a close: the operator pressing Undo on "moved to Done".
 *
 * Reopening a done Todo is a new decision about it, so it goes to `backlog` or
 * `in_review` and nowhere else (`transition-edges.ts`). An undo is not: it says
 * the close should not have happened, so the Todo returns to the status that
 * close took it from, whichever that was, with what the close cleared. The close
 * keeps that on its own event (`detail.closed`), so there is nothing to clean up
 * when nobody presses Undo.
 *
 * A skip the calendar made for an earlier Todo is taken back the same way, when that one is opened again
 * (`calendar/orders/skips.ts`, specs/024-calendar-order research R6).
 *
 * The undo's event names the close it took back (`detail.undoneClose`). Readers
 * asking about the Todo's state see neither of the two (`standingEvents`). Blocks
 * the close took off a calendar are put back by the calendar, which follows that
 * event (`calendar/repair-service.ts`).
 *
 * The import of `transition` is circular by design, as in `cascade.ts`.
 */

/** What a move into `done`, or a skip for an earlier one, took from the Todo besides its status. */
export interface CloseRecord {
  block?: StoredBlock;
  stopCause?: TodoStopCause;
  /** The open decision the close withdrew. */
  decision?: string;
  /** The scheduled start it dropped, of a Todo a repeating one made. */
  dispatch?: DroppedDispatch;
  /** The open descendants a cascade closed first, deepest first. */
  subTodos?: string[];
  /** The chats archived because the Todo was done. */
  chats?: string[];
}

export interface Close {
  eventId: string;
  from: WorkItemStatus;
  record: CloseRecord;
  /** The Todo whose cascade made this close, when one did. */
  cascadeFrom?: string;
  /** A skip for an earlier one: it is taken back long after it was made, so a start that has passed since stays off. */
  bySkip?: true;
}

/** What closing `id` is about to clear. Read before the status write clears it. */
export function readCloseRecord(db: DatabaseType, id: string, from: WorkItemStatus): CloseRecord {
  const block = readStoredBlock(db, id);
  const stopCause = from === 'blocked' ? readStopCause(db, id) : undefined;
  return { ...(block ? { block } : {}), ...(stopCause ? { stopCause } : {}) };
}

interface MoveRow { id: string; from_status: WorkItemStatus | null; to_status: WorkItemStatus; detail: string | null }

function parseDetail(raw: string | null): Record<string, unknown> {
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function latestMove(db: DatabaseType, id: string): MoveRow | undefined {
  return db.prepare(
    `SELECT id, from_status, to_status, detail FROM work_item_events
     WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(id) as MoveRow | undefined;
}

/** The move into `done` that `id` stands on, or undefined when its latest move is another. */
function currentClose(db: DatabaseType, id: string): Close | undefined {
  const row = latestMove(db, id);
  if (row?.to_status !== 'done' || !row.from_status) return undefined;
  const detail = parseDetail(row.detail);
  return {
    eventId: row.id,
    from: row.from_status,
    record: (detail.closed ?? {}) as CloseRecord,
    ...(typeof detail.cascadeFrom === 'string' ? { cascadeFrom: detail.cascadeFrom } : {}),
  };
}

/** The close an undo to `to` takes back. Throws when the Todo is not standing on a close from there: it moved since. */
export function closeToUndo(db: DatabaseType, id: string, to: WorkItemStatus): Close {
  const close = currentClose(db, id);
  if (close?.from === to) return close;
  throw new TransitionError('illegal-edge', close
    ? `work item ${id} was closed from ${close.from}, so undoing that cannot put it in ${to}`
    : `work item ${id} has moved since it was closed, so there is no close to undo`);
}

/** The skip for `earlier` that `id` stands on, taken back by a move to `to`. Throws when its latest move is another, or is from elsewhere. */
export function skipToUndo(db: DatabaseType, id: string, to: WorkItemStatus, earlier: string): Close {
  const row = latestMove(db, id);
  const detail = parseDetail(row?.detail ?? null);
  if (row?.to_status !== 'cancelled' || row.from_status !== to || detail.skippedFor !== earlier) {
    throw new TransitionError('illegal-edge', `work item ${id} does not stand on a skip for ${earlier} from ${to}`);
  }
  return { eventId: row.id, from: row.from_status, record: (detail.closed ?? {}) as CloseRecord, bySkip: true };
}

/** Put back what the close cleared, in the undo's transaction. `reopened` is the decision that is open again;
 *  `wakeDropped` says the parent's owner had not yet been told of the close, and now will not be. */
export function restoreClosed(db: DatabaseType, id: string, { eventId, from, record, bySkip }: Close, actor: string, at: string): { reopened?: DecisionRow; wakeDropped: boolean } {
  if (record.block) restoreStoredBlock(db, id, record.block);
  // A close recorded before closes kept their block still has to land on a stop that has a kind.
  else if (from === 'blocked') recordBlock(db, id, { kind: DEFAULT_BLOCK_KIND, recurrences: 0 }, at);
  if (record.stopCause) writeStopCause(db, id, record.stopCause, at);
  restoreOccurrence(db, id, record.dispatch, actor, bySkip ? at : undefined);
  const reopened = record.decision ? reopenDecisionOfTodo(db, record.decision) : undefined;
  return { ...(reopened ? { reopened } : {}), wakeDropped: dropPendingChildSettle(db, eventId) };
}

/** Undo the closes a cascade from `id` made, parents before their children. One that has moved since is left where it is. */
export function undoCascade(db: DatabaseType, id: string, record: CloseRecord, actor: string): void {
  for (const childId of [...(record.subTodos ?? [])].reverse()) {
    const close = currentClose(db, childId);
    if (close?.cascadeFrom !== id) continue;
    transition(childId, close.from, actor, { human: true, undoClose: true, detail: { cascadeFrom: id } });
  }
}

/** Add chats archived because `id` is done to the close they were archived for, so its undo can bring them back. */
export function noteChatsArchivedWithClose(id: string, sessionIds: readonly string[]): void {
  if (sessionIds.length === 0) return;
  const db = initDb();
  db.transaction(() => {
    const close = currentClose(db, id);
    if (!close) return;
    const chats = [...new Set([...(close.record.chats ?? []), ...sessionIds])];
    db.prepare(`UPDATE work_item_events SET detail = json_set(CASE WHEN json_valid(detail) THEN detail ELSE '{}' END, '$.closed', json(?)) WHERE id = ?`)
      .run(JSON.stringify({ ...close.record, chats }), close.eventId);
  }).immediate();
}

/** The chats archived for one close, by the id of its event. */
export function chatsArchivedWithClose(eventId: string): string[] {
  const row = initDb().prepare('SELECT detail FROM work_item_events WHERE id = ?').get(eventId) as { detail: string | null } | undefined;
  return ((parseDetail(row?.detail ?? null).closed ?? {}) as CloseRecord).chats ?? [];
}
