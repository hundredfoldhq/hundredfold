import type { Database as DatabaseType } from "better-sqlite3";
import { transition, TransitionError } from "../work-items/transitions.js";
import { getWorkItem, type WorkItemStatus } from "../work-items/store.js";
import { readScheduleFields, remainingMinutes } from "./todo-schedule.js";
import { MINUTE_MS } from "./time.js";

/**
 * Completion goes both ways between a Todo and its time on a calendar. A done Todo's entries read as done (read.ts);
 * and a person who marks the last of a Todo's time done closes the Todo, here. Taking that mark back opens it again.
 */

/**
 * How a caller whose own routes rule what they may move closes a Todo and takes that back (a board member). Absent, the
 * person moves it as they would on their own board.
 */
export interface MarkClose {
  /** Answers why the Todo stays open, or undefined once it is done. */
  close(todoId: string, detail: Record<string, unknown>): string | undefined;
  /** Put it back in the status that close took it from. Answers why it can't be, or undefined. */
  reopen(todoId: string, to: WorkItemStatus): string | undefined;
}

const whyNot = (move: () => void): string | undefined => {
  try {
    move();
    return undefined;
  } catch (error) {
    if (error instanceof TransitionError) return error.message;
    throw error;
  }
};

export const ownClose = (actor: string): MarkClose => ({
  close: (todoId, detail) => whyNot(() => void transition(todoId, "done", actor, { manual: true, human: true, detail })),
  reopen: (todoId, to) => whyNot(() => void transition(todoId, to, actor, { human: true, undoClose: true })),
});

/** The block a person marked done, and when. */
interface Marked { todoId: string; blockId: string; now: number }

/**
 * Whether the Todo still has work on a calendar besides this block: another block not over and not done, or time the
 * placer has yet to give an auto-scheduled Todo. A fixed time's Todo is given no more than its own block. `counted` is
 * what is about to be added to its progress.
 */
function workLeft(db: DatabaseType, { todoId, blockId, now }: Marked, counted = 0): boolean {
  const others = db.prepare(`SELECT start, "end", done_min AS doneMin FROM calendar_work_blocks WHERE todo_id = ? AND id <> ?`)
    .all(todoId, blockId) as Array<{ start: string; end: string; doneMin: number }>;
  if (others.some(({ start, end, doneMin }) => Date.parse(end) > now && doneMin < (Date.parse(end) - Date.parse(start)) / MINUTE_MS)) return true;
  const fields = readScheduleFields(db, todoId);
  return fields.autoSchedule && fields.fixedStart === null && (remainingMinutes({ ...fields, progressMin: fields.progressMin + counted }) ?? 0) > 0;
}

/** Whether marking the block done, which counts `counted` more minutes, finishes the Todo: its time then stays, as what was done. */
export const finishesTodo = (db: DatabaseType, marked: Marked, counted: number): boolean => !workLeft(db, marked, counted);

export type Closed = { todoClosed: true } | { todoKept: string } | Record<string, never>;

/** A block of `todoId` was just marked done by a person: close the Todo where that was the last of its work. */
export function closeForMark(
  db: DatabaseType, way: MarkClose, mark: Marked & { changeId: string },
): Closed {
  const item = getWorkItem(mark.todoId);
  if (!item || item.status === "done" || item.status === "cancelled" || workLeft(db, mark)) return {};
  const kept = way.close(item.id, { calendarChange: mark.changeId });
  return kept === undefined ? { todoClosed: true } : { todoKept: kept };
}

/** The status the Todo was closed from, where it still stands on the close that marking this change's time done made. */
export function closedByMark(db: DatabaseType, todoId: string, changeId: string): WorkItemStatus | undefined {
  const row = db.prepare(
    `SELECT from_status AS fromStatus, to_status AS toStatus, json_extract(detail, '$.calendarChange') AS changeId FROM work_item_events
     WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(todoId) as { fromStatus: WorkItemStatus | null; toStatus: WorkItemStatus; changeId: string | null } | undefined;
  return row?.toStatus === "done" && row.changeId === changeId ? (row.fromStatus ?? undefined) : undefined;
}
