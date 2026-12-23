import type { Database as DatabaseType } from "better-sqlite3";

/**
 * The one-time flagging of date-only values written before dates could carry a time (research R9, FR-011): the
 * date picker wrote a deadline at 12:00 UTC and a start date at 00:00 UTC, and a bare date given to the API was
 * stored at 00:00 UTC. No instant is rewritten, so deleting the rows undoes it. A start date with a dispatch armed on it
 * stays a time: whoever armed it was shown that instant, and a whole day would fire at another (call C43).
 */

export const DATE_ONLY_BACKFILL_MARKER = "calendar_date_only_backfill";

/** Flag the dates written without a time, once per database. Returns how many it flagged. Needs `meta` to exist. */
export function backfillDateOnly(db: DatabaseType): number {
  if (db.prepare("SELECT 1 FROM meta WHERE key = ?").get(DATE_ONLY_BACKFILL_MARKER)) return 0;
  const flagged = db.prepare(
    `INSERT OR IGNORE INTO todo_time_precision (todo_id, field, date_only)
     SELECT id, 'due', 1 FROM work_items WHERE due_at LIKE '%T12:00:00.000Z' OR due_at LIKE '%T00:00:00.000Z'
     UNION ALL
     SELECT work_item_id, 'start', 1 FROM work_item_start_dates
      WHERE start_at LIKE '%T00:00:00.000Z' AND work_item_id NOT IN (SELECT work_item_id FROM work_item_dispatch_schedules)`,
  ).run().changes;
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(DATE_ONLY_BACKFILL_MARKER, new Date().toISOString());
  return flagged;
}
