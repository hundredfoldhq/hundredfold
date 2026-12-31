import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../shared/calendar-config.js";
import { isPlaced } from "./apply.js";
import { waitsItsTurn } from "./orders/early.js";
import { ownerIsActive } from "./owner-active.js";
import { ownerSettings } from "./runs/config.js";
import { seriesProblem } from "./series-access.js";
import { periodStarts, runningPeriodStart } from "./series-rule.js";
import { startsEmployee } from "./series-start.js";
import { grid, listSeries, periodEnd, type Series } from "./series.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { localDate, MINUTE_MS, zonedInstant } from "./time.js";

/**
 * What a repeating Todo's days to come look like before its Todo is made (call C65). Each occurrence becomes a Todo at
 * most `leadMin` before its period, so a daily repeat has its Todo for today and perhaps tomorrow and nothing after. A
 * preview is the occurrence the calendar expects to make: worked out when read from the series and its rows, never
 * stored, and not a Todo (no number, no block, no Done). The rules for which days are owed are the materialiser's own
 * (`series-rule.ts`, `series.ts`), so a preview and the Todo that replaces it agree on the day and the time.
 */

export interface SeriesPreview {
  seriesId: string;
  /** The period's first day, in the owner's zone. */
  date: string;
  /** A fixed time's instants, or null for one with no set time: it is a line on its day, not at an hour. */
  start: string | null;
  end: string | null;
  /**
   * Only on a repeat that starts its employee, which takes no time of the person's and so has no `start` and `end`: the instant
   * it starts, or null when it starts as its day begins. A view draws it as a line on its day.
   */
  startsAt?: string | null;
  title: string;
  /**
   * Set when the placer chose the time, for a repeat with no fixed time: at its preferred time where it has one. The occurrence
   * reserves it, and its Todo takes it when that is still free. One that has no room has no time, as before.
   */
  planned?: true;
  /** For the reply to decide who may be told the title. Never sent as it is. */
  board: string;
}

interface Known {
  /** The period starts that already have a Todo, skipped and closed ones included. */
  periods: Map<string, Set<string>>;
  /** Open occurrences by series, those that count towards its stack. */
  open: Map<string, number>;
  /** The open days made early whose own time has not come, by series: each takes its place in the line at its turn. */
  early: Map<string, Set<string>>;
}

function knownOf(db: DatabaseType, owner: string, zone: string, now: number): Known {
  const rows = db.prepare(
    // Open as its Todo is, which the row follows only once it is reconciled: a Todo just done leaves room at once.
    `SELECT o.series_id AS seriesId, o.period_start AS periodStart,
            COALESCE(w.status NOT IN ('done', 'cancelled'), 0) AS open,
            e.todo_id IS NOT NULL AS early, s.lead_min AS leadMin
       FROM calendar_occurrences o JOIN calendar_series s ON s.id = o.series_id LEFT JOIN work_items w ON w.id = o.todo_id
         LEFT JOIN calendar_made_early e ON e.todo_id = o.todo_id
      WHERE s.owner = ? AND s.ended_at IS NULL`,
  ).all(owner) as Array<{ seriesId: string; periodStart: string; open: number; early: number; leadMin: number }>;
  const periods = new Map<string, Set<string>>();
  const open = new Map<string, number>();
  const early = new Map<string, Set<string>>();
  const add = (into: Map<string, Set<string>>, id: string, date: string) => into.set(id, (into.get(id) ?? new Set<string>()).add(date));
  for (const row of rows) {
    add(periods, row.seriesId, row.periodStart);
    if (row.open !== 1) continue;
    if (row.early === 1 && waitsItsTurn(row, zone, now, row.periodStart)) add(early, row.seriesId, row.periodStart);
    else open.set(row.seriesId, (open.get(row.seriesId) ?? 0) + 1);
  }
  return { periods, open, early };
}

interface Reading {
  db: DatabaseType;
  zone: string;
  now: number;
  today: string;
  lastDate: string;
  estimateMin: number;
  known: Known;
}

/** The first period start that may still be owed: a skippable one is owed only while it is running or to come. */
function firstOwed(series: Series, today: string): string {
  const first = series.kind === "skippable" ? runningPeriodStart(series.rule, series.startsOn, today) : series.owedFrom;
  return first < series.owedFrom ? series.owedFrom : first;
}

/** How many more open occurrences a series has room for. */
const roomOf = (series: Series, known: Known): number =>
  series.kind === "must_do" ? series.stackLimit - (known.open.get(series.id) ?? 0) : Infinity;

/** One period still to be made, or nothing for a skippable one that is over: it is skipped when its successor is due (FR-045). */
function owedOn(series: Series, { today, zone, now }: Reading, date: string): { date: string; over: boolean } | undefined {
  // A period that begins after today cannot be over.
  const over = date <= today && periodEnd(series, zone, date).end <= now;
  return over && series.kind === "skippable" ? undefined : { date, over };
}

/**
 * The periods of a series that are owed and have no Todo, oldest first, the end of each given for those that could be over.
 * A must-do's open occurrences are held to its stack limit (FR-044): the periods it will make fill the room it has,
 * oldest first, and one that is over takes its place in the line without being a day to show.
 */
function unmade(series: Series, reading: Reading): Array<{ date: string; over: boolean }> {
  const { known, today } = reading;
  const made = known.periods.get(series.id);
  const early = known.early.get(series.id);
  let room = roomOf(series, known);
  const owed: Array<{ date: string; over: boolean }> = [];
  for (const date of periodStarts(series.rule, series.startsOn, firstOwed(series, today), reading.lastDate, series.endsOn)) {
    // A day made early takes its place in the line when its turn comes.
    if (early?.has(date)) room--;
    if (made?.has(date)) continue;
    if (owed.length >= room) break;
    const day = owedOn(series, reading, date);
    if (day) owed.push(day);
  }
  return owed;
}

function previewOf(series: Series, date: string, reading: Reading): SeriesPreview | undefined {
  const base = { seriesId: series.id, date, title: series.template.title, board: series.board };
  if (startsEmployee(series.template)) {
    const startsAt = series.fixedTime === null ? null : new Date(zonedInstant(date, series.fixedTime, reading.zone)).toISOString();
    // A start that has gone by is not one to come.
    return startsAt !== null && Date.parse(startsAt) <= reading.now ? undefined : { ...base, start: null, end: null, startsAt };
  }
  if (series.fixedTime === null) return { ...base, start: null, end: null };
  const start = zonedInstant(date, series.fixedTime, reading.zone);
  const end = start + grid(series.template.estimateMin ?? reading.estimateMin) * MINUTE_MS;
  // Time that has gone by is not one to come.
  return end > reading.now ? { ...base, start: new Date(start).toISOString(), end: new Date(end).toISOString() } : undefined;
}

/**
 * Whether a series makes Todos at all now: the sweep's own tests, so a preview is never shown for what it would not make.
 * What decides it is the owner, the board, the parent Todo and whom the Todos go to, so repeats alike in those are asked once.
 */
function makesOf(db: DatabaseType): (series: Series) => boolean {
  const asked = new Map<string, boolean>();
  return (series) => {
    if (series.paused || series.endedAt !== null) return false;
    const key = `${series.board}\n${series.parentId ?? ""}\n${series.template.assignee ?? ""}`;
    let makes = asked.get(key);
    if (makes === undefined) asked.set(key, makes = seriesProblem(db, series) === undefined);
    return makes;
  };
}

/** Where the placer put the work of each occurrence that has no fixed time, by `previewKey`. */
export type PlannedTimes = ReadonlyMap<string, ReadonlyArray<{ start: string; end: string }>>;

/** What names an occurrence that is not a Todo yet: its repeat and the first day of its period. */
export const previewKey = (seriesId: string, date: string): string => `${seriesId}:${date}`;

export interface PreviewQuery {
  db: DatabaseType;
  owner: string;
  config: CalendarConfigSource;
  now: number;
  /** The last day to show, in the owner's zone. */
  lastDate: string;
  /** Only those with a fixed time: what the placer reserves. */
  fixedOnly?: boolean;
  /** The time the placer gave occurrences with no fixed time: each is shown there, and one with none is a line on its day. */
  planned?: PlannedTimes | (() => PlannedTimes);
}

/** The repeats that could have a preview: a calendar that is off, or whose owner cannot be worked for, has none. */
function candidates({ db, owner, config, fixedOnly }: PreviewQuery): Series[] {
  if (!calendarOn(config) || !isPlaced(db, owner, config) || !ownerIsActive(db, owner)) return [];
  // What the placer keeps free is the time a repeat will take: one that starts its employee takes none.
  const holdsTime = (series: Series): boolean => series.fixedTime !== null && !startsEmployee(series.template);
  const live = listSeries(db, owner).filter((series) => !series.paused && (!fixedOnly || holdsTime(series)));
  return live.filter(makesOf(db));
}

/** A repeat the placer gives a time to: no fixed time of its own, and it takes time of the person's. */
export const takesPlacedTime = (series: Series): boolean => series.fixedTime === null && !startsEmployee(series.template);

interface Target { series: Series; date: string }

/** The occurrences of `owner`'s repeats still to come, to `lastDate`, in the order they are owed: those that have no Todo yet. */
function targetsOf(query: PreviewQuery): { targets: Target[]; reading: Reading } | undefined {
  const { db, owner, config, now, lastDate } = query;
  const series = candidates(query);
  if (series.length === 0) return undefined;
  const zone = ownerTimeZone(db, owner, config);
  const reading: Reading = {
    db, zone, now, today: localDate(now, zone), lastDate, estimateMin: ownerSettings(owner).defaultEstimateMin, known: knownOf(db, owner, zone, now),
  };
  const targets = series.flatMap((one) => unmade(one, reading)
    .filter(({ date, over }) => !over && date >= reading.today).map(({ date }) => ({ series: one, date })));
  return { targets, reading };
}

/** The occurrences with no fixed time that the placer is to give a time to: the day each is for, and its repeat. */
export function placedTargets(query: PreviewQuery): Target[] {
  return (targetsOf({ ...query, fixedOnly: false })?.targets ?? []).filter(({ series }) => takesPlacedTime(series));
}

/** A preview at the times the placer gave it, one for each block of its work; undefined where it gave none. */
function plannedOf(preview: SeriesPreview, planned: PlannedTimes | undefined): SeriesPreview[] | undefined {
  const spans = planned?.get(previewKey(preview.seriesId, preview.date));
  return spans && spans.length > 0 ? spans.map(({ start, end }) => ({ ...preview, start, end, planned: true })) : undefined;
}

/**
 * The previews of `owner`'s repeats from today to `lastDate`, in the order a view lists them: by day, then time, then series.
 */
export function seriesPreviews(query: PreviewQuery): SeriesPreview[] {
  const found = targetsOf(query);
  if (!found) return [];
  const { reading } = found;
  // Worked out when first wanted, as it reads the whole calendar: a read with nothing to place never asks.
  let times: PlannedTimes | undefined;
  const planned = (): PlannedTimes | undefined => (times ??= typeof query.planned === "function" ? query.planned() : query.planned);
  const previews = found.targets.flatMap(({ series, date }) => {
    const preview = previewOf(series, date, reading);
    if (!preview) return [];
    return (takesPlacedTime(series) ? plannedOf(preview, planned()) : undefined) ?? [preview];
  });
  return previews.sort((a, b) =>
    a.date.localeCompare(b.date) || (a.startsAt ?? a.start ?? "").localeCompare(b.startsAt ?? b.start ?? "") || a.seriesId.localeCompare(b.seriesId));
}

/** The days a read of `from` to `to` (instants, the end not included) covers in the owner's zone. */
export function previewDays(from: number, to: number, zone: string): { first: string; last: string } {
  return { first: localDate(from, zone), last: localDate(to - 1, zone) };
}
