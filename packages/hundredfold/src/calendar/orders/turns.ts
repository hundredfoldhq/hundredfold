import type { Database as DatabaseType } from "better-sqlite3";
import { readPlaces } from "./graph.js";
import { ownerReadsEndOf } from "./readers.js";
import { todoReader } from "./todos.js";
import { lastEndOn, membersOn, workOf } from "./work.js";

/**
 * Which earlier days have had their turn (FR-021, research R5). A block is let go once it ended unworked and its work has a new
 * place, so that its time has passed is written down before the blocks change, and never changed.
 */

const OPEN_EARLIER_SQL = `
  SELECT o.todo_id FROM calendar_occurrences o
    JOIN work_items w ON w.id = o.todo_id AND w.status NOT IN ('done', 'cancelled')
   WHERE o.series_id IN (SELECT earlier_id FROM calendar_orders)
     AND NOT EXISTS (SELECT 1 FROM calendar_turns t WHERE t.todo_id = o.todo_id)`;

/**
 * Write down each open earlier day of this calendar whose planned time here, its open sub-Todos' included, has all ended. A day on
 * another calendar has its turn there, whatever became of a sub-Todo that is on this one.
 */
export function recordTurns(db: DatabaseType, owner: string, now: number): void {
  const open = db.prepare(OPEN_EARLIER_SQL).pluck().all() as string[];
  if (open.length === 0) return;
  const parts = { todos: todoReader(db, now), places: readPlaces(db) };
  const reads = ownerReadsEndOf(db, owner);
  const write = db.prepare("INSERT OR IGNORE INTO calendar_turns (todo_id, ended_at) VALUES (?, ?)");
  parts.todos.load(open);
  for (const id of open) {
    if (parts.todos.get(id)?.calendar !== owner) continue;
    const ended = lastEndOn(db, owner, membersOn(workOf(parts, id), reads, owner));
    if (ended !== undefined && Date.parse(ended) <= now) write.run(id, ended);
  }
}
