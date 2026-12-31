import type { Database as DatabaseType } from "better-sqlite3";
import { CALENDAR_OF_TODO_SQL, scheduleOwnerOf } from "../todo-schedule.js";

/**
 * The calendars of whatever waits for a Todo or a repeat (specs/024-calendar-order): a change to it moves them as it moves its
 * own. An order on a Todo above it, or on its repeat, waits for it too. Waiting is followed one step: a later one on another
 * calendar is planned from the earlier one's state and dates, never from its times, so what waits for that one is not moved.
 */

const ANY_SQL = `SELECT EXISTS (SELECT 1 FROM calendar_orders) OR EXISTS (SELECT 1 FROM work_item_relations WHERE kind = 'blocks')`;

const WAITING_SQL = `
  WITH RECURSIVE up(id) AS (
    SELECT value FROM json_each(@ids)
    UNION SELECT w.parent_id FROM work_items w JOIN up ON w.id = up.id WHERE w.parent_id IS NOT NULL),
  ends(id) AS (
    SELECT id FROM up
    UNION SELECT series_id FROM calendar_occurrences WHERE todo_id IN (SELECT id FROM up)),
  later(id) AS (
    SELECT later_id FROM calendar_orders WHERE earlier_id IN (SELECT id FROM ends)
    UNION SELECT dst_id FROM work_item_relations WHERE kind = 'blocks' AND src_id IN (SELECT id FROM ends))
  SELECT owner FROM calendar_series WHERE id IN (SELECT id FROM later)
  UNION SELECT owner FROM calendar_work_blocks WHERE todo_id IN (SELECT id FROM later)
  UNION SELECT ${CALENDAR_OF_TODO_SQL} FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
    WHERE work_items.id IN (SELECT id FROM later) AND (ts.todo_id IS NOT NULL OR work_items.due_at IS NOT NULL)`;

export function waitingCalendars(db: DatabaseType, ids: readonly string[]): string[] {
  if (ids.length === 0 || db.prepare(ANY_SQL).pluck().get() !== 1) return [];
  const owners = db.prepare(WAITING_SQL).pluck().all({ ids: JSON.stringify(ids) }) as string[];
  return [...new Set(owners.map((owner) => scheduleOwnerOf({ owner }, { humanAssignee: null })))];
}
