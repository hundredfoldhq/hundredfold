import type { Database as DatabaseType } from "better-sqlite3";
import { orgRegistry } from "../gateway/org-registry.js";
import { seriesProjectAsked, writeProjectOf } from "../gateway/project-ref-request.js";
import { json } from "../gateway/route-helpers.js";
import { checkAssignee } from "../gateway/todo-assignee.js";
import { UNRECORDED_WRITERS, writersNow, type TextWriters } from "../notes/human/authors.js";
import { initDb } from "../shared/db.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { holdRefusal } from "../work-items/department-scope.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem, MAX_SUBTASK_DEPTH, type WorkItem } from "../work-items/store.js";
import { resolveCalendarOwner, type CalendarCaller } from "./caller.js";
import { parseOrderOps, type OrderOp } from "./orders/ops.js";
import { markHeard, ownerReadsEndOf, readsEndOf } from "./orders/readers.js";
import { announceOrderEnds, applyOrders, OrderRefusal, recordOrderChanges, type OrderChange } from "./orders/store.js";
import { NO_ORDERS, ordersViewer, type OrdersViewer } from "./orders/view.js";
import { PERSONAL_BOARD_CODE, reachRefusalFor } from "./privacy/dispatch-refusal.js";
import { starterOfReader, type Visibility } from "./privacy/readable.js";
import { personalBoardFor } from "./privacy/boards.js";
import { employeeStanding, isOwnEmployeeOf, isPersonalDepartment, personalEmployeePerson } from "./privacy/personal-employees.js";
import { onlyFields, readDay, readInteger, readReason, readText, type Body } from "./input.js";
import { ownerSettings } from "./runs/config.js";
import { LIVE_WORK_REFUSALS } from "./series-live-work.js";
import { ownerReadsTodo, ownerStanding } from "./series-access.js";
import { boardsFor, isBoard } from "./series-boards.js";
import { toldSeriesProject, withSeriesProject } from "./series-project.js";
import { hasOneDayPeriod, isSeriesRule, runningPeriodStart, samePeriods, type SeriesRule } from "./series-rule.js";
import {
  DEFAULT_LEAD_MIN, endSeries, listSeries, MAX_LEAD_MIN, MAX_STACK_LIMIT, MAX_START_AGE_DAYS, newSeriesId, occurrenceOfTodo, owedFromAfter,
  listSeriesUnder, readSeries, rearmAfterChange, seriesText, seriesView, settleAround, settleBeforeChange, skipByHand, sweepOneSeries, withheldSeries, writeSeries, type Series, type SeriesKind, type SeriesTemplate,
} from "./series.js";
import {
  authorOf, CalendarError, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, requireTodoWrite, type CalendarRequest, type CalendarRoute,
} from "./request.js";
import { changeVersion, commitChangeSet, type ChangeSet } from "./changes.js";
import { ownsSchedule, ownerTimeZone, readCalendarOwner } from "./store.js";
import { ANY_TIME_CLOCK, ANY_TIME_FLEX, DEFAULT_FLEX_MIN, isFlexChoice, isPreferredClock } from "./preferred-time.js";
import { addDays, GRID_MIN, localDate } from "./time.js";

/** Repeating Todos over HTTP (contracts/calendar-api.md, "Repeating Todos"). */

const SERIES_FIELDS = ["owner", "board", "parentId", "template", "rule", "fixedTime", "kind", "stackLimit", "leadMin", "startsOn", "endsOn", "paused"];
const TEMPLATE_FIELDS = [
  "title", "body", "priority", "assignee", "estimateMin", "deadlineKind", "minChunkMin", "noChunks", "scheduleId", "dailyCapMin", "autoStart",
  "preferredTime", "preferredFlexMin",
];
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isObject = (value: unknown): value is Body => typeof value === "object" && value !== null && !Array.isArray(value);

function readBool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(`${field} must be a boolean`);
  return value;
}

function readOptional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}

/** A board as a refusal quotes it: not at all to a caller who is not told it. */
const quoted = (visibility: Visibility, board: string): string => (visibility.mayNameBoard(board) ? ` "${board}"` : "");

/** The board a series makes Todos on: one that exists, that this caller may read, and that takes new Todos. */
function readBoard(db: DatabaseType, r: CalendarRequest, value: unknown): string {
  const board = readText(value, "board", 64);
  // A board the caller may not read is answered as one that does not exist.
  if (!isBoard(db, r.deps.getConfig(), board) || !r.deps.visibility().canReadBoard(board)) throw missing("board");
  if (isDepartmentArchived(db, board)) throw new CalendarError(409, "todo_department_archived", `The board "${board}" is archived and takes no new Todos`);
  return board;
}

/** The board a Todo is on, or null for one on none (the company's, which a repeat cannot make Todos on). */
function boardOfParent(parentId: string): string | null | undefined {
  const parent = getWorkItem(parentId);
  return parent && boardOfTodo(parent);
}

/** Whether a Todo is one a series made, or is under one: its Todos under that would be made under themselves. */
function isOwnTodo(db: DatabaseType, seriesId: string, todo: WorkItem): boolean {
  for (let item: WorkItem | undefined = todo; item; item = item.parentId ? getWorkItem(item.parentId) : undefined) {
    if (occurrenceOfTodo(db, item.id)?.seriesId === seriesId) return true;
  }
  return false;
}

/**
 * Why a Todo cannot be what a repeat makes its Todos under, or undefined: it is closed, or too deep for an occurrence to go under
 * it (sub-Todos nest at most `MAX_SUBTASK_DEPTH` levels), or on a board that takes no new Todos or its calendar's owner may not read
 * or add to, which is not for whoever saves it to decide.
 */
function parentRefusal({ db, r }: Write, series: Series, parent: WorkItem, board: string): CalendarError | undefined {
  const { owner } = series;
  if (isOwnTodo(db, series.id, parent)) {
    return new CalendarError(409, "calendar_parent_own_todo", `${parent.id} is, or is under, a Todo this repeating Todo made, and it cannot make its Todos under them`);
  }
  if (parent.status === "done" || parent.status === "cancelled") {
    return new CalendarError(409, "calendar_parent_closed", `${parent.id} is ${parent.status}, and a closed Todo takes no sub-Todos`);
  }
  if (parent.depth >= MAX_SUBTASK_DEPTH) {
    return new CalendarError(409, "calendar_parent_too_deep", `${parent.id} is at depth ${parent.depth}, and sub-Todos nest at most ${MAX_SUBTASK_DEPTH} levels`);
  }
  if (isDepartmentArchived(db, board)) {
    return new CalendarError(409, "todo_department_archived", `The board${quoted(r.deps.visibility(), board)} is archived and takes no new Todos`);
  }
  if (ownerStanding(db, owner, board) !== "write" || !ownerReadsTodo(db, owner, parent.id)) {
    return new CalendarError(403, "calendar_parent_unreadable", `The calendar's owner may not add Todos under ${parent.id}`);
  }
  return undefined;
}

/**
 * The Todo a repeat makes its occurrences under, and with it the board it is on (call G10.2). It must be one the caller reads
 * (a Todo they may not read is answered as one that does not exist) and `parentRefusal` allows: each is refused here, not when an
 * occurrence is made.
 */
function readParent(write: Write, series: Series, value: unknown): Partial<Series> {
  if (value === null) return { parentId: null };
  const id = readText(value, "parentId", 64);
  // The one it already has is no change, and stays so when it has since closed: the repeat can then still be given another.
  if (id === series.parentId) return {};
  const parent = isTodoId(id) ? getWorkItem(id) : undefined;
  if (!parent || !write.r.deps.visibility().canReadTodo(parent.id)) throw missing("parent Todo");
  const board = boardOfTodo(parent);
  if (board === null) throw invalid("parentId must name a Todo on a board: a repeat makes its Todos on one");
  const refused = parentRefusal(write, series, parent, board);
  if (refused) throw refused;
  return { parentId: parent.id, board };
}

interface TemplateContext {
  db: DatabaseType;
  owner: string;
  /** The template a change is laid over: what its body leaves out stays. None for a new series. */
  base?: SeriesTemplate;
}

/** Each optional field of a template: how it is read, and what may be refused of it. */
const TEMPLATE_READERS: Readonly<Record<string, (value: unknown, ctx: TemplateContext) => unknown>> = {
  body: (value) => readOptional(value, (body) => readText(body, "template.body", 50_000)),
  priority: (value) => readInteger(value, "template.priority", 0, 3),
  // Whom it starts is the operator's to say, bar a member's own employee on their own personal board (`checkMemberTemplate`, judged
  // with the board the save lands on, which this reader is not told).
  assignee: (value) => readOptional(value, (assignee) => readText(assignee, "template.assignee", 100)),
  autoStart: (value) => readBool(value, "template.autoStart"),
  estimateMin: (value) => readOptional(value, (min) => readInteger(min, "template.estimateMin", 1, 1440)),
  deadlineKind: (value) => {
    if (value !== "soft" && value !== "hard") throw invalid("template.deadlineKind must be soft or hard");
    return value;
  },
  minChunkMin: (value) => readOptional(value, (min) => readInteger(min, "template.minChunkMin", GRID_MIN, 480)),
  noChunks: (value) => readBool(value, "template.noChunks"),
  dailyCapMin: (value) => readOptional(value, (min) => readInteger(min, "template.dailyCapMin", GRID_MIN, 1440)),
  preferredTime: (value) => readOptional(value, (time) => {
    if (!isPreferredClock(time)) throw invalid(`template.preferredTime must be HH:MM on a ${GRID_MIN}-minute step`);
    return time;
  }),
  preferredFlexMin: (value) => readOptional(value, (flex) => {
    if (!isFlexChoice(flex)) throw invalid("template.preferredFlexMin must be 30, 60, 120 or 1440 (any time that day)");
    return flex;
  }),
  scheduleId: (value, ctx) => readOptional(value, (id) => {
    const schedule = readText(id, "template.scheduleId", 100);
    if (!ownsSchedule(ctx.db, ctx.owner, schedule)) throw invalid("template.scheduleId is not one of this calendar's schedules");
    return schedule;
  }),
};

function readTemplate(value: unknown, ctx: TemplateContext): SeriesTemplate {
  if (!isObject(value)) throw invalid("template must be an object");
  onlyFields(value, TEMPLATE_FIELDS);
  const template: Record<string, unknown> = { ...ctx.base };
  if (!ctx.base || value.title !== undefined) template.title = readText(value.title, "template.title");
  for (const [field, read] of Object.entries(TEMPLATE_READERS)) {
    if (value[field] !== undefined) template[field] = read(value[field], ctx);
  }
  return preferredOf(template as unknown as SeriesTemplate, value, ctx.base);
}

/** A flex sent alone that narrows an any-time preference, which holds a clock that is not a time of day: it would make it one. */
const narrowsAnyTime = (given: Body, base: SeriesTemplate | undefined): boolean =>
  given.preferredTime === undefined && typeof given.preferredFlexMin === "number" && given.preferredFlexMin !== ANY_TIME_FLEX
  && base?.preferredTime === ANY_TIME_CLOCK && base.preferredFlexMin === ANY_TIME_FLEX;

/** A template's preferred time and how far it may move go together: an hour unless said, and none without a time. */
function preferredOf(template: SeriesTemplate, given: Body, base?: SeriesTemplate): SeriesTemplate {
  const { preferredTime, preferredFlexMin, ...rest } = template;
  if (preferredTime === undefined || preferredTime === null) {
    // Any time that day needs no time of day: a repeat with none is given the neutral clock.
    if (given.preferredFlexMin === ANY_TIME_FLEX && given.preferredTime === undefined) return { ...rest, preferredTime: ANY_TIME_CLOCK, preferredFlexMin: ANY_TIME_FLEX };
    if (typeof given.preferredFlexMin === "number") throw invalid("template.preferredFlexMin needs a template.preferredTime");
    return preferredTime === null ? { ...rest, preferredTime: null } : rest;
  }
  if (narrowsAnyTime(given, base)) throw invalid("template.preferredFlexMin needs a template.preferredTime: any time that day has none");
  return { ...rest, preferredTime, preferredFlexMin: preferredFlexMin ?? DEFAULT_FLEX_MIN };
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

/** Whether the caller reads the board a series is on: a member by their grant, anyone else by the private-board rules. */
function readsBoardOf(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, series: Series): boolean {
  if (!r.deps.visibility().canReadBoard(series.board)) return false;
  return caller.kind === "session" || caller.operator || ownerStanding(db, series.owner, series.board) !== "none";
}

interface Named {
  series: Series;
  /** False for an owner whose board was taken from them: they may move the series off it, pause it or delete it. */
  readable: boolean;
}

/** The series a route names, if this caller may use its calendar, and reads its board or owns it. */
function namedSeries(write: Write): Named | undefined {
  const series = readSeries(write.db, write.r.params.id!);
  if (!series || series.endedAt !== null) throw missing("repeating Todo");
  const readable = readsBoardOf(write.r, write.db, write.caller, series);
  // A series on a board the caller may not read is unknown to them, unless it is a person's own.
  const own = write.caller.kind === "person" && resolveCalendarOwner(write.caller, series.owner).ok;
  if (!readable && !own) throw missing("repeating Todo");
  return ownerFor(write.r, write.caller, series.owner) ? { series, readable } : undefined;
}

/** When a reply's series are told, with the orders as its caller is told them, read once for all of them. */
interface Telling { now: number; orders: OrdersViewer }

function tellingAt(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, now: number): Telling {
  const reads = readsEndOf(db, caller, r.deps.visibility());
  return { now, orders: ordersViewer({ db, config: r.deps.getConfig(), now, reads, sessionId: caller.kind === "session" ? caller.sessionId : undefined }) };
}

/** A series as this caller is answered it. */
function viewFor(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, series: Series, { now, orders }: Telling) {
  const view = seriesView(db, series, r.deps.getConfig(), now);
  const visibility = r.deps.visibility();
  if (!readsBoardOf(r, db, caller, series)) {
    // A repeat under a Todo goes where that Todo goes, which can be a board this caller is not told of.
    return { ...withheldSeries(view), board: visibility.mayNameBoard(series.board) ? series.board : "", project: null, orders: NO_ORDERS };
  }
  return {
    ...view, occurrences: orders.ofDays(view.occurrences),
    project: toldSeriesProject(db, series, visibility), orders: orders.ofSeries(series),
  };
}

/* ── Orders ─────────────────────────────────────────────────────────────────── */

/** The body's order operations; a new repeat has none to take away. */
function readOrders(body: Body, making: boolean): OrderOp[] {
  if (body.orders === undefined) return [];
  const ops = parseOrderOps(body.orders);
  if (typeof ops === "string") throw invalid(ops);
  if (making && ops.some((op) => op.do !== "set")) throw invalid("orders: a new repeating Todo takes set alone");
  return ops;
}

/** Do them on a series and record each, inside the change set of the save they came with. */
function orderSeries(write: Write, series: Series, ops: readonly OrderOp[], set: ChangeSet): OrderChange[] {
  if (ops.length === 0) return [];
  const changes = applyOrders(write.db, {
    actor: set.actor,
    reads: readsEndOf(write.db, write.caller, write.r.deps.visibility()),
    ownerReads: ownerReadsEndOf(write.db, series.owner),
    invalidCode: "calendar_invalid",
  }, series.id, ops);
  recordOrderChanges(set, { entity: "series", id: series.id, board: series.board }, changes);
  return changes;
}

/** Save a series' change set, and tell of what its orders changed. A refused order leaves all of it undone. */
function saveSeries(write: Write, owner: string, save: (set: ChangeSet) => OrderChange[]): void {
  try {
    announceOrderEnds(commitChangeSet(write.db, owner, author(write, owner), save));
  } catch (error) {
    if (error instanceof OrderRefusal && write.caller.kind === "session") markHeard(write.db, write.caller.sessionId, error.boards);
    throw error;
  }
}

interface FieldContext {
  write: Write;
  zone: string;
  now: number;
  operator: boolean;
  /** The series as it is, and whether its caller reads it: one they do not is given new words, never laid over the old. */
  series: Series;
  base: SeriesTemplate | undefined;
}

/** Each field a body may change: how it is read, and the series fields it sets. */
const FIELD_READERS: Readonly<Record<string, (value: unknown, ctx: FieldContext) => Partial<Series>>> = {
  // The board it is on already is no move, and may since have been archived.
  board: (value, { write, series }) => (value === series.board ? {} : { board: readBoard(write.db, write.r, value) }),
  parentId: (value, { write, series }) => readParent(write, series, value),
  template: (value, { write, series, base }) => ({ template: readTemplate(value, { db: write.db, owner: series.owner, base }) }),
  rule: (value) => ({ rule: readRule(value) }),
  fixedTime: (value) => ({ fixedTime: value === null ? null : readFixedTime(value) }),
  kind: (value) => {
    if (value !== "must_do" && value !== "skippable") throw invalid("kind must be must_do or skippable");
    return { kind: value as SeriesKind };
  },
  stackLimit: (value) => ({ stackLimit: readInteger(value, "stackLimit", 1, MAX_STACK_LIMIT) }),
  leadMin: (value) => ({ leadMin: readInteger(value, "leadMin", 0, MAX_LEAD_MIN) }),
  // A series that has run for years keeps its first day.
  startsOn: (value, { zone, now, series }) => (value === series.startsOn ? {} : { startsOn: readStart(value, "startsOn", zone, now) }),
  endsOn: (value, { zone, now }) => ({ endsOn: value === null ? null : readStart(value, "endsOn", zone, now) }),
  paused: (value) => ({ paused: readBool(value, "paused") }),
};

/** The fields a body changes, over the series as it is. */
function applyBody(write: Write, series: Series, now: number, base?: SeriesTemplate): Series {
  const context: FieldContext = {
    write, now, series, base,
    zone: ownerTimeZone(write.db, series.owner, write.r.deps.getConfig()),
    // An owner account has the company's powers over who works on what, as the operator does, whether or not it is the account that
    // stands for the operator: it names its own personal employee on its own board, or any employee on the company's.
    operator: write.caller.kind === "session" || write.caller.operator || write.caller.owner === true,
  };
  let next: Series = { ...series };
  for (const [field, read] of Object.entries(FIELD_READERS)) {
    if (write.body[field] !== undefined) next = { ...next, ...read(write.body[field], context) };
  }
  if (next.endsOn !== null && next.endsOn < next.startsOn) throw invalid("endsOn must not be before startsOn");
  next = oneTimeOf(write.body, next);
  next = onParentBoard(write, series, next);
  next = withSeriesProject(write.db, { filed: writeProjectOf(write.r.req), before: series, next });
  if (changesFit(series, next)) checkFixedTimeFits(next);
  checkTemplate(write, series, next, context.operator);
  return next;
}

/**
 * A repeat has a fixed time or a preferred time, not both: the one a body sets clears the other, and a body that sets both is
 * refused, as it is not clear which it means.
 */
function oneTimeOf(body: Body, series: Series): Series {
  const preferredSet = isObject(body.template) && (typeof body.template.preferredTime === "string" || body.template.preferredFlexMin === ANY_TIME_FLEX);
  const fixedSet = typeof body.fixedTime === "string";
  if (preferredSet && fixedSet) throw invalid("A repeating Todo has a fixed time or a preferred time, not both: send one of them");
  if (series.fixedTime === null || series.template.preferredTime == null) return series;
  if (fixedSet) {
    const { preferredFlexMin: _flex, ...template } = series.template;
    return { ...series, template: { ...template, preferredTime: null } };
  }
  return { ...series, fixedTime: null };
}

/**
 * A repeat under a Todo is on that Todo's board, which is not for the body to say otherwise: a board it names must be that one. A
 * repeat that was under one and is given none stays where it is. One whose owner can no longer read its Todo, or whose caller was
 * answered it withheld and so told of no Todo (`withheldSeries`), is given a board of its own by naming one: that is taking it off
 * the Todo, which neither has another way to say.
 */
function onParentBoard(write: Write, was: Series, series: Series): Series {
  if (series.parentId === null) return series;
  if (write.body.board !== undefined && write.body.parentId === undefined && parentUnseen(write, was, series.parentId)) {
    return { ...series, parentId: null };
  }
  const board = boardOfParent(series.parentId);
  if (board === null || board === undefined) return series;
  if (write.body.board !== undefined && write.body.board !== board) {
    const named = quoted(write.r.deps.visibility(), board);
    throw invalid(`A repeating Todo under ${series.parentId} is on its board${named}: leave board out, or give parentId null to put it on another`);
  }
  return series.board === board ? series : { ...series, board };
}

/** Whether a repeat's parent is out of sight: its owner cannot read the Todo, or this caller is not told the repeat has one. */
function parentUnseen(write: Write, was: Series, parentId: string): boolean {
  return !ownerReadsTodo(write.db, was.owner, parentId) || !readsBoardOf(write.r, write.db, write.caller, was);
}

/** Only a change to what the fit rests on is refused for it, whatever else the body repeats: a pause or a new title is
 * not held up by an estimate that has since grown. */
function changesFit(was: Series, next: Series): boolean {
  return next.fixedTime !== was.fixedTime
    || !samePeriods(was, next)
    || (next.template.estimateMin || 0) !== (was.template.estimateMin || 0);
}

/** A Todo that starts at a fixed time of a day-long period must end within it, or it is late from the day it is made. */
function checkFixedTimeFits(series: Series): void {
  if (series.fixedTime === null || !hasOneDayPeriod(series.rule, series.startsOn)) return;
  const [hour, minute] = series.fixedTime.split(":").map(Number);
  const estimate = series.template.estimateMin || ownerSettings(series.owner).defaultEstimateMin;
  if (hour! * 60 + minute! + Math.ceil(estimate / GRID_MIN) * GRID_MIN > 24 * 60) {
    throw invalid("fixedTime and the estimate must end within the day for a series that repeats on one day and the next");
  }
}

/**
 * Whom a repeat hands its Todos to, and starts, is the operator's to say. A board member names only their own employee, on their own
 * personal board, and may switch the start on only for one they name there: any other (a company employee, another person's, one the
 * repeat already had from before) stays refused in the words it always was. What the body leaves out is already on the series, and is not asked,
 * unless moving the series would carry their own employee to a board that is not their personal one.
 */
function checkMemberTemplate(write: Write, was: Series, next: Series): void {
  const { template } = next;
  const { assignee } = template;
  if (!assignee) return;
  const own = isOwnOnOwnBoard(write.db, next, assignee);
  // One the body names, even the one it already has; what the body leaves out stays as it was. And one of their own employees carried to a board
  // that is not their personal one by moving the series: it would be given the Todos there, which naming it there is refused.
  const named = isObject(write.body.template) && write.body.template.assignee !== undefined;
  const carried = next.board !== was.board && personalEmployeePerson(write.db, assignee) !== undefined;
  if ((named || carried) && !own) throw invalid("template.assignee is the operator's to set");
  if (template.autoStart === true && was.template.autoStart !== true && !own) throw invalid("template.autoStart is the operator's to set");
}

/** Whether this employee is the series' person's own, and the series is on that person's own personal board. */
function isOwnOnOwnBoard(db: DatabaseType, { owner, board }: Series, assignee: string): boolean {
  return personalBoardFor(db, owner) === board && isOwnEmployeeOf(db, assignee, owner);
}

/** What a changed template asks of its board: whom the Todos go to, and whom it starts. */
function checkTemplate(write: Write, was: Series, next: Series, operator: boolean): void {
  if (!operator) checkMemberTemplate(write, was, next);
  const { assignee } = next.template;
  if (assignee && (assignee !== was.template.assignee || next.board !== was.board)) checkTemplateAssignee(write, assignee, next.board);
  checkAutoStart(write, was, next);
}

/** Whoever each Todo is handed to must be able to hold one there, as for a Todo made by hand. */
function checkTemplateAssignee(write: Write, assignee: string, board: string): void {
  const checked = checkAssignee(orgRegistry(write.r.deps.getConfig()), assignee, { operator: true });
  if (!checked.ok) throw invalid(`template.assignee: ${checked.error}`);
  const refused = holdRefusal(assignee, "its Todos", board);
  if (refused) throw invalid(`template.assignee: ${refused}`);
}

/**
 * A repeat that starts its employee needs one to start (400), and on a personal board that employee must be of its department
 * (409 `personal_board`). Judged when saved, and again each time a Todo is started (gateway/series-start.ts).
 */
function checkAutoStart(write: Write, was: Series, next: Series): void {
  const { template } = next;
  if (template.autoStart !== true) return;
  if (!template.assignee) throw invalid("template.autoStart needs template.assignee: the agent to start on each one. To hand the Todos to nobody, switch autoStart off in the same save");
  const changed = was.template.autoStart !== true || was.template.assignee !== template.assignee || was.board !== next.board;
  if (!changed) return;
  if (isPersonalDepartment(write.db, next.board)) {
    const standing = employeeStanding(write.db, template.assignee);
    if (standing.kind !== "personal" || standing.department !== next.board) {
      throw new CalendarError(409, PERSONAL_BOARD_CODE, `A repeating Todo on a personal board starts only an agent of that board's department, and "${template.assignee}" is not one`);
    }
  }
  // As delegating to it is: a person's own employee is named only by its person, and by the chats that act for them alone. At the fire
  // the starter is only the repeating Todo, so who is behind this save is judged now.
  const unreached = reachRefusalFor(write.db, template.assignee, starterOfReader(write.r.deps.visibility().reader));
  if (unreached) throw new CalendarError(409, unreached.code, unreached.message);
}

const author = (write: Write, owner: string) => authorOf(write.caller, owner, readReason(write.body.reason));

/** What a new series needs said. A repeat under a Todo is on that Todo's board, so it need not name one. */
function requireFields(body: Body): void {
  const parented = body.parentId !== undefined && body.parentId !== null;
  for (const field of ["board", "template", "rule", "kind"]) {
    if (body[field] === undefined && !(field === "board" && parented)) throw invalid(`${field} is required`);
  }
}

/** Everybody recorded for the repeat a new one is made from. One that is gone, or that the caller may not read, cannot be told. */
function sourceWriters({ r, db, caller }: Write, id: string): TextWriters {
  const source = readSeries(db, id);
  const readable = source && source.endedAt === null && readsBoardOf(r, db, caller, source) && resolveCalendarOwner(caller, source.owner).ok;
  return readable ? writersNow(db, { kind: "series", ref: id }, seriesText(source)) : UNRECORDED_WRITERS;
}

/**
 * Who wrote a new repeat's words (specs/025-notes-canvas, FR-030). One made from another names it in `copyOf` (Add another
 * time), and takes its writers with whoever makes it, who may never have read what it says. The app always sends `copyOf`,
 * empty for none, so a person's request without it may come from an older page that copied and could not say.
 */
function newSeriesWriters(write: Write): TextWriters {
  const maker = write.r.deps.writers?.() ?? UNRECORDED_WRITERS;
  const copyOf = write.r.route.url.searchParams.get("copyOf");
  if (copyOf) return [...maker, ...sourceWriters(write, copyOf)];
  const olderPage = copyOf === null && write.caller.kind === "person" && !write.caller.gateway;
  return olderPage ? [...maker, ...UNRECORDED_WRITERS] : maker;
}

async function createSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  onlyFields(write.body, [...SERIES_FIELDS, "orders"]);
  requireFields(write.body);
  const ops = readOrders(write.body, true);
  const config = r.deps.getConfig();
  if (readCalendarOwner(write.db, owner)?.enabled !== true) {
    throw new CalendarError(409, "calendar_owner_off", "Turn that calendar on before it repeats Todos");
  }
  const now = Date.now();
  const zone = ownerTimeZone(write.db, owner, config);
  const created = new Date(now).toISOString();
  const blank: Series = {
    id: newSeriesId(), owner, board: "", parentId: null, template: { title: "" }, rule: { freq: "daily", interval: 1 }, fixedTime: null,
    kind: "must_do", stackLimit: ownerSettings(owner).stackLimit, leadMin: DEFAULT_LEAD_MIN, startsOn: localDate(now, zone),
    endsOn: null, owedFrom: localDate(now, zone), paused: false, endedAt: null, createdBy: authorOf(write.caller, owner).actor, createdAt: created, updatedAt: created,
  };
  const filled = applyBody(write, blank, now);
  const series = { ...filled, owedFrom: runningPeriodStart(filled.rule, filled.startsOn, localDate(now, zone)) };
  const writers = newSeriesWriters(write);
  saveSeries(write, owner, (set) => {
    writeSeries(write.db, set, series, writers);
    return orderSeries(write, series, ops, set);
  });
  const version = changeVersion(write.db, "series", series.id);
  sweepOneSeries({ db: write.db, config, now }, series.id);
  json(r.res, { series: viewFor(r, write.db, write.caller, readSeries(write.db, series.id)!, tellingAt(r, write.db, write.caller, now)), version }, 201);
}

/**
 * What the owner may change of a series whose board they no longer read: pause it, or move it to a board of theirs with
 * a title of their own, since they cannot be shown the words it has.
 */
function checkUnreadableChange(body: Body, series: Series): void {
  const moves = body.board !== undefined && body.board !== series.board && isObject(body.template);
  const pauses = Object.keys(body).every((field) => ["paused", "reason", "owner"].includes(field));
  if (moves || pauses) return;
  throw new CalendarError(409, "calendar_board_unreadable", "You can no longer read its board: move it to a board of yours with a new title, pause it, or delete it");
}

/** A series takes its words to the board it moves to, so moving one is held to the rule for moving a Todo (FR-073). */
function checkBoardMove(write: Write, { series, readable }: Named, to: string): void {
  if (to === series.board) return;
  const confirmed = write.body.confirm !== undefined && readBool(write.body.confirm, "confirm");
  // One its owner cannot read leaves its words behind.
  const refused = write.r.deps.boardMove({ from: readable ? series.board : null, to }, confirmed);
  if (refused) throw new CalendarError(refused.status, refused.body.code, refused.body.error);
}

/** Whether a body changes the series itself, and not its orders alone. */
const editsSeries = (body: Body): boolean => body.orders === undefined || SERIES_FIELDS.some((field) => field !== "owner" && body[field] !== undefined);

/** The series as a body's fields leave it, held to what moving it takes. */
function changedSeries(write: Write, named: Named, now: number): Series {
  const { series, readable } = named;
  const changed = applyBody(write, series, now, readable ? series.template : undefined);
  checkBoardMove(write, named, changed.board);
  const today = localDate(now, ownerTimeZone(write.db, series.owner, write.r.deps.getConfig()));
  return { ...changed, owedFrom: owedFromAfter(write.db, series, changed, today) };
}

async function patchSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const named = write && namedSeries(write);
  if (!write || !named) return;
  const { series, readable } = named;
  onlyFields(write.body, [...SERIES_FIELDS, "orders", "reason", "confirm"]);
  if (!readable) checkUnreadableChange(write.body, series);
  if (write.body.owner !== undefined && write.body.owner !== series.owner) throw invalid("A repeating Todo stays on its calendar: leave owner out");
  const ops = readOrders(write.body, false);
  const now = Date.now();
  const next = editsSeries(write.body) ? changedSeries(write, named, now) : undefined;
  const ctx = { db: write.db, config: r.deps.getConfig(), now };
  settleBeforeChange(ctx);
  saveSeries(write, series.owner, (set) => {
    if (next) writeSeries(write.db, set, next, r.deps.writers?.());
    // Judged on the series as this save leaves it: one that now starts an agent takes no order.
    return orderSeries(write, next ?? series, ops, set);
  });
  const version = changeVersion(write.db, "series", series.id);
  if (next) rearmAfterChange(ctx, series, readSeries(write.db, series.id)!);
  sweepOneSeries({ ...ctx, afterSave: true }, series.id, { changedBy: author(write, series.owner) });
  json(r.res, { series: viewFor(r, write.db, write.caller, readSeries(write.db, series.id)!, tellingAt(r, write.db, write.caller, now)), version });
}

async function removeSeries(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  const named = write && namedSeries(write);
  if (!write || !named) return;
  const { series } = named;
  const query = r.route.url.searchParams.get("closeOpen");
  const closeOpen = write.body.closeOpen !== undefined ? readBool(write.body.closeOpen, "closeOpen") : query === "true";
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  // Whatever skipping on its own would refuse this caller is left open: a board they may not read or write, live work.
  const visibility = r.deps.visibility();
  const mayClose = closeOpen ? (todoId: string) => visibility.canReadTodo(todoId) && r.deps.mayClose(todoId) && r.deps.liveWork(todoId) === undefined : undefined;
  const by = authorOf(write.caller, series.owner, reason);
  const ctx = { db: write.db, config: r.deps.getConfig(), now: Date.now() };
  const ended = settleAround(ctx, series.id, by, () => endSeries(write.db, by, series, mayClose));
  json(r.res, { deleted: true, ...ended });
}

function listOwnSeries(r: CalendarRequest): void {
  const caller = r.deps.caller();
  const owner = caller && ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return;
  const db = initDb();
  const visibility = r.deps.visibility();
  const board = r.route.url.searchParams.get("board");
  const parent = r.route.url.searchParams.get("parentId");
  // A session is shown a private board's series only when it names the board. A person is asked only for their own, and
  // sees that one on a board they lost is there, without its words, so they can move or delete it.
  const hidden = new Set(caller.kind === "session" ? visibility.hiddenBoards(board ? new Set([board]) : new Set()) : []);
  const telling = tellingAt(r, db, caller, Date.now());
  const asked = seriesProjectAsked(r.route.url);
  const series = (parent === null ? listSeries(db, owner) : listSeriesUnder(db, owner, parent))
    // Asking for a board that is not named to the caller would say which repeats are on it.
    .filter((row) => !hidden.has(row.board) && (board === null || (row.board === board && visibility.mayNameBoard(board))))
    .map((row) => viewFor(r, db, caller, row, telling))
    // A ref asks for one project's repeats, or with a dash for those in none; a withheld one says neither.
    .filter((view) => !asked || (!view.private && (view.project?.id ?? null) === asked.projectId));
  // For a person's picker: a session names its board.
  const boards = caller.kind === "person" ? { boards: boardsFor(db, r.deps.getConfig(), owner, visibility) } : {};
  json(r.res, { owner, series, ...boards });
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
  // Skipping closes the Todo: it takes what editing it takes.
  requireTodoWrite(r, item, "close");
  const live = r.deps.liveWork(item.id);
  if (live) throw new CalendarError(409, LIVE_WORK_REFUSALS[live].code, LIVE_WORK_REFUSALS[live].message);
  const skipped = skipByHand(write.db, authorOf(write.caller, series.owner, readReason(write.body.reason)), item.id);
  if (!skipped.ok) {
    if (skipped.refusal === "not_open") throw new CalendarError(409, "calendar_occurrence_closed", "That occurrence is already closed");
    if (skipped.refusal === "open_sub_todos") throw new CalendarError(409, "calendar_occurrence_sub_todos", "That occurrence has open sub-Todos: close them first");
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
