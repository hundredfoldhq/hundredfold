import type { Database as DatabaseType } from "better-sqlite3";
import type { Series, SweepContext } from "../series.js";
import { ownerTimeZone } from "../store.js";
import { localDate, MINUTE_MS } from "../time.js";
import { scheduleOwnerOf } from "../todo-schedule.js";
import { matchedDay, repeatDays, type RepeatDays } from "./pairs.js";
import { isSeriesId } from "./rows.js";
import { orderWorld, type World } from "./states.js";

/**
 * A later repeat's Todo has its matched earlier day made first, and no other day of it (research R4): otherwise a real Todo
 * would wait for a day that is only a preview. Such a day does not count towards a must-do's stack until its own time to be
 * made has come, and whether it was made early is written down with it, whatever becomes of the order.
 */

/** The first day whose own time to be made has not come is the one after this: what `materialise` owes ends here. */
const leadDay = ({ leadMin }: Pick<Series, "leadMin">, zone: string, now: number): string => localDate(now + leadMin * MINUTE_MS, zone);

const OPEN_SQL = `SELECT o.period_start AS date, e.todo_id IS NOT NULL AS early
  FROM calendar_occurrences o LEFT JOIN calendar_made_early e ON e.todo_id = o.todo_id
 WHERE o.series_id = ? AND o.closed_at IS NULL`;

/** The open Todos of a repeat that count towards its stack. */
export function stackedCount(db: DatabaseType, series: Series, zone: string, now: number): number {
  const lead = leadDay(series, zone, now);
  const open = db.prepare(OPEN_SQL).all(series.id) as Array<{ date: string; early: number }>;
  return open.filter(({ date, early }) => early === 0 || date <= lead).length;
}

/** Whether an open day that was made early still waits for its turn in the line. */
export const waitsItsTurn = (series: Pick<Series, "leadMin">, zone: string, now: number, date: string): boolean =>
  date > leadDay(series, zone, now);

/** How `series.ts` makes Todos, given to the rules here. */
export interface DayMaker {
  /** The days a repeat owes by now. */
  materialise(ctx: SweepContext, series: Series): number;
  /** One day's Todo; `madeFor` is the later Todo it is made early for. */
  make(ctx: SweepContext, series: Series, date: string, madeFor?: string): void;
}

interface Making {
  ctx: SweepContext;
  maker: DayMaker;
  world: World;
  /** Read again after a Todo is made. */
  days(seriesId: string): RepeatDays;
}

/** The repeats that wait for another, by the repeat: nothing else is read for a company with no order between repeats. */
function earlierOf(world: World, later: string): string[] {
  return world.edges
    .filter((edge) => edge.later === later && isSeriesId(edge.earlier) && world.stateOf(edge) === "counts")
    .map((edge) => edge.earlier);
}

const calendarOf = (series: Series): string => scheduleOwnerOf({ owner: series.owner }, { humanAssignee: null });

/** Make one day of an earlier repeat for `madeFor`, after what it owes itself and while its stack has room. */
function makeDayFor(making: Making, series: Series, date: string, madeFor: string): string | undefined {
  const { ctx, maker } = making;
  maker.materialise(ctx, series);
  const known = () => ctx.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND period_start = ?")
    .pluck().get(series.id, date) as string | undefined;
  const made = known();
  if (made !== undefined) return made;
  const zone = ownerTimeZone(ctx.db, series.owner, ctx.config);
  if (series.kind === "must_do" && stackedCount(ctx.db, series, zone, ctx.now) >= series.stackLimit) return undefined;
  // Owed by now and still not made: its stack has no room for it, or it is over.
  if (!waitsItsTurn(series, zone, ctx.now, date)) return undefined;
  maker.make(ctx, series, date, madeFor);
  return known();
}

/** The earlier days of one day of a later repeat, and theirs, up the chain. */
function makeFor(making: Making, later: string, day: { date: string; todoId: string }, seen: Set<string>): void {
  for (const id of earlierOf(making.world, later)) {
    const earlier = making.days(id);
    const date = matchedDay(making.days(later), earlier, day.date);
    if (date === undefined || seen.has(`${id}\n${date}`)) continue;
    seen.add(`${id}\n${date}`);
    const series = earlier.series;
    // Only on one person's calendar: another's day counts as open with no time until it is made (research R4).
    if (calendarOf(series) !== calendarOf(making.world.end(later)!.series!)) continue;
    const todoId = earlier.todoOn(date) ?? makeDayFor(making, series, date, day.todoId);
    if (todoId !== undefined) makeFor(making, id, { date, todoId }, seen);
  }
}

const ANY_PAIR_SQL = "SELECT 1 FROM calendar_orders WHERE later_id GLOB 'ser_*' AND earlier_id GLOB 'ser_*' LIMIT 1";

/** Make what the open Todos of `series` wait for and has no Todo yet: as the sweep makes them, and as an order is saved. */
export function makeEarlierDays(ctx: SweepContext, series: Series, maker: DayMaker): void {
  if (ctx.db.prepare(ANY_PAIR_SQL).get() === undefined) return;
  const world = orderWorld(ctx.db, ctx.now);
  if (earlierOf(world, series.id).length === 0) return;
  // Each asks the rows as they are, as a Todo made here is one of them.
  const making: Making = { ctx, maker, world, days: (id) => repeatDays(ctx, world.end(id)!.series!) };
  const open = ctx.db.prepare("SELECT period_start AS date, todo_id AS todoId FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL ORDER BY period_start")
    .all(series.id) as Array<{ date: string; todoId: string }>;
  const seen = new Set<string>();
  for (const day of open) makeFor(making, series.id, day, seen);
}
