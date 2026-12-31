import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../../shared/calendar-config.js";
import { isPlaced } from "../apply.js";
import { ownerIsActive } from "../owner-active.js";
import { seriesProblem } from "../series-access.js";
import { nextPeriodStart, runningPeriodStart, startsPeriod } from "../series-rule.js";
import { startsEmployee } from "../series-start.js";
import { periodEnd, type Series } from "../series.js";
import { ownerTimeZone, type CalendarConfigSource } from "../store.js";
import { addDays, dayNumber } from "../time.js";

/**
 * Matching the days of two repeats (FR-020, research R4): the later one's day `d` takes the latest day of the earlier one
 * that is on or before `d` and after the later one's day before `d`. Days are dates, each in its own repeat's zone, so a
 * clock change moves none of them.
 */

export interface PairsContext {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
}

/** The days a repeat has: those it made a Todo for, and those its rule still gives. */
export interface RepeatDays {
  series: Series;
  /** The zone its days are cut in, which is its calendar owner's. */
  zone: string;
  todoOn(date: string): string | undefined;
  onOrBefore(date: string): string | undefined;
  onOrAfter(date: string): string | undefined;
}

/** Whether a repeat makes Todos at all now: the sweep's own tests, so a day is never matched that it would not make. */
function makesTodos({ db, config }: PairsContext, series: Series): boolean {
  if (!calendarOn(config) || series.paused || series.endedAt !== null || startsEmployee(series.template)) return false;
  return isPlaced(db, series.owner, config) && ownerIsActive(db, series.owner) && seriesProblem(db, series) === undefined;
}

interface Rule {
  series: Series;
  /** A skippable day that is over and was never made is not made any more (FR-045). */
  over(date: string): boolean;
}

/** The latest day the rule still gives on or before `date`. One that is over has only older ones before it. */
function ruleBefore({ series, over }: Rule, date: string): string | undefined {
  const last = series.endsOn !== null && series.endsOn < date ? series.endsOn : date;
  const start = runningPeriodStart(series.rule, series.startsOn, last);
  if (start > last || start < series.owedFrom || !startsPeriod(series.rule, series.startsOn, start)) return undefined;
  return over(start) ? undefined : start;
}

/** The first day the rule still gives on or after `date`. */
function ruleAfter({ series, over }: Rule, date: string): string | undefined {
  let day: string | undefined = date < series.owedFrom ? series.owedFrom : date;
  if (!startsPeriod(series.rule, series.startsOn, day)) day = nextPeriodStart(series.rule, series.startsOn, day);
  while (day !== undefined && over(day)) day = nextPeriodStart(series.rule, series.startsOn, day);
  return day !== undefined && (series.endsOn === null || day <= series.endsOn) ? day : undefined;
}

const latest = (days: ReadonlyArray<string | undefined>): string | undefined => days.filter((day) => day !== undefined).sort().at(-1);
const earliest = (days: ReadonlyArray<string | undefined>): string | undefined => days.filter((day) => day !== undefined).sort()[0];

export function repeatDays(ctx: PairsContext, series: Series): RepeatDays {
  const rows = ctx.db.prepare("SELECT period_start, todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start")
    .raw().all(series.id) as Array<[string, string]>;
  const made = new Map(rows);
  const newestFirst = [...rows].reverse();
  const zone = ownerTimeZone(ctx.db, series.owner, ctx.config);
  const rule: Rule | undefined = makesTodos(ctx, series)
    ? { series, over: (date) => series.kind === "skippable" && periodEnd(series, zone, date).end <= ctx.now }
    : undefined;
  return {
    series,
    zone,
    todoOn: (date) => made.get(date),
    onOrBefore: (date) => latest([newestFirst.find(([day]) => day <= date)?.[0], rule && ruleBefore(rule, date)]),
    onOrAfter: (date) => earliest([rows.find(([day]) => day >= date)?.[0], rule && ruleAfter(rule, date)]),
  };
}

/** Where the later repeat has no day before `date`, the gap to its next one stands for the gap before. */
function dayBefore(later: RepeatDays, date: string): string {
  const before = later.onOrBefore(addDays(date, -1));
  if (before !== undefined) return before;
  const next = nextPeriodStart(later.series.rule, later.series.startsOn, date) ?? addDays(date, 1);
  return addDays(date, dayNumber(date) - dayNumber(next));
}

/** The earlier repeat's day that the later one's day `date` waits for, or undefined when it has no match. */
export function matchedDay(later: RepeatDays, earlier: RepeatDays, date: string): string | undefined {
  const found = earlier.onOrBefore(date);
  return found !== undefined && found > dayBefore(later, date) ? found : undefined;
}

/** The later repeat's day that waits for the earlier one's day `date`, or undefined when none does. */
export function waitingDay(later: RepeatDays, earlier: RepeatDays, date: string): string | undefined {
  const day = later.onOrAfter(date);
  return day !== undefined && matchedDay(later, earlier, day) === date ? day : undefined;
}
