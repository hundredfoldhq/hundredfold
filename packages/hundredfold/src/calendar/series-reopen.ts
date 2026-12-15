import type { Database as DatabaseType } from "better-sqlite3";
import { memberIdentity } from "../work-items/member-identity.js";
import type { WorkItem } from "../work-items/store.js";
import { occurrenceOfTodo, readSeries, type Occurrence, type Series } from "./series.js";

/** Every skip says so on the status change it makes (`cancelOccurrence`); a Todo cancelled by hand says nothing. */
const LAST_MOVE_WAS_SKIP_SQL = `
  SELECT json_valid(detail) AND json_extract(detail, '$.skipped') = 1 FROM work_item_events
   WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`;

function wasSkipped(db: DatabaseType, occurrence: Occurrence, series: Series): boolean {
  // Closed along with its series, at the same moment: that was the deletion, not a skip.
  if (occurrence.closedAt === series.endedAt) return false;
  return db.prepare(LAST_MOVE_WAS_SKIP_SQL).pluck().get(occurrence.todoId) === 1;
}

/**
 * Whether a cancelled Todo is one this member may open again (plan call C40): a repeating Todo on their own calendar
 * made it, and a skip cancelled it, whether their own, an agent's or the calendar's. One cancelled by hand stays closed
 * to them, as every other cancelled Todo does. Their role and the Todo's tree are the caller's to check.
 */
export function isOwnSkipped(db: DatabaseType, userId: string, item: Pick<WorkItem, "id" | "status">): boolean {
  if (item.status !== "cancelled") return false;
  const occurrence = occurrenceOfTodo(db, item.id);
  const series = occurrence && readSeries(db, occurrence.seriesId);
  return !!series && series.owner === memberIdentity(userId) && wasSkipped(db, occurrence, series);
}
