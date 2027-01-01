import type { Database as DatabaseType } from "better-sqlite3";
import { recordText, writersNow, type TextWriters } from "../notes/human/authors.js";
import { calendarOn } from "../shared/calendar-config.js";
import { logger } from "../shared/logger.js";
import { writeAutoStartRow } from "../work-items/auto-start.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { fileOccurrence } from "../work-items/project-membership.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { createWorkItem, getWorkItem, type WorkItem } from "../work-items/store.js";
import { writeTodoPerson } from "../work-items/todo-people.js";
import { transition, TransitionError } from "../work-items/transitions.js";
import { actorSession } from "../work-items/origin.js";
import { isPlaced } from "./apply.js";
import { noteSeriesCause } from "./causes.js";
import { commitChangeSet, changeVersion, type ChangeAuthor, type ChangeSet } from "./changes.js";
import { actorOfChange, SERIES_ACTOR } from "./hooks/actor.js";
import { makeEarlierDays, stackedCount, type DayMaker } from "./orders/early.js";
import { bringBackBefore, settlePairs, type PairMoves, type SettleScope } from "./orders/skips.js";
import { ownerIsActive } from "./owner-active.js";
import { deleteBlock, listBlocks, newId, type WorkBlock } from "./placement-store.js";
import { armOccurrence, leaveOpen, occurrenceStart, rearmOccurrences, seriesArmer, startsEmployee, type OccurrenceStart, type Rearmed, type SeriesChange } from "./series-start.js";
import { ownerSettings } from "./runs/config.js";
import { hasOpenBelow, liveWorkOn } from "./series-live-work.js";
import { seriesProblem } from "./series-access.js";
import { seriesProjectProblem } from "./series-project.js";
import { SERIES_BOARD_SQL } from "./series-schema.js";
import { nextPeriodStart, periodStarts, runningPeriodStart, samePeriods, type SeriesRule } from "./series-rule.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { GRID_MIN, MINUTE_MS, addDays, localDate, startOfDay, zonedInstant } from "./time.js";
import { DEFAULT_FLEX_MIN } from "./preferred-time.js";
import { readScheduleFields, scheduleOwnerOf, writeScheduleFields, type DeadlineKind, type ScheduleFields } from "./todo-schedule.js";

/**
 * Repeating Todos (specs/013-todo-calendar, FR-040 to FR-048): a series is a template, a rule and a kind, and the
 * materialiser turns it into one ordinary Todo per period. An occurrence is an ordinary Todo: placing and repairing it
 * is the placer's work through its change sets, and nothing here writes a block.
 *
 * Materialising is idempotent: `calendar_occurrences` is keyed on (series, period), and the Todo is made in the same
 * transaction as its row, so a restart, a missed day or two sweeps in a row can never make a period twice.
 */

export type SeriesKind = "must_do" | "skippable";
export type OccurrenceOutcome = "done" | "skipped" | "skipped_by_person";

/** What each occurrence is made from. The estimate is the owner's configured default when none is given (FR-013). */
export interface SeriesTemplate {
  title: string;
  body?: string | null;
  /** 0 to 3, as a Todo's. */
  priority?: number;
  /** The agent slot; the operator's to set. */
  assignee?: string | null;
  estimateMin?: number | null;
  deadlineKind?: DeadlineKind;
  minChunkMin?: number | null;
  noChunks?: boolean;
  scheduleId?: string | null;
  dailyCapMin?: number | null;
  /** `HH:MM` each occurrence is aimed at, and how far it may move (preferred-time.ts). Never with the series' fixed time. */
  preferredTime?: string | null;
  preferredFlexMin?: number | null;
  /**
   * Start the assignee on each Todo (call C89), at its set time or as its day begins. Takes `assignee`, and takes no time on the
   * calendar: such a Todo has no block and is not auto-scheduled.
   */
  autoStart?: boolean;
  /** The project each Todo is filed in (series-project.ts). Set by a ref in `board`, never by a client, and left out of replies. */
  projectId?: string;
}

export interface Series {
  id: string;
  owner: string;
  /**
   * The department occurrences are made on; the series never moves to another one by itself. With a parent it is the parent's
   * board as it is now: a parent moved to another board takes the repeat with it.
   */
  board: string;
  /** The Todo each occurrence is made under, on its board; null for a repeat whose Todos are made on the board itself. */
  parentId: string | null;
  template: SeriesTemplate;
  rule: SeriesRule;
  /** `HH:MM` in the owner's zone: an occurrence is then a fixed-time Todo. */
  fixedTime: string | null;
  kind: SeriesKind;
  stackLimit: number;
  /** Occurrences are made this long before their period starts. */
  leadMin: number;
  startsOn: string;
  /** The last date a period may start (FR-048). */
  endsOn: string | null;
  /** The earliest period start the series can still owe: what was over before it was made, changed or resumed is not. */
  owedFrom: string;
  paused: boolean;
  /** A deleted series: it makes nothing more, and its open occurrences stay. */
  endedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Twelve hours: an occurrence is on the board before its day starts, and is placed within the period. */
export const DEFAULT_LEAD_MIN = 720;
export const MAX_LEAD_MIN = 14 * 24 * 60;
export const MAX_STACK_LIMIT = 100;
/** The longest a series' start may lie in the past, so a rule is never walked from the far past. */
export const MAX_START_AGE_DAYS = 366;

export { SERIES_ACTOR };
export const SERIES_AUTHOR: ChangeAuthor = { actor: SERIES_ACTOR, source: "api" };

const SELECT = `SELECT id, owner, ${SERIES_BOARD_SQL} AS board, (SELECT parent_id FROM calendar_series_parents WHERE series_id = calendar_series.id) AS parentId,
  template, rule, fixed_time AS fixedTime, kind, stack_limit AS stackLimit,
  lead_min AS leadMin, starts_on AS startsOn, ends_on AS endsOn, owed_from AS owedFrom, paused, ended_at AS endedAt, created_by AS createdBy,
  created_at AS createdAt, updated_at AS updatedAt FROM calendar_series`;

type SeriesRow = Omit<Series, "template" | "rule" | "paused"> & { template: string; rule: string; paused: number };

const seriesOf = (row: SeriesRow): Series =>
  ({ ...row, template: JSON.parse(row.template) as SeriesTemplate, rule: JSON.parse(row.rule) as SeriesRule, paused: row.paused === 1 });

export function readSeries(db: DatabaseType, id: string): Series | undefined {
  const row = db.prepare(`${SELECT} WHERE id = ?`).get(id) as SeriesRow | undefined;
  return row && seriesOf(row);
}

/** The owner's series, deleted ones left out. */
export function listSeries(db: DatabaseType, owner: string): Series[] {
  return (db.prepare(`${SELECT} WHERE owner = ? AND ended_at IS NULL ORDER BY created_at, id`).all(owner) as SeriesRow[]).map(seriesOf);
}

/** The owner's series that make their Todos under a Todo, deleted ones left out. */
export function listSeriesUnder(db: DatabaseType, owner: string, parentId: string): Series[] {
  return (db.prepare(`${SELECT} WHERE owner = ? AND ended_at IS NULL AND id IN (SELECT series_id FROM calendar_series_parents WHERE parent_id = ?) ORDER BY created_at, id`)
    .all(owner, parentId) as SeriesRow[]).map(seriesOf);
}

function activeSeries(db: DatabaseType): Series[] {
  return (db.prepare(`${SELECT} WHERE ended_at IS NULL ORDER BY created_at, id`).all() as SeriesRow[]).map(seriesOf);
}

/** Every series that is not deleted, of every calendar: for a list that decides for itself who may read each. */
export const listStartingSeries = activeSeries;

/** What a change row keeps of a series: all its editable fields. */
const image = (series: Series) => ({
  board: series.board, parentId: series.parentId, template: series.template, rule: series.rule, fixedTime: series.fixedTime, kind: series.kind,
  stackLimit: series.stackLimit, leadMin: series.leadMin, startsOn: series.startsOn, endsOn: series.endsOn,
  paused: series.paused, ended: series.endedAt !== null,
});

/** What of a repeating Todo becomes the words of each Todo it makes. */
export const seriesText = ({ template }: Series) => [template.title, template.body];

/** Add a series, or write it over the one with its id; returns the new version. */
export function writeSeries(db: DatabaseType, set: ChangeSet, series: Series, writers?: TextWriters): number {
  const before = readSeries(db, series.id);
  db.prepare(
    `INSERT INTO calendar_series (id, owner, board, template, rule, fixed_time, kind, stack_limit, lead_min, starts_on, ends_on,
       owed_from, paused, ended_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET board = excluded.board, template = excluded.template, rule = excluded.rule,
       fixed_time = excluded.fixed_time, kind = excluded.kind, stack_limit = excluded.stack_limit,
       lead_min = excluded.lead_min, starts_on = excluded.starts_on, ends_on = excluded.ends_on, owed_from = excluded.owed_from,
       paused = excluded.paused, ended_at = excluded.ended_at, updated_at = excluded.updated_at`,
  ).run(series.id, series.owner, series.board, JSON.stringify(series.template), JSON.stringify(series.rule), series.fixedTime,
    series.kind, series.stackLimit, series.leadMin, series.startsOn, series.endsOn, series.owedFrom, Number(series.paused), series.endedAt,
    series.createdBy, series.createdAt, set.at);
  recordText(db, { kind: "series", ref: series.id }, before ? seriesText(before) : null, seriesText(series), writers);
  if (series.parentId === null) db.prepare("DELETE FROM calendar_series_parents WHERE series_id = ?").run(series.id);
  else db.prepare("INSERT OR REPLACE INTO calendar_series_parents (series_id, parent_id) VALUES (?, ?)").run(series.id, series.parentId);
  noteSeriesCause(db, series.id, series.owner, actorOfChange(set.actor, { sessionId: set.sessionId, owner: series.owner }));
  return set.record("series", series.id, before ? image(before) : null, image({ ...series, updatedAt: set.at }));
}

export const newSeriesId = (): string => newId("ser");

/* ── Occurrences ────────────────────────────────────────────────────────────── */

export interface Occurrence {
  seriesId: string;
  periodStart: string;
  todoId: string;
  dueAt: string;
  /** The series' kind when it was made: changing the series changes only what is not yet made (FR-047). */
  kind: SeriesKind;
  outcome: OccurrenceOutcome | null;
  closedAt: string | null;
  /** Somebody opened it again after it was closed: the calendar then never skips it by itself. */
  reopenedAt: string | null;
}

const OCCURRENCE_SELECT = `SELECT series_id AS seriesId, period_start AS periodStart, todo_id AS todoId, due_at AS dueAt,
  kind, outcome, closed_at AS closedAt, reopened_at AS reopenedAt FROM calendar_occurrences`;

export function occurrenceOfTodo(db: DatabaseType, todoId: string): Occurrence | undefined {
  return db.prepare(`${OCCURRENCE_SELECT} WHERE todo_id = ?`).get(todoId) as Occurrence | undefined;
}

const openOccurrences = (db: DatabaseType, seriesId: string): Occurrence[] =>
  db.prepare(`${OCCURRENCE_SELECT} WHERE series_id = ? AND closed_at IS NULL ORDER BY period_start`).all(seriesId) as Occurrence[];

/* ── Periods ────────────────────────────────────────────────────────────────── */

/** When a period ends: the day before the next one starts, and that one's first moment in the owner's zone, never 24 hours on. */
export function periodEnd(series: Series, zone: string, date: string): Pick<Owed, "lastDay" | "end"> {
  const next = nextPeriodStart(series.rule, series.startsOn, date) ?? addDays(date, 1);
  return { lastDay: addDays(next, -1), end: startOfDay(next, zone) };
}

/** A series that was over, given a later end date or none: it starts again as a resumed one does. */
const extendedAfterEnd = (before: Series, next: Series, today: string): boolean =>
  before.endsOn !== null && before.endsOn < today && (next.endsOn === null || next.endsOn > before.endsOn);

/**
 * The first period a changed series can owe (FR-047, FR-048). New periods or a new kind count from today, so a change
 * never makes Todos for days already gone; a series that has made nothing yet counts as just made. A resumed series, one
 * whose end date was past and is moved on, or one changed so that what stopped it no longer does (moved off an archived
 * board), starts with the period now running: those that passed are not made.
 */
export function owedFromAfter(db: DatabaseType, before: Series, next: Series, today: string): string {
  const running = runningPeriodStart(next.rule, next.startsOn, today);
  if (before.kind !== next.kind || !samePeriods(before, next)) {
    const made = db.prepare("SELECT 1 FROM calendar_occurrences WHERE series_id = ? LIMIT 1").get(next.id) !== undefined;
    return made ? today : running;
  }
  const freed = seriesProblem(db, before) !== undefined && seriesProblem(db, next) === undefined;
  const resumed = (before.paused && !next.paused) || freed || extendedAfterEnd(before, next, today);
  return resumed && running > before.owedFrom ? running : before.owedFrom;
}

export interface Owed {
  date: string;
  /** The period's last day: the Todo's deadline, as the whole day it is. */
  lastDay: string;
  /** The instant that day ends, and the period with it. */
  end: number;
}

/**
 * The periods that have a right to an occurrence and have none, oldest first. A period before
 * `owedFrom` is not owed. A skippable period that is over is not either: its successor is due, which is when it would be skipped,
 * so making it only to close it again would fill the board with what nobody will ever see (FR-045).
 */
function owedPeriods(db: DatabaseType, series: Series, zone: string, now: number): Owed[] {
  const lead = localDate(now + series.leadMin * MINUTE_MS, zone);
  const known = new Set(db.prepare("SELECT period_start FROM calendar_occurrences WHERE series_id = ?").pluck().all(series.id) as string[]);
  const owed: Owed[] = [];
  for (const date of periodStarts(series.rule, series.startsOn, series.owedFrom, lead, series.endsOn)) {
    if (known.has(date)) continue;
    const period = periodEnd(series, zone, date);
    if (series.kind === "skippable" && period.end <= now) continue;
    owed.push({ date, ...period });
  }
  return owed;
}

/* ── Materialising ──────────────────────────────────────────────────────────── */

export interface SweepContext {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  /** This sweep follows a save of the series, which starts nobody at that moment: a start that has come is left open (`leaveOpen`). */
  afterSave?: boolean;
}

/** A whole day as a Todo's dates keep it (precision.ts). */
export const wholeDay = (date: string): string => `${date}T00:00:00.000Z`;

export const grid = (minutes: number): number => Math.ceil(minutes / GRID_MIN) * GRID_MIN;

/** The preferred time a series gives its Todo: none beside a fixed time, nor for one that starts its employee and takes no time on the calendar. */
function preferredGiven({ template }: Series, none: boolean): Pick<ScheduleFields, "preferredTime" | "preferredFlexMin"> {
  if (none || !template.preferredTime) return { preferredTime: null, preferredFlexMin: null };
  return { preferredTime: template.preferredTime, preferredFlexMin: template.preferredFlexMin ?? DEFAULT_FLEX_MIN };
}

function fieldsOf(series: Series, zone: string, date: string, estimate: { min: number; kind: "confirmed" | "default" }): ScheduleFields {
  const { template } = series;
  // One that starts its employee takes none of the person's time: its time is the start's, and it is a line on its day.
  const starts = startsEmployee(template);
  const fixed = series.fixedTime !== null && !starts;
  const base: ScheduleFields = {
    owner: series.owner,
    estimateMin: estimate.min,
    estimateKind: estimate.kind,
    progressMin: 0,
    autoSchedule: !fixed && !starts,
    minChunkMin: template.minChunkMin ?? null,
    noChunks: template.noChunks ?? false,
    scheduleId: template.scheduleId ?? null,
    deadlineKind: template.deadlineKind ?? "soft",
    fixedStart: null,
    fixedDurationMin: null,
    seriesId: series.id,
    dailyCapMin: template.dailyCapMin ?? null,
    ...preferredGiven(series, fixed || starts),
  };
  if (!fixed) return base;
  return { ...base, fixedStart: new Date(zonedInstant(date, series.fixedTime!, zone)).toISOString(), fixedDurationMin: grid(estimate.min) };
}

/** Arm a Todo just made for its employee's start: a save starts nobody at that moment, so a start that has come is left open. */
function armStart(ctx: SweepContext, series: Series, todoId: string, start: OccurrenceStart): void {
  if (!startsEmployee(series.template) || !start.startAt) return;
  if (ctx.afterSave && Date.parse(start.startAt) <= ctx.now) leaveOpen(todoId, seriesArmer(series.id), start.startAt);
  else armOccurrence(ctx.db, series.id, todoId, start.startAt, ctx.now);
}

/** One occurrence: its Todo, its scheduling fields and its row, in one change set. `madeFor` is the later Todo it is made early for. */
function createOccurrence(ctx: SweepContext, series: Series, zone: string, owed: Owed, madeFor?: string): string {
  const { db } = ctx;
  const { template } = series;
  const settings = ownerSettings(series.owner);
  const estimate = template.estimateMin ? { min: template.estimateMin, kind: "confirmed" as const } : { min: settings.defaultEstimateMin, kind: "default" as const };
  const member = memberIdOf(series.owner) !== undefined;
  const start = occurrenceStart(series, zone, owed.date);
  return commitChangeSet(db, series.owner, SERIES_AUTHOR, (set) => {
    // Under its parent when it has one: the Todo takes the parent's department, and so is on the parent's board.
    const item = createWorkItem({
      title: template.title,
      body: template.body ?? null,
      ...(series.parentId ? { parentId: series.parentId } : { department: series.board }),
      ...(template.assignee ? { assignee: template.assignee } : {}),
      createdBy: member ? series.owner : "operator",
      ...(member ? { createdOnBoard: series.board } : {}),
      dueAt: wholeDay(owed.lastDay),
      dueDateOnly: true,
      // Placed within its period, never before it. A fixed time is at its own time, whatever the period. One that starts its
      // employee starts at that time, or as its day begins: the same dispatch-for-later a person arms by hand.
      ...(start.startAt ? { startAt: start.startAt, startDateOnly: start.dateOnly } : {}),
      ...(template.priority !== undefined ? { priority: template.priority } : {}),
      // A connector's Todo is read by no standing of its own: the owner is on it through its person and board.
      source: "connector",
      sourceRef: `calendar-series:${series.id}:${owed.date}`,
      sprint: null,
    }, { writers: writersNow(db, { kind: "series", ref: series.id }, seriesText(series)) });
    // Never started by the board walk: an occurrence is work for its owner's calendar.
    writeAutoStartRow(db, item.id, false, item.createdAt);
    fileOccurrence({ id: item.id, projectId: template.projectId, actor: SERIES_ACTOR });
    if (member) writeTodoPerson(db, item.id, series.owner, SERIES_ACTOR, item.createdAt);
    const fields = fieldsOf(series, zone, owed.date, estimate);
    writeScheduleFields(db, item.id, fields, set.at);
    armStart(ctx, series, item.id, start);
    db.prepare("INSERT INTO calendar_occurrences (series_id, period_start, todo_id, due_at, kind) VALUES (?, ?, ?, ?, ?)")
      .run(series.id, owed.date, item.id, new Date(owed.end).toISOString(), series.kind);
    if (madeFor) db.prepare("INSERT INTO calendar_made_early (todo_id, made_for) VALUES (?, ?)").run(item.id, madeFor);
    set.record("todo_schedule", item.id, null, { seriesId: series.id, autoSchedule: fields.autoSchedule, fixedStart: fields.fixedStart });
    set.record("series", series.id, null, { occurrence: owed.date, todoId: item.id }, `Repeating Todo made for ${owed.date}`);
    return item.id;
  });
}

/**
 * Make the occurrences a series owes (FR-041): every period that has begun, or begins within its lead time, and has none.
 * A must-do series makes them oldest first until its open occurrences are at its stack limit (FR-044). The rest wait for
 * the stack to shrink, unless the owner changes the series' periods or kind or pauses and resumes it, which gives them up
 * (`owedFromAfter`). A paused or ended series, or one with a problem, makes none.
 */
export function materialise(ctx: SweepContext, series: Series): number {
  if (series.paused || series.endedAt !== null || seriesProblem(ctx.db, series)) return 0;
  const zone = ownerTimeZone(ctx.db, series.owner, ctx.config);
  let open = stackedCount(ctx.db, series, zone, ctx.now);
  let made = 0;
  for (const owed of owedPeriods(ctx.db, series, zone, ctx.now)) {
    if (series.kind === "must_do" && open >= series.stackLimit) break;
    createOccurrence(ctx, series, zone, owed);
    open++;
    made++;
  }
  return made;
}

/** What the orders between repeats make Todos with. */
const DAY_MAKER: DayMaker = {
  materialise,
  make(ctx, series, date, madeFor) {
    const zone = ownerTimeZone(ctx.db, series.owner, ctx.config);
    createOccurrence(ctx, series, zone, { date, ...periodEnd(series, zone, date) }, madeFor);
  },
};

/* ── Closing ────────────────────────────────────────────────────────────────── */

function closeRow(db: DatabaseType, todoId: string, outcome: OccurrenceOutcome | null, at: string): void {
  db.prepare("UPDATE calendar_occurrences SET outcome = COALESCE(outcome, ?), closed_at = COALESCE(closed_at, ?) WHERE todo_id = ?")
    .run(outcome, at, todoId);
}

/**
 * Record how the open occurrences of every series ended when somebody closed their Todo: done, or cancelled by hand.
 * One opened again is open in its series too, and stays so until a person closes it.
 * The Todo is the truth; the occurrence row follows it, so the stack count is right whoever closed the Todo and however.
 */
export function reconcileOccurrences(db: DatabaseType, now: number, seriesId?: string): number {
  const rows = db.prepare(
    `SELECT o.todo_id AS todoId, w.status AS status, w.closed_at AS closedAt
       FROM calendar_occurrences o LEFT JOIN work_items w ON w.id = o.todo_id
      WHERE o.closed_at IS NULL AND (w.id IS NULL OR w.status IN ('done', 'cancelled'))${seriesId ? " AND o.series_id = @seriesId" : ""}`,
  ).all(seriesId ? { seriesId } : {}) as Array<{ todoId: string; status: string | null; closedAt: string | null }>;
  for (const row of rows) {
    const at = row.closedAt ?? new Date(now).toISOString();
    closeRow(db, row.todoId, row.status === "done" ? "done" : row.status === "cancelled" ? "skipped_by_person" : null, at);
  }
  return rows.length + reopenRows(db, now, seriesId);
}

/** Open again every occurrence whose Todo was opened again after it closed. */
function reopenRows(db: DatabaseType, now: number, seriesId: string | undefined): number {
  return db.prepare(
    `UPDATE calendar_occurrences SET closed_at = NULL, outcome = NULL, reopened_at = @at
      WHERE closed_at IS NOT NULL${seriesId ? " AND series_id = @seriesId" : ""}
        AND EXISTS (SELECT 1 FROM work_items w WHERE w.id = todo_id AND w.status NOT IN ('done', 'cancelled'))`,
  ).run({ at: new Date(now).toISOString(), ...(seriesId ? { seriesId } : {}) }).changes;
}

/**
 * Why the calendar closed an occurrence: it was skipped, or its series was deleted and its open Todos closed along. It is
 * on the Todo's status change (`true`) and on the calendar's record (the Todo's id), and decides who may open it again
 * (call C40).
 */
export type ClosingMark = "skipped" | "closedWithSeries";

interface Closing {
  mark: ClosingMark;
  outcome: OccurrenceOutcome;
  actor: string;
  reason?: string;
  /** Skipped because this earlier one was (orders/skips.ts), with what its event says of who did that. */
  skippedFor?: string;
  detail?: Record<string, string>;
}

/** Close an open occurrence's Todo as cancelled, and record why. False when its Todo cannot be cancelled. */
function cancelOccurrence(db: DatabaseType, set: ChangeSet, occurrence: Occurrence, how: Closing): boolean {
  const { mark, outcome, actor, reason, skippedFor } = how;
  try {
    transition(occurrence.todoId, "cancelled", actor, {
      ...(skippedFor !== undefined ? { skippedFor } : {}),
      detail: { reason: reason ?? "A repeating Todo's occurrence was skipped", [mark]: true, ...actorSession(set.sessionId), ...how.detail },
    });
  } catch (error) {
    if (!(error instanceof TransitionError)) throw error;
    if (error.code !== "not-found") {
      logger.warn(`[calendar] could not skip occurrence ${occurrence.todoId}: ${error.message}`);
      return false;
    }
  }
  closeRow(db, occurrence.todoId, outcome, set.at);
  // With the board the Todo is on, which says who may be told of it.
  const item = getWorkItem(occurrence.todoId);
  const board = (item && boardOfTodo(item)) ?? readSeries(db, occurrence.seriesId)?.board;
  set.record("series", occurrence.seriesId, null, { board, [mark]: occurrence.todoId, outcome }, reason);
  return true;
}

/** How the orders between repeats skip a day, given to the rules in orders/skips.ts. */
const PAIR_MOVES: PairMoves = {
  reconcile: (db, now, seriesId) => void reconcileOccurrences(db, now, seriesId),
  skip: (db, set, occurrence, how) => cancelOccurrence(db, set, occurrence, { mark: "skipped", ...how }),
};

/** Skip, or bring back, the later days of pairs (orders/skips.ts). A failure here leaves the sweep's own work standing. */
function settlePairsQuietly(ctx: SweepContext, scope?: SettleScope): number {
  try {
    return settlePairs(ctx, PAIR_MOVES, scope).skipped;
  } catch (error) {
    logger.warn(`[calendar] the skipping of pairs failed: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

/**
 * Skippable: an open occurrence whose period is over, its successor being due, is closed as skipped (FR-045, research R10).
 * One somebody opened again is theirs to close. Must-do: nothing is closed. Which it is was settled when it was made.
 * One being worked on or in review, or with open sub-Todos, stays open and overdue until that is over (call C39). A paused series closes nothing either, its open occurrences staying as they are (FR-048).
 */
export function skipSuperseded(ctx: SweepContext, series: Series): number {
  if (series.paused || series.endedAt !== null) return 0;
  const over = openOccurrences(ctx.db, series.id).filter((occurrence) => occurrence.kind === "skippable" && occurrence.reopenedAt === null && Date.parse(occurrence.dueAt) <= ctx.now);
  const due = over.filter(({ todoId }) => liveWorkOn(ctx.db, todoId) === undefined && !hasOpenBelow(ctx.db, todoId));
  if (due.length === 0) return 0;
  return commitChangeSet(ctx.db, series.owner, SERIES_AUTHOR, (set) =>
    due.filter((occurrence) => cancelOccurrence(ctx.db, set, occurrence, { mark: "skipped", outcome: "skipped", actor: SERIES_ACTOR, reason: "The next one was due" })).length);
}

export type SkipRefusal = "not_an_occurrence" | "not_open" | "open_sub_todos";

/**
 * Skip an occurrence by hand (FR-046). A must-do occurrence skipped by hand is recorded as skipped by that person; a
 * skippable one as skipped, as the calendar would have closed it.
 */
export function skipByHand(db: DatabaseType, author: ChangeAuthor, todoId: string): { ok: true; occurrence: Occurrence; version: number } | { ok: false; refusal: SkipRefusal } {
  const occurrence = occurrenceOfTodo(db, todoId);
  const series = occurrence && readSeries(db, occurrence.seriesId);
  if (!occurrence || !series) return { ok: false, refusal: "not_an_occurrence" };
  reconcileOccurrences(db, Date.now(), series.id);
  if (occurrenceOfTodo(db, todoId)?.closedAt) return { ok: false, refusal: "not_open" };
  if (hasOpenBelow(db, todoId)) return { ok: false, refusal: "open_sub_todos" };
  const outcome: OccurrenceOutcome = occurrence.kind === "must_do" ? "skipped_by_person" : "skipped";
  const done = commitChangeSet(db, series.owner, author, (set) =>
    cancelOccurrence(db, set, occurrence, { mark: "skipped", outcome, actor: author.actor, reason: author.reason ?? undefined }) ? changeVersion(db, "series", series.id) : undefined);
  if (done === undefined) return { ok: false, refusal: "not_open" };
  return { ok: true, occurrence: occurrenceOfTodo(db, todoId)!, version: done };
}

/**
 * Delete a series: it makes nothing more and its open occurrences stay, or with `mayClose` are closed with it where
 * that allows (edge cases). `left` is how many stay open.
 */
export function endSeries(db: DatabaseType, author: ChangeAuthor, series: Series, mayClose?: (todoId: string) => boolean): { closed: number; left: number; version: number } {
  return commitChangeSet(db, series.owner, author, (set) => {
    reconcileOccurrences(db, Date.now(), series.id);
    const open = openOccurrences(db, series.id);
    const closed = open.filter((occurrence) => mayClose?.(occurrence.todoId) === true && cancelOccurrence(db, set, occurrence, { mark: "closedWithSeries", outcome: "skipped_by_person", actor: author.actor, reason: author.reason ?? "The repeating Todo was deleted" })).length;
    const ended = { ...series, endedAt: set.at };
    const version = writeSeries(db, set, ended);
    // A series that is over starts nobody: what it armed on the Todos that stay open is taken back.
    rearmOccurrences(db, { before: series, after: ended, zone: () => "UTC", now: Date.now(), schedule: () => false }, openOccurrences(db, series.id));
    return { closed, left: open.length - closed, version };
  });
}

type GivenSchedule = Pick<ScheduleFields, "autoSchedule" | "fixedStart" | "fixedDurationMin" | "preferredTime" | "preferredFlexMin">;
const SCHEDULE_GIVEN = ["autoSchedule", "fixedStart", "fixedDurationMin", "preferredTime", "preferredFlexMin"] as const;

/** What a series gives the Todo of the period that begins on `date`: its own time, or none (an employee started takes none). */
function givenSchedule(series: Series, zone: string, date: string, estimateMin: number): GivenSchedule {
  const { autoSchedule, fixedStart, fixedDurationMin, preferredTime, preferredFlexMin } = fieldsOf(series, zone, date, { min: estimateMin, kind: "default" });
  return { autoSchedule, fixedStart, fixedDurationMin, preferredTime, preferredFlexMin };
}

/** A block a person placed or pinned, which only a person moves. */
const handPlaced = (block: WorkBlock): boolean => block.source === "person" || (block.pinned && block.source !== "fixed");

/**
 * The switch that starts an employee turned on or off: the Todos already made take the series' time as it now gives it (call C89, no
 * block and no auto-schedule while it starts), or give it back, through the write that turns Auto-schedule off and on, so its unpinned
 * blocks go with it and come back with the placer. Only while the fields are still what the series gave, and while nobody has placed or
 * pinned a block of it: those are theirs. True when it changed any.
 */
function followSchedule(ctx: SweepContext, { before, after, zone: zoneOf }: SeriesChange, item: WorkItem, date: string): boolean {
  const { db } = ctx;
  const zone = zoneOf();
  const current = readScheduleFields(db, item.id);
  const estimate = current.estimateMin ?? ownerSettings(after.owner).defaultEstimateMin;
  const was = givenSchedule(before, zone, date, estimate);
  const next = givenSchedule(after, zone, date, estimate);
  const given = (fields: GivenSchedule) => SCHEDULE_GIVEN.every((key) => fields[key] === current[key]);
  if (!given(was) || SCHEDULE_GIVEN.every((key) => was[key] === next[key])) return false;
  const upcoming = listBlocks(db, scheduleOwnerOf(current, item)).filter((block) => block.todoId === item.id && Date.parse(block.start) > ctx.now);
  if (upcoming.some(handPlaced)) return false;
  const taken = current.autoSchedule && !next.autoSchedule ? upcoming.filter((block) => block.source === "placer") : [];
  commitChangeSet(db, after.owner, SERIES_AUTHOR, (set) => {
    writeScheduleFields(db, item.id, { ...current, ...next }, set.at);
    set.record("todo_schedule", item.id, Object.fromEntries(SCHEDULE_GIVEN.map((key) => [key, current[key]])), next, "The repeating Todo's start of its agent changed");
    for (const block of taken) deleteBlock(db, set, block, "Auto-schedule turned off by its repeating Todo");
  });
  return true;
}

/**
 * A series was saved: the Todos it made that have not been started follow it (`rearmOccurrences`). Done after the change is
 * committed and before the sweep makes what is newly owed, which are armed as they are made (a save starts nothing at that moment:
 * the sweep after it is given `afterSave`).
 */
export function rearmAfterChange(ctx: SweepContext, before: Series, after: Series): Rearmed {
  const { db } = ctx;
  reconcileOccurrences(db, ctx.now, after.id);
  const zone = () => ownerTimeZone(db, after.owner, ctx.config);
  const change: SeriesChange = { before, after, zone, now: ctx.now, schedule: (item, date) => followSchedule(ctx, change, item, date) };
  return db.transaction(() => rearmOccurrences(db, change, openOccurrences(db, after.id))).immediate();
}

/* ── The sweep ──────────────────────────────────────────────────────────────── */

export interface SweepResult {
  made: number;
  skipped: number;
}

/**
 * One pass over every series, for what only time changes (a period starting, a successor falling due) and for what
 * happened while the gateway was down. It does nothing while the calendar is off, here or for the owner: nothing is made
 * or closed, and a calendar turned back on is brought up to date by the same rules as any other (stack limit,
 * skippable periods left unmade), never by a flood of every period it missed.
 */
export function sweepSeries(db: DatabaseType, config: CalendarConfigSource, now: number): SweepResult {
  const result: SweepResult = { made: 0, skipped: 0 };
  if (!calendarOn(config)) return result;
  reconcileOccurrences(db, now);
  const ctx: SweepContext = { db, config, now };
  for (const series of activeSeries(db)) {
    const swept = sweepOne(ctx, series);
    result.skipped += swept.skipped;
    result.made += swept.made;
  }
  result.skipped += settlePairsQuietly(ctx);
  return result;
}

function sweepOne(ctx: SweepContext, series: Series): SweepResult {
  const { db, config } = ctx;
  if (!isPlaced(db, series.owner, config) || !ownerIsActive(db, series.owner)) return { made: 0, skipped: 0 };
  try {
    const swept = { skipped: skipSuperseded(ctx, series), made: materialise(ctx, series) };
    makeEarlierDays(ctx, series, DAY_MAKER);
    return swept;
  } catch (error) {
    logger.warn(`[calendar] repeating Todo ${series.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    return { made: 0, skipped: 0 };
  }
}

/** What asked for a look at one series: a Todo of it that was closed or opened again, or whoever saved a change to it. */
export type AskedBy = Pick<SettleScope, "raisedBy" | "changedBy">;

/** The same for one series, as a change to it is saved, so its next occurrence is on the board at once. */
export function sweepOneSeries(ctx: SweepContext, seriesId: string, askedBy: AskedBy = {}): SweepResult {
  const series = calendarOn(ctx.config) ? readSeries(ctx.db, seriesId) : undefined;
  if (!series) return { made: 0, skipped: 0 };
  reconcileOccurrences(ctx.db, ctx.now, seriesId);
  const swept = sweepOne(ctx, series);
  return { made: swept.made, skipped: swept.skipped + settlePairsQuietly(ctx, { of: seriesId, ...askedBy }) };
}

/** Ahead of a change to a series or its orders, so that a day somebody else had released already is not taken for the change's. */
export function settleBeforeChange(ctx: SweepContext): void {
  if (!calendarOn(ctx.config)) return;
  try {
    bringBackBefore(ctx);
  } catch (error) {
    logger.warn(`[calendar] bringing skipped days back failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Make a change to a series, or to its orders, that leaves nothing of it to make: deleting it, or setting its orders aside. What
 * that releases returns in the name of who did it.
 */
export function settleAround<T>(ctx: SweepContext, seriesId: string | undefined, changedBy: ChangeAuthor, change: () => T): T {
  settleBeforeChange(ctx);
  const done = change();
  if (seriesId !== undefined && calendarOn(ctx.config)) settlePairsQuietly(ctx, { of: seriesId, changedBy });
  return done;
}

/* ── Views ──────────────────────────────────────────────────────────────────── */

export interface OccurrenceView extends Occurrence {
  /** The Todo's status, or null once it is gone. */
  status: string | null;
}

/** How far back closed occurrences are still listed, so skipped ones can be shown faded on their day. */
export const RECENT_CLOSED_DAYS = 14;

function recentOccurrences(db: DatabaseType, seriesId: string, now: number): OccurrenceView[] {
  const since = new Date(now - RECENT_CLOSED_DAYS * 24 * 60 * MINUTE_MS).toISOString();
  return db.prepare(
    `SELECT o.series_id AS seriesId, o.period_start AS periodStart, o.todo_id AS todoId, o.due_at AS dueAt, o.kind AS kind, o.outcome AS outcome,
            o.closed_at AS closedAt, o.reopened_at AS reopenedAt, w.status AS status
       FROM calendar_occurrences o LEFT JOIN work_items w ON w.id = o.todo_id
      WHERE o.series_id = ? AND (o.closed_at IS NULL OR o.closed_at >= ?) ORDER BY o.period_start`,
  ).all(seriesId, since) as OccurrenceView[];
}

/** The periods a must-do series owes and has no room for, which is what puts it at risk (FR-044). */
function periodsWaiting(db: DatabaseType, series: Series, zone: string, now: number): number {
  return series.kind === "must_do" && stackedCount(db, series, zone, now) >= series.stackLimit ? owedPeriods(db, series, zone, now).length : 0;
}

/** A series as its replies carry it. */
export function seriesView(db: DatabaseType, series: Series, config: CalendarConfigSource, now: number) {
  reconcileOccurrences(db, now, series.id);
  const zone = ownerTimeZone(db, series.owner, config);
  const occurrences = recentOccurrences(db, series.id, now);
  const open = occurrences.filter((occurrence) => occurrence.closedAt === null);
  const overdue = open.filter((occurrence) => Date.parse(occurrence.dueAt) <= now).length;
  const problem = seriesProblem(db, series);
  const waiting = problem || series.endedAt || series.paused ? 0 : periodsWaiting(db, series, zone, now);
  const { createdBy: _by, createdAt: _at, owedFrom: _from, template: { projectId: _project, ...template }, ...fields } = series;
  return {
    ...fields,
    template,
    openCount: open.length,
    overdueCount: overdue,
    /** A must-do series with periods still owed and no room for them (FR-044). */
    atRisk: waiting > 0 ? { kind: "stack_full" as const, open: open.length, limit: series.stackLimit, waiting } : null,
    // A project's problem is told but stops nothing, so it is asked only where nothing else does.
    problem: problem ?? seriesProjectProblem(db, series) ?? null,
    nextPeriod: series.paused || series.endedAt ? null : nextPeriodStart(series.rule, series.startsOn, localDate(now, zone)) ?? null,
    occurrences,
    private: false,
    version: changeVersion(db, "series", series.id),
  };
}

export type SeriesView = ReturnType<typeof seriesView>;

/** A series whose board its owner can no longer read: that it is there and why it is stuck, not what it or its Todos say. */
export const withheldSeries = (view: SeriesView): SeriesView => ({
  ...view, template: { title: "" }, parentId: null, occurrences: [], private: true,
  // That it had a project is part of what is withheld.
  problem: view.problem?.code.startsWith("project_") ? null : view.problem,
});
