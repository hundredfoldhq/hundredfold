import type { Database as DatabaseType } from "better-sqlite3";
import { memberIdentity } from "../work-items/member-identity.js";
import type { WorkItem } from "../work-items/store.js";
import { occurrenceOfTodo, readSeries } from "./series.js";

/**
 * A skip marks the status change it makes (`ClosingMark`). A Todo closed with its series has the other mark, and one
 * cancelled by hand has none.
 */
const LAST_MOVE_WAS_SKIP_SQL = `
  SELECT json_valid(detail) AND json_extract(detail, '$.skipped') = 1 FROM work_item_events
   WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`;

const wasSkipped = (db: DatabaseType, todoId: string): boolean => db.prepare(LAST_MOVE_WAS_SKIP_SQL).pluck().get(todoId) === 1;

/**
 * Whether a cancelled Todo is one this member may open again (plan call C40): a repeating Todo on their own calendar
 * made it, and a skip cancelled it, whether their own, an agent's or the calendar's. One cancelled by hand, or closed
 * with its series, stays closed to them, as every other cancelled Todo does. Their role and the Todo's tree are the caller's to check.
 */
export function isOwnSkipped(db: DatabaseType, userId: string, item: Pick<WorkItem, "id" | "status">): boolean {
  if (item.status !== "cancelled") return false;
  const occurrence = occurrenceOfTodo(db, item.id);
  const series = occurrence && readSeries(db, occurrence.seriesId);
  return !!series && series.owner === memberIdentity(userId) && wasSkipped(db, item.id);
}
