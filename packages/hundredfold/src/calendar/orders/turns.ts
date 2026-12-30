import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Which earlier days have had their turn (FR-021, research R5). The placer lets a block go once it ended unworked and its work
 * has a new place, so that its time has passed is written down first, and never changed.
 */

const ENDED_SQL = `
  SELECT o.todo_id AS todoId, MAX(b."end") AS endedAt
    FROM calendar_work_blocks b
    JOIN calendar_occurrences o ON o.todo_id = b.todo_id
    JOIN work_items w ON w.id = o.todo_id AND w.status NOT IN ('done', 'cancelled')
   WHERE b.owner = ? AND o.series_id IN (SELECT earlier_id FROM calendar_orders)
     AND NOT EXISTS (SELECT 1 FROM calendar_turns t WHERE t.todo_id = o.todo_id)
   GROUP BY o.todo_id`;

/** Write down, before a placement, each open earlier day of this calendar whose planned time has all ended. */
export function recordTurns(db: DatabaseType, owner: string, now: number): void {
  const found = db.prepare(ENDED_SQL).all(owner) as Array<{ todoId: string; endedAt: string }>;
  const ended = found.filter(({ endedAt }) => Date.parse(endedAt) <= now);
  if (ended.length === 0) return;
  const write = db.prepare("INSERT OR IGNORE INTO calendar_turns (todo_id, ended_at) VALUES (?, ?)");
  for (const { todoId, endedAt } of ended) write.run(todoId, endedAt);
}
