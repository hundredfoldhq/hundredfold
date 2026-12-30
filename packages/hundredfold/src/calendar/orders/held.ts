import type { Database as DatabaseType } from "better-sqlite3";
import { scheduleOwnerOf } from "../todo-schedule.js";
import { isOpen, orderWorld, type World } from "./states.js";

/**
 * What waits for one that was cancelled, and asks a person to choose (research R8): worked out, never stored. A held repeat is
 * told once, on the repeat, and on no day of it.
 */

export interface Held {
  /** The held Todo, or the repeat's id. */
  todoId: string;
  seriesId?: string;
  /** The cancelled Todo it waits for. */
  earlier: string;
}

/** Only a cancelled earlier one holds anything, so nothing more is read while there is none. */
const ANY_SQL = `SELECT EXISTS (SELECT 1 FROM calendar_orders o JOIN work_items e ON e.id = o.earlier_id AND e.status = 'cancelled')
  OR EXISTS (SELECT 1 FROM work_item_relations r JOIN work_items e ON e.id = r.src_id AND e.status = 'cancelled' WHERE r.kind = 'blocks')`;

/** The later end as it is held on `owner`'s calendar, or nothing. */
function laterOf(world: World, owner: string, id: string): Pick<Held, "todoId" | "seriesId"> | undefined {
  const end = world.end(id);
  if (end?.series) {
    const calendar = scheduleOwnerOf({ owner: end.series.owner }, { humanAssignee: null });
    return calendar === owner && end.series.endedAt === null ? { todoId: id, seriesId: id } : undefined;
  }
  return end && isOpen(end) && end.todo!.calendar === owner ? { todoId: id } : undefined;
}

/** What is held on one calendar, once for each two ends. */
export function heldOn(db: DatabaseType, owner: string, now: number): Held[] {
  if (db.prepare(ANY_SQL).pluck().get() !== 1) return [];
  const world = orderWorld(db, now);
  const found = new Map<string, Held>();
  for (const edge of world.edges) {
    const later = world.stateOf(edge) === "held" ? laterOf(world, owner, edge.later) : undefined;
    if (later) found.set(`${edge.later}\n${edge.earlier}`, { ...later, earlier: edge.earlier });
  }
  return [...found.values()];
}

const FIRST_OPEN_SQL = "SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL ORDER BY period_start LIMIT 1";

/** The Todo that stands for each held one on somebody's desk: a repeat's earliest open day, once. */
export function heldTodoIds(db: DatabaseType, owner: string, now: number): string[] {
  const ids = heldOn(db, owner, now).map(({ todoId, seriesId }) =>
    (seriesId ? (db.prepare(FIRST_OPEN_SQL).pluck().get(seriesId) as string | undefined) : todoId));
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}
