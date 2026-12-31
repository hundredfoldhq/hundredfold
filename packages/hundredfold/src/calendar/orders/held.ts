import type { Database as DatabaseType } from "better-sqlite3";
import { scheduleOwnerOf } from "../todo-schedule.js";
import { isOpen, orderWorld, type World } from "./states.js";

/**
 * What waits for one that was cancelled, and asks a person to choose (research R8): worked out, never stored. A held repeat is
 * told once, on the repeat, and on no day of it.
 */

/**
 * A held Todo, or a held repeat: exactly one of the two ids, so that nothing takes a repeat for a Todo. `earlier` is the
 * cancelled Todo it waits for.
 */
export type Held = { earlier: string } & ({ todoId: string; seriesId?: never } | { seriesId: string; todoId?: never });

type Later = { todoId: string; seriesId?: never } | { seriesId: string; todoId?: never };

/**
 * Only a cancelled earlier one holds anything, and only what is still open, so nothing more is read while there is no such pair.
 * A later repeat has no Todo row, which counts as open here.
 */
const ANY_SQL = `SELECT EXISTS (SELECT 1 FROM calendar_orders o JOIN work_items e ON e.id = o.earlier_id AND e.status = 'cancelled'
    LEFT JOIN work_items l ON l.id = o.later_id WHERE l.id IS NULL OR l.status NOT IN ('done', 'cancelled'))
  OR EXISTS (SELECT 1 FROM work_item_relations r JOIN work_items e ON e.id = r.src_id AND e.status = 'cancelled'
    JOIN work_items l ON l.id = r.dst_id AND l.status NOT IN ('done', 'cancelled') WHERE r.kind = 'blocks')`;

/** The later end as it is held on `owner`'s calendar, or nothing. */
function laterOf(world: World, owner: string, id: string): Later | undefined {
  const end = world.end(id);
  if (end?.series) {
    const calendar = scheduleOwnerOf({ owner: end.series.owner }, { humanAssignee: null });
    return calendar === owner && end.series.endedAt === null ? { seriesId: id } : undefined;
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

/** By the Todo's own status too: an occurrence is marked closed by the sweep that follows, not as its Todo closes. */
const FIRST_OPEN_SQL = `SELECT o.todo_id FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id
  WHERE o.series_id = ? AND o.closed_at IS NULL AND w.status NOT IN ('done', 'cancelled') ORDER BY o.period_start LIMIT 1`;

/** The Todo that stands for each held one on somebody's desk: a repeat's earliest open day, once. */
export function heldTodoIds(db: DatabaseType, owner: string, now: number): string[] {
  const ids = heldOn(db, owner, now).map((held) =>
    (held.seriesId === undefined ? held.todoId : (db.prepare(FIRST_OPEN_SQL).pluck().get(held.seriesId) as string | undefined)));
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}
