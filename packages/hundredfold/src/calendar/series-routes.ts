import type { Database as DatabaseType } from "better-sqlite3";
import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem } from "../work-items/store.js";
import type { CalendarCaller } from "./caller.js";
import { onlyFields, readDay, readInteger, readReason, readText, type Body } from "./input.js";
import { ownerSettings } from "./runs/config.js";
import { isSeriesRule, runningPeriodStart, type SeriesRule } from "./series-rule.js";
import {
  DEFAULT_LEAD_MIN, endSeries, listSeries, MAX_LEAD_MIN, MAX_STACK_LIMIT, MAX_START_AGE_DAYS, newSeriesId, occurrenceOfTodo, owedFromAfter,
  readSeries, seriesView, skipByHand, sweepOneSeries, writeSeries, type Series, type SeriesKind, type SeriesTemplate,
} from "./series.js";
import {
  authorOf, CalendarError, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "./request.js";
import { commitChangeSet } from "./changes.js";
import { ownsSchedule, ownerTimeZone, readCalendarOwner } from "./store.js";
import { addDays, GRID_MIN, localDate } from "./time.js";

/** Repeating Todos over HTTP (contracts/calendar-api.md, "Repeating Todos"). */

const SERIES_FIELDS = ["owner", "board", "template", "rule", "fixedTime", "kind", "stackLimit", "leadMin", "startsOn", "endsOn", "paused"];
const TEMPLATE_FIELDS = [
  "title", "body", "priority", "assignee", "estimateMin", "deadlineKind", "minChunkMin", "noChunks", "scheduleId", "dailyCapMin",
];
const BOARD = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isObject = (value: unknown): value is Body => typeof value === "object" && value !== null && !Array.isArray(value);

function readBool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(`${field} must be a boolean`);
  return value;
}

function readOptional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}

/** The board a series makes Todos on: one that exists, and that this caller may read. */
function readBoard(db: DatabaseType, r: CalendarRequest, value: unknown): string {
  const board = readText(value, "board", 64);
  const known = BOARD.test(board)
    && (db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(board) !== undefined
      || db.prepare("SELECT 1 FROM board_privacy WHERE department = ?").get(board) !== undefined);
  // A board the caller may not read is answered as one that does not exist.
  if (!known || !r.deps.visibility().canReadBoard(board)) throw missing("board");
  return board;
}

interface TemplateContext {
  db: DatabaseType;
  owner: string;
  operator: boolean;
}

/** Each optional field of a template: how it is read, and what may be refused of it. */
const TEMPLATE_READERS: Readonly<Record<string, (value: unknown, ctx: TemplateContext) => unknown>> = {
  body: (value) => readOptional(value, (body) => readText(body, "template.body", 50_000)),
  priority: (value) => readInteger(value, "template.priority", 0, 3),
  assignee: (value, ctx) => {
    if (!ctx.operator) throw invalid("template.assignee is the operator's to set");
    return readOptional(value, (assignee) => readText(assignee, "template.assignee", 100));
  },
  estimateMin: (value) => readOptional(value, (min) => readInteger(min, "template.estimateMin", 1, 1440)),
  deadlineKind: (value) => {
    if (value !== "soft" && value !== "hard") throw invalid("template.deadlineKind must be soft or hard");
    return value;
  },
  minChunkMin: (value) => readOptional(value, (min) => readInteger(min, "template.minChunkMin", GRID_MIN, 480)),
  noChunks: (value) => readBool(value, "template.noChunks"),
  dailyCapMin: (value) => readOptional(value, (min) => readInteger(min, "template.dailyCapMin", GRID_MIN, 1440)),
  scheduleId: (value, ctx) => readOptional(value, (id) => {
    const schedule = readText(id, "template.scheduleId", 100);
    if (!ownsSchedule(ctx.db, ctx.owner, schedule)) throw invalid("template.scheduleId is not one of this calendar's schedules");
    return schedule;
  }),
};

function readTemplate(db: DatabaseType, value: unknown, owner: string, operator: boolean): SeriesTemplate {
  if (!isObject(value)) throw invalid("template must be an object");
  onlyFields(value, TEMPLATE_FIELDS);
  const template: Record<string, unknown> = { title: readText(value.title, "template.title") };
  for (const [field, read] of Object.entries(TEMPLATE_READERS)) {
    if (value[field] !== undefined) template[field] = read(value[field], { db, owner, operator });
  }
  return template as unknown as SeriesTemplate;
}

function readRule(value: unknown): SeriesRule {
  if (!isObject(value)) throw invalid("rule must be an object");
  const rule = { interval: 1, ...value };
  if (!isSeriesRule(rule)) {
    throw invalid("rule needs freq (daily, weekly or monthly) and an interval of 1 to 99, with days (weekly) or monthDay (monthly) that fit it");
  }
  return rule;
}

function readFixedTime(value: unknown): string {
  const time = readText(value, "fixedTime", 5);
  const minute = CLOCK.exec(time)?.[2];
  if (minute === undefined || Number(minute) % GRID_MIN !== 0) throw invalid(`fixedTime must be HH:MM on a ${GRID_MIN}-minute step`);
  return time;
}

/** The start of a series: a date no more than a year back, so a rule is never walked from the far past. */
function readStart(value: unknown, field: string, zone: string, now: number): string {
  const date = readDay(value, field);
  if (field === "startsOn" && date < addDays(localDate(now, zone), -MAX_START_AGE_DAYS)) {
    throw invalid(`startsOn may be at most ${MAX_START_AGE_DAYS} days in the past`);
  }
  return date;
}

interface Write {
  r: CalendarRequest;
  db: DatabaseType;
  caller: CalendarCaller;
  body: Body;
}

async function writeOf(r: CalendarRequest, optional = false): Promise<Write | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const body = await (optional ? readOptionalBody : readCalendarBody)(r.req, r.res);
  return body && { r, db: initDb(), caller, body };
}

/** The series a route names, if this caller may read its board and use its calendar. */
function namedSeries(write: Write): Series | undefined {
  const series = readSeries(write.db, write.r.params.id!);
  // A series on a board the caller may not read is unknown to them.
  if (!series || series.endedAt !== null || !write.r.deps.visibility().canReadBoard(series.board)) throw missing("repeating Todo");
  return ownerFor(write.r, write.caller, series.owner) ? series : undefined;
}

interface FieldContext {
  write: Write;
  zone: string;
  now: number;
  operator: boolean;
  owner: string;
}

/** Each field a body may change: how it is read, and the series fields it sets. */
const FIELD_READERS: Readonly<Record<string, (value: unknown, ctx: FieldContext) => Partial<Series>>> = {
  board: (value, { write }) => ({ board: readBoard(write.db, write.r, value) }),
  template: (value, { write, owner, operator }) => ({ template: readTemplate(write.db, value, owner, operator) }),
  rule: (value) => ({ rule: readRule(value) }),
  fixedTime: (value) => ({ fixedTime: value === null ? null : readFixedTime(value) }),
  kind: (value) => {
    if (value !== "must_do" && value !== "skippable") throw invalid("kind must be must_do or skippable");
    return { kind: value as SeriesKind };
  },
  stackLimit: (value) => ({ stackLimit: readInteger(value, "stackLimit", 1, MAX_STACK_LIMIT) }),
  leadMin: (value) => ({ leadMin: readInteger(value, "leadMin", 0, MAX_LEAD_MIN) }),
  startsOn: (value, { zone, now }) => ({ startsOn: readStart(value, "startsOn", zone, now) }),
  endsOn: (value, { zone, now }) => ({ endsOn: value === null ? null : readStart(value, "endsOn", zone, now) }),
  paused: (value) => ({ paused: readBool(value, "paused") }),
};

/** The fields a body changes, over the series as it is. */
function applyBody(write: Write, series: Series, now: number): Series {
  const context: FieldContext = {
    write, now, owner: series.owner,
    zone: ownerTimeZone(write.db, series.owner, write.r.deps.getConfig()),
    operator: write.caller.kind === "session" || write.caller.operator,
  };
  let next: Series = { ...series };
  for (const [field, read] of Object.entries(FIELD_READERS)) {
    if (write.body[field] !== undefined) next = { ...next, ...read(write.body[field], context) };
  }
  if (next.endsOn !== null && next.endsOn < next.startsOn) throw invalid("endsOn must not be before startsOn");
  return next;
}

const author = (write: Write, owner: string) => authorOf(write.caller, owner, readReason(write.body.reason));

async function createSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  onlyFields(write.body, SERIES_FIELDS);
  for (const field of ["board", "template", "rule", "kind"]) {
    if (write.body[field] === undefined) throw invalid(`${field} is required`);
  }
  const config = r.deps.getConfig();
  if (readCalendarOwner(write.db, owner)?.enabled !== true) {
    throw new CalendarError(409, "calendar_owner_off", "Turn that calendar on before it repeats Todos");
  }
  const now = Date.now();
  const zone = ownerTimeZone(write.db, owner, config);
  const created = new Date(now).toISOString();
  const blank: Series = {
    id: newSeriesId(), owner, board: "", template: { title: "" }, rule: { freq: "daily", interval: 1 }, fixedTime: null,
    kind: "must_do", stackLimit: ownerSettings(owner).stackLimit, leadMin: DEFAULT_LEAD_MIN, startsOn: localDate(now, zone),
    endsOn: null, owedFrom: localDate(now, zone), paused: false, endedAt: null, createdBy: authorOf(write.caller, owner).actor, createdAt: created, updatedAt: created,
  };
  const filled = applyBody(write, blank, now);
  const series = { ...filled, owedFrom: runningPeriodStart(filled.rule, filled.startsOn, localDate(now, zone)) };
  const version = commitChangeSet(write.db, owner, author(write, owner), (set) => writeSeries(write.db, set, series));
  sweepOneSeries({ db: write.db, config, now }, series.id);
  json(r.res, { series: seriesView(write.db, readSeries(write.db, series.id)!, config, now), version }, 201);
}

async function patchSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const series = write && namedSeries(write);
  if (!write || !series) return;
  onlyFields(write.body, [...SERIES_FIELDS, "reason"]);
  if (write.body.owner !== undefined && write.body.owner !== series.owner) throw invalid("A repeating Todo stays on its calendar: leave owner out");
  const now = Date.now();
  const changed = applyBody(write, series, now);
  const today = localDate(now, ownerTimeZone(write.db, series.owner, r.deps.getConfig()));
  const next = { ...changed, owedFrom: owedFromAfter(write.db, series, changed, today) };
  const version = commitChangeSet(write.db, series.owner, author(write, series.owner), (set) => writeSeries(write.db, set, next));
  sweepOneSeries({ db: write.db, config: r.deps.getConfig(), now }, series.id);
  json(r.res, { series: seriesView(write.db, readSeries(write.db, series.id)!, r.deps.getConfig(), now), version });
}

async function removeSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  const series = write && namedSeries(write);
  if (!write || !series) return;
  const query = r.route.url.searchParams.get("closeOpen");
  const closeOpen = write.body.closeOpen !== undefined ? readBool(write.body.closeOpen, "closeOpen") : query === "true";
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  const { closed, version } = endSeries(write.db, authorOf(write.caller, series.owner, reason), series, closeOpen);
  json(r.res, { deleted: true, closed, version });
}

function listOwnSeries(r: CalendarRequest): void {
  const caller = r.deps.caller();
  const owner = caller && ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return;
  const db = initDb();
  const visibility = r.deps.visibility();
  const board = r.route.url.searchParams.get("board");
  // A session is shown a private board's series only when it names the board; nobody is shown one they are not on.
  const hidden = new Set(visibility.hiddenBoards(board ? new Set([board]) : new Set()));
  const config = r.deps.getConfig();
  const now = Date.now();
  const series = listSeries(db, owner)
    .filter((row) => !hidden.has(row.board) && (board === null || row.board === board))
    .map((row) => seriesView(db, row, config, now));
  json(r.res, { owner, series });
}

/** The occurrence a route names and its series, answered as unknown to a caller who may not read it. */
function namedOccurrence(r: CalendarRequest, db: DatabaseType) {
  const item = isTodoId(r.params.todoId!) ? getWorkItem(r.params.todoId!) : undefined;
  const occurrence = item && occurrenceOfTodo(db, item.id);
  const series = occurrence && readSeries(db, occurrence.seriesId);
  if (!item || !series || !r.deps.visibility().canReadTodo(item.id)) throw missing("repeating Todo occurrence");
  return { item, series };
}

async function skipOccurrence(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  if (!write) return;
  const { item, series } = namedOccurrence(r, write.db);
  if (!ownerFor(r, write.caller, series.owner) || r.deps.refuseDetached(item.id)) return;
  const skipped = skipByHand(write.db, authorOf(write.caller, series.owner, readReason(write.body.reason)), item.id);
  if (!skipped.ok) {
    if (skipped.refusal === "not_open") throw new CalendarError(409, "calendar_occurrence_closed", "That occurrence is already closed");
    throw missing("repeating Todo occurrence");
  }
  r.deps.announce(getWorkItem(item.id)!);
  json(r.res, { skipped: true, todoId: item.id, seriesId: series.id, periodStart: skipped.occurrence.periodStart, outcome: skipped.occurrence.outcome, version: skipped.version });
}

export const SERIES_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/series", run: listOwnSeries },
  { method: "POST", pattern: "/api/calendar/series", run: createSeries },
  { method: "PATCH", pattern: "/api/calendar/series/:id", run: patchSeries },
  { method: "DELETE", pattern: "/api/calendar/series/:id", run: removeSeries },
  { method: "POST", pattern: "/api/calendar/occurrences/:todoId/skip", run: skipOccurrence },
];
