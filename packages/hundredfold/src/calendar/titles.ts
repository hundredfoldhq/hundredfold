import type { Database as DatabaseType } from "better-sqlite3";

/** The titles of the Todos among `ids` that exist. Whoever asks decides which of them its reader may be given. */
export function titlesOf(db: DatabaseType, ids: Iterable<string>): Map<string, string> {
  const rows = db.prepare("SELECT id, title FROM work_items WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...new Set(ids)])) as Array<{ id: string; title: string }>;
  return new Map(rows.map((row) => [row.id, row.title]));
}
