import type { Database as DatabaseType } from 'better-sqlite3';

/** the per-Todo auto-start opt-out, as rows. The table is declared in
 *  `dispatch-schema.ts` and the flag is surfaced through the Todo's dispatch
 *  config, where the board walk reads it; this module is the one
 *  reader and writer of the rows. */

export interface AutoStartRow {
  auto_start: 0 | 1;
  updated_at: string;
}

export function readAutoStartRow(db: DatabaseType, workItemId: string): AutoStartRow | undefined {
  return db
    .prepare('SELECT auto_start, updated_at FROM work_item_auto_start WHERE work_item_id = ?')
    .get(workItemId) as AutoStartRow | undefined;
}

export function writeAutoStartRow(db: DatabaseType, workItemId: string, autoStart: boolean, updatedAt: string): void {
  db.prepare(
    `INSERT INTO work_item_auto_start (work_item_id, auto_start, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(work_item_id) DO UPDATE SET auto_start = excluded.auto_start, updated_at = excluded.updated_at`,
  ).run(workItemId, autoStart ? 1 : 0, updatedAt);
}

/** Batch form for list payloads: the Todos among `workItemIds` that opted out of automatic starts, in ONE query for the
 *  whole page. A Todo with no row has the default (on), so only the "off" rows matter. */
export function autoStartOffSet(db: DatabaseType, workItemIds: string[]): Set<string> {
  if (workItemIds.length === 0) return new Set();
  const placeholders = workItemIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT work_item_id FROM work_item_auto_start WHERE auto_start = 0 AND work_item_id IN (${placeholders})`)
    .pluck()
    .all(...workItemIds) as string[];
  return new Set(rows);
}
