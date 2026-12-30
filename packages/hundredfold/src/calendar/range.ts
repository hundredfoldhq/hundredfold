import type { Database as DatabaseType } from "better-sqlite3";
import { readConnection } from "./google/connections.js";
import { armedDispatchOf } from "../work-items/dispatch-schedule.js";
import { HUMAN_ASSIGNEE_EXPR_SQL } from "../work-items/todo-people.js";
import { plannedPreviews, shownPreviews } from "./snapshot.js";
import { placementView, type PlacementView } from "./read.js";
import { FAIL_REASON_SQL, type CalendarRun } from "./runs/store.js";
import { periodEndDues } from "./series-due.js";
import { previewDays, seriesPreviews, type PreviewQuery } from "./series-preview.js";
import { seriesOfArm } from "./series-start.js";
import { listSchedules, ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { addDays, DAY_MS, localDate, MINUTE_MS, readDateInput, startOfDay } from "./time.js";
import { CALENDAR_OF_TODO_SQL, remainingMinutes, type DeadlineKind, type EstimateKind } from "./todo-schedule.js";

/** `GET /api/calendar`: what a calendar holds between two instants. */

export const MAX_RANGE_DAYS = 42;

export interface Range { from: number; to: number }

/** One end of the range: an instant, a date-time read in `zone`, or a date, which takes in the whole of that day. */
function readBound(raw: string | null, zone: string, end: boolean): number | undefined {
  const read = raw ? readDateInput(raw.trim(), () => zone) : undefined;
  if (!read) return undefined;
  if (!read.dateOnly) return Date.parse(read.instant);
  return startOfDay(end ? addDays(read.date, 1) : read.date, zone);
}

export function readRange(from: string | null, to: string | null, zone: string): { ok: true; range: Range } | { ok: false; error: string } {
  const start = readBound(from, zone, false);
  const end = readBound(to, zone, true);
  if (start === undefined || end === undefined) return { ok: false, error: "from and to must be ISO 8601 dates or date-times" };
  if (end <= start) return { ok: false, error: "to must be after from" };
  // An hour of slack: a range of whole days across an autumn clock change is that much longer.
  if (end - start > MAX_RANGE_DAYS * DAY_MS + 60 * MINUTE_MS) return { ok: false, error: `a range may cover at most ${MAX_RANGE_DAYS} days` };
  return { ok: true, range: { from: start, to: end } };
}

/** The open Todos on one calendar, by the order `scheduleOwnerOf` gives. */
const ON_CALENDAR_SQL = `
  FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
  WHERE work_items.status NOT IN ('done', 'cancelled')
    AND ${CALENDAR_OF_TODO_SQL} = ?`;

interface DeadlineRow {
  todoId: string; title: string; dueAt: string; dateOnly: number; kind: DeadlineKind | null;
  /** The AI employee holding the Todo, when no person is assigned. */
  employee: string | null;
}

/** What a deadline row selects: the Todo, when it is due, and who holds it when no person does. */
const DEADLINE_COLUMNS_SQL = `
  work_items.id AS todoId, work_items.title AS title, work_items.due_at AS dueAt, ts.deadline_kind AS kind,
  EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = work_items.id AND p.field = 'due') AS dateOnly,
  CASE WHEN ${HUMAN_ASSIGNEE_EXPR_SQL} IS NULL THEN work_items.assignee END AS employee`;

/** A deadline as the reply tells it, before its state and when its next block starts are added. */
const deadlineOf = (row: DeadlineRow) => ({
  todoId: row.todoId, title: row.title, dueAt: row.dueAt, dateOnly: row.dateOnly === 1,
  kind: row.kind ?? ("soft" as DeadlineKind), employee: row.employee,
});

/** A repeat's period end is not a deadline anybody set (series-due.ts): the Todo made with it is listed only if a person changed it. */
function setByPerson(db: DatabaseType, rows: readonly DeadlineRow[], zone: string): DeadlineRow[] {
  const ends = periodEndDues(db, rows.map((row) => row.todoId), zone);
  return rows.filter((row) => !ends.has(row.todoId));
}

/**
 * Deadlines that fall in the range: a timed one by its instant, a date-only one by its day, which is the UTC
 * date of its instant and may sit up to a day outside the range as an instant in the owner's zone.
 */
function deadlines(db: DatabaseType, owner: string, range: Range, zone: string) {
  const rows = db.prepare(
    `SELECT ${DEADLINE_COLUMNS_SQL}
     ${ON_CALENDAR_SQL} AND work_items.due_at >= ? AND work_items.due_at < ?
     ORDER BY work_items.due_at, work_items.id`,
  ).all(owner, new Date(range.from - 2 * DAY_MS).toISOString(), new Date(range.to + 2 * DAY_MS).toISOString()) as DeadlineRow[];
  const firstDay = localDate(range.from, zone);
  const lastDay = localDate(range.to - 1, zone);
  return setByPerson(db, rows, zone)
    .filter((row) => {
      if (row.dateOnly === 1) return row.dueAt.slice(0, 10) >= firstDay && row.dueAt.slice(0, 10) <= lastDay;
      const at = Date.parse(row.dueAt);
      return at >= range.from && at < range.to;
    })
    .map(deadlineOf);
}

/**
 * Every open Todo on the calendar whose deadline has passed, oldest first, whatever dates were asked for. A timed deadline
 * is past once its instant is; a date-only one once its day is over in the calendar's zone, so one due today is not. A
 * repeat's period end is no deadline anybody set, here as in `deadlines`.
 */
function overdue(db: DatabaseType, owner: string, zone: string, now: number) {
  const rows = db.prepare(
    `SELECT ${DEADLINE_COLUMNS_SQL}
     ${ON_CALENDAR_SQL} AND work_items.due_at IS NOT NULL AND work_items.due_at < ?
     ORDER BY work_items.due_at, work_items.id`,
  ).all(owner, new Date(now + 2 * DAY_MS).toISOString()) as DeadlineRow[];
  const today = localDate(now, zone);
  return setByPerson(db, rows, zone)
    .filter((row) => (row.dateOnly === 1 ? row.dueAt.slice(0, 10) < today : Date.parse(row.dueAt) < now))
    .map(deadlineOf);
}

/**
 * The Todos a repeat will start an employee on in the range, each at the instant it starts, or as its day begins (call C89). They
 * take no time: they are a line on their day, with no block, and no deadline either. Only a repeat's own arm is listed here.
 */
function starts(db: DatabaseType, owner: string, range: Range) {
  const rows = db.prepare(
    `SELECT work_items.id AS todoId, work_items.title AS title, work_items.assignee AS employee
     ${ON_CALENDAR_SQL} AND EXISTS (SELECT 1 FROM work_item_dispatch_schedules ds WHERE ds.work_item_id = work_items.id AND ds.armed_by LIKE 'series:%')
     ORDER BY work_items.id`,
  ).all(owner) as Array<{ todoId: string; title: string; employee: string | null }>;
  return rows.flatMap((row) => {
    const armed = armedDispatchOf(db, row.todoId);
    if (!armed || seriesOfArm(armed.armedBy) === undefined) return [];
    const instant = Date.parse(armed.at);
    return instant >= range.from && instant < range.to
      ? [{ ...row, at: armed.at, dateOnly: armed.named !== armed.at }]
      : [];
  }).sort((one, other) => one.at.localeCompare(other.at) || one.todoId.localeCompare(other.todoId));
}

interface UnscheduledRow {
  todoId: string; title: string; dueAt: string | null; estimateMin: number | null; estimateKind: EstimateKind | null; progressMin: number;
}

/** Auto-scheduled Todos with work left that hold no block still to come. */
function unscheduled(db: DatabaseType, owner: string, placed: PlacementView) {
  const rows = db.prepare(
    `SELECT work_items.id AS todoId, work_items.title AS title, work_items.due_at AS dueAt, ts.estimate_min AS estimateMin,
            ts.estimate_kind AS estimateKind, ts.progress_min AS progressMin
     ${ON_CALENDAR_SQL} AND ts.auto_schedule = 1 AND ts.fixed_start IS NULL
     ORDER BY work_items.created_at, work_items.id`,
  ).all(owner) as UnscheduledRow[];
  return rows
    .filter((row) => !placed.held.has(row.todoId))
    .map((row) => ({
      todoId: row.todoId, title: row.title, dueAt: row.dueAt, estimateKind: row.estimateKind,
      remainingMin: remainingMinutes(row), reason: placed.unplaced.get(row.todoId)?.why ?? null,
      // Ids here; the reply names them for each reader.
      ...(placed.unplaced.get(row.todoId)?.waitsFor ? { waitsFor: placed.unplaced.get(row.todoId)!.waitsFor } : {}),
    }))
    .filter((row) => row.remainingMin !== 0);
}

export interface LastRun extends Pick<CalendarRun, "id" | "trigger" | "status" | "failReason" | "startedAt" | "endedAt"> {
  /** How many things it changed, which the reply counts again for a reader who may not read them all. */
  changeCount: number;
}

/** The last run that had a session, without its words: the run routes give those, narrowed to the reader. */
function lastRunOf(db: DatabaseType, owner: string): LastRun | null {
  const run = db.prepare(
    `SELECT id, "trigger" AS "trigger", status, ${FAIL_REASON_SQL} AS failReason, started_at AS startedAt, ended_at AS endedAt,
            json_array_length(changes) AS changeCount FROM calendar_runs
      WHERE owner = ? AND status <> 'skipped' ORDER BY started_at DESC, rowid DESC LIMIT 1`,
  ).get(owner) as LastRun | undefined;
  return run ?? null;
}

/** When the external calendar last synced and, while it is failing, why (FR-009). */
function syncState(db: DatabaseType, owner: string) {
  const connection = readConnection(db, owner);
  if (!connection) return { connected: false, lastSyncAt: null, status: null, lastError: null };
  const { lastSyncAt, status, lastError } = connection;
  return { connected: true, lastSyncAt, status, lastError };
}

/**
 * The occurrences of the owner's repeats still to come in the range, before their Todos exist (call C65). They are
 * not Todos: none has a number, a block or a state, and each opens its repeat. `board` is for the reply to decide who
 * may read the title, and goes no further.
 */
function previews(query: Omit<PreviewQuery, "lastDate">, range: Range, zone: string) {
  const { first, last } = previewDays(range.from, range.to, zone);
  const found = seriesPreviews({ ...query, lastDate: last, planned: () => plannedPreviews(query.db, query.owner, query.config, query.now) });
  // Which are dropped is asked before the range is cut: a day goes with one it must come after, which may be before the range.
  return shownPreviews(query.db, query.owner, query.config, query.now, found).filter((preview) => preview.date >= first);
}

/** The `GET /api/calendar` body. */
export function calendarView(db: DatabaseType, owner: string, range: Range, config: CalendarConfigSource, now = Date.now()) {
  const timeZone = ownerTimeZone(db, owner, config);
  const placed = placementView({ db, owner, range, config, now });
  return {
    owner,
    timeZone,
    from: new Date(range.from).toISOString(),
    to: new Date(range.to).toISOString(),
    schedules: listSchedules(db, owner),
    overrides: placed.overrides,
    busy: placed.busy,
    external: placed.external,
    blocks: placed.blocks,
    deadlines: deadlines(db, owner, range, timeZone).map((row) => ({ ...row, state: placed.states.get(row.todoId) ?? null, nextBlock: placed.nextBlock.get(row.todoId) ?? null })),
    overdue: overdue(db, owner, timeZone, now).map((row) => ({ ...row, state: "missed" as const, nextBlock: placed.nextBlock.get(row.todoId) ?? null })),
    previews: previews({ db, owner, config, now }, range, timeZone),
    starts: starts(db, owner, range),
    unscheduled: unscheduled(db, owner, placed),
    atRisk: placed.atRisk,
    days: placed.days,
    lastRun: lastRunOf(db, owner),
    sync: syncState(db, owner),
    changedSinceSeen: placed.changedSinceSeen,
  };
}
