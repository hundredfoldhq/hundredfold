import type { Database as DatabaseType } from "better-sqlite3";
import { badRequest, json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import type { CalendarCaller } from "./caller.js";
import { commitChangeSet } from "./changes.js";
import { onlyFields, readDay, readDayBound, readInteger, readReason, readText, readTime, type Body } from "./input.js";
import { isDayRanges, isRepeatRule } from "./placement-schema.js";
import {
  deleteBusy, deleteOverride, deleteScheduleRow, newId, overrideId, readBusy, readOverride, readScheduleRow, writeBusy,
  writeOverride, writeScheduleRow, type BusyBlock, type DayOverride, type ScheduleRow,
} from "./placement-store.js";
import type { OverrideKind, PlacerRepeat } from "./placer/types.js";
import { busyReply, overrideReply } from "./privacy/calendar-replies.js";
import { liveWords, mayReadWords, wordsBoards, type WordPatch } from "./privacy/words.js";
import {
  authorOf, authorWithWords, CalendarError, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "./request.js";
import { refuseTakenName, refuseUsedSchedule } from "./schedule-rules.js";
import { ownerTimeZone } from "./store.js";
import { addDays, canonicalTimeZone, DAY_MS, parseWeekly, startOfDay } from "./time.js";

/** Busy time, time off, day overrides and schedules (contracts/calendar-api.md, "Calendar edits"). */

const MAX_BUSY_DAYS = 366;
const MAX_REPEATING_DAYS = 31;
const MAX_BUFFER_MIN = 24 * 60;
const BUSY_FIELDS = ["owner", "title", "start", "end", "allDay", "repeat", "bufferBeforeMin", "bufferAfterMin", "reason"];

interface Write {
  r: CalendarRequest;
  db: DatabaseType;
  caller: CalendarCaller;
  body: Body;
}

/** The caller and body of a write, or undefined once it is refused. */
async function writeOf(r: CalendarRequest, optional = false): Promise<Write | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const body = await (optional ? readOptionalBody : readCalendarBody)(r.req, r.res);
  return body && { r, db: initDb(), caller, body };
}

const zoneOfOwner = (write: Write, owner: string): string => ownerTimeZone(write.db, owner, write.r.deps.getConfig());

function readRepeat(value: unknown): PlacerRepeat | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("repeat must be an object or null");
  const rule = { interval: 1, ...(value as Body) };
  onlyFields(rule, ["freq", "interval", "days", "until"]);
  if (!isRepeatRule(rule)) {
    throw invalid("repeat needs freq (daily, weekly or monthly), with days that fit it, an interval of at least 1 and until as a date");
  }
  return rule as unknown as PlacerRepeat;
}

const readBuffer = (value: unknown, field: string): number | null =>
  (value === null ? null : readInteger(value, field, 0, MAX_BUFFER_MIN));

/** A busy block needs no title. One sent as null or blank takes away the one it has. */
const readTitle = (value: unknown): string | null =>
  (value === null || (typeof value === "string" && value.trim() === "") ? null : readText(value, "title"));

const namesNoTime = (body: Body): boolean => body.start === undefined && body.end === undefined && body.allDay === undefined;

/** The times a body leaves a busy block with: an all-day one covers whole days in the owner's zone. */
function busyTimes(body: Body, block: BusyBlock, zone: string): Pick<BusyBlock, "start" | "end" | "allDay"> {
  if (namesNoTime(body)) return block;
  const allDay = body.allDay === undefined ? block.allDay : body.allDay;
  if (typeof allDay !== "boolean") throw invalid("allDay must be a boolean");
  const given = { start: body.start ?? block.start, end: body.end ?? block.end };
  const start = allDay ? readDayBound(given.start, "start", zone, false) : readTime(given.start, "start", zone);
  const end = allDay ? readDayBound(given.end, "end", zone, true) : readTime(given.end, "end", zone);
  if (end <= start) throw invalid("end must be after start");
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay };
}

/** What a write does with the words of a thing's private fields (plan call C56), as it places them one by one. */
interface Placing {
  patch: WordPatch;
  /** The boards this caller's words go under; undefined when they are ordinary words. */
  boards: string[] | undefined;
  /** The fields whose words the caller sent back as they read them: left as they are. */
  kept: Set<string>;
  /** The private words of a field that this caller may read. */
  readable(field: string): string | undefined;
  /** Whether the field has private words, whoever may read them. */
  holds(field: string): boolean;
}

/** The thing is `entity`/`id`, or new when there is none yet. */
function placing(write: Write, owner: string, thing?: { entity: string; id: string }): Placing {
  const live = thing ? liveWords(write.db, thing.entity, thing.id) : new Map();
  const visibility = write.r.deps.visibility();
  return {
    patch: new Map(), boards: wordsBoards(write.db, write.caller, owner), kept: new Set(),
    holds: (field) => live.has(field),
    readable: (field) => {
      const given = live.get(field);
      return given && mayReadWords(write.db, visibility, given) ? given.words : undefined;
    },
  };
}

/**
 * Where a field's words go; undefined when the write leaves the field as it is. A caller who carries private content
 * that the calendar's other readers may not read gives them as private words (the row holds null, plan call C56);
 * anyone else's go on the row and replace any private ones. What a client sends back untouched changes nothing: the
 * private words the caller reads, or, for a caller who may not read them, none (it cannot clear what it cannot see, and
 * what the reply shows is the same either way).
 */
function placeWords(p: Placing, field: string, words: string | null | undefined): { value: string | null } | undefined {
  if (words === undefined) return undefined;
  if (words !== null && p.readable(field) === words) {
    p.kept.add(field);
    return undefined;
  }
  if (words === null && p.holds(field) && p.readable(field) === undefined) return undefined;
  const private_ = p.boards !== undefined && words !== null;
  p.patch.set(field, private_ ? { words, boards: p.boards! } : null);
  return { value: private_ ? null : words };
}

/** A reason given as null is given to clear it; one left out is left. */
const readReasonGiven = (value: unknown): string | null | undefined => (value === null ? null : readReason(value));

/** The block as the body leaves it, whole and checked. `p` collects what the write does to its private words. */
function applyBusy(body: Body, block: BusyBlock, zone: string, p: Placing): BusyBlock {
  onlyFields(body, BUSY_FIELDS);
  const next: BusyBlock = { ...block, ...busyTimes(body, block, zone) };
  const title = placeWords(p, "title", body.title === undefined ? undefined : readTitle(body.title));
  if (title) next.title = title.value;
  if (body.repeat !== undefined) next.repeat = readRepeat(body.repeat);
  if (body.bufferBeforeMin !== undefined) next.bufferBeforeMin = readBuffer(body.bufferBeforeMin, "bufferBeforeMin");
  if (body.bufferAfterMin !== undefined) next.bufferAfterMin = readBuffer(body.bufferAfterMin, "bufferAfterMin");
  const reason = placeWords(p, "reason", readReasonGiven(body.reason));
  if (reason) next.reason = reason.value;
  const days = (Date.parse(next.end) - Date.parse(next.start)) / DAY_MS;
  const longest = next.repeat ? MAX_REPEATING_DAYS : MAX_BUSY_DAYS;
  // An hour of slack for whole days across an autumn clock change.
  if (days > longest + 1 / 24) throw invalid(`a ${next.repeat ? "repeating " : ""}busy block may last at most ${longest} days`);
  return next;
}

function commitBusy(write: Write, block: BusyBlock, status: number, p: Placing): void {
  // A reason sent back as it was read is not this write's own, and it is not put in the record.
  const author = authorWithWords(write.db, write.caller, block.owner, p.kept.has("reason") ? undefined : readReason(write.body.reason));
  const version = commitChangeSet(write.db, block.owner, author, (set) => writeBusy(write.db, set, block, p.patch));
  json(write.r.res, busyReply(write.db, write.r.deps.visibility(), block, version), status);
}

function emptyBusy(write: Write, owner: string): BusyBlock {
  return {
    id: newId("busy"), owner, title: null, start: "", end: "", allDay: false, repeat: null,
    bufferBeforeMin: null, bufferAfterMin: null, createdBy: authorOf(write.caller, owner).actor, reason: null,
  };
}

async function createBusy(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  for (const field of ["start", "end"]) {
    if (write.body[field] === undefined) throw invalid(`${field} is required`);
  }
  const p = placing(write, owner);
  commitBusy(write, applyBusy(write.body, emptyBusy(write, owner), zoneOfOwner(write, owner), p), 201, p);
}

/** The stored block a route names, if this caller may use its calendar. */
function namedBusy(write: Write): BusyBlock | undefined {
  const block = readBusy(write.db, write.r.params.id!);
  if (!block) throw missing("busy block");
  return ownerFor(write.r, write.caller, block.owner) ? block : undefined;
}

async function patchBusy(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const block = write && namedBusy(write);
  if (!write || !block) return;
  if (write.body.owner !== undefined && write.body.owner !== block.owner) throw invalid("A busy block stays on its calendar: leave owner out");
  const p = placing(write, block.owner, { entity: "busy", id: block.id });
  commitBusy(write, applyBusy(write.body, block, zoneOfOwner(write, block.owner), p), 200, p);
}

async function removeBusy(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  const block = write && namedBusy(write);
  if (!write || !block) return;
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  const version = commitChangeSet(write.db, block.owner, authorWithWords(write.db, write.caller, block.owner, reason), (set) => deleteBusy(write.db, set, block));
  json(r.res, { deleted: true, version });
}

/** An all-day busy block from one date to another, both included. */
async function createTimeOff(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  onlyFields(write.body, ["owner", "from", "to", "reason"]);
  const from = readDay(write.body.from, "from");
  const to = readDay(write.body.to, "to");
  if (to < from || to > addDays(from, MAX_BUSY_DAYS - 1)) throw invalid(`to must be on or after from, at most ${MAX_BUSY_DAYS} days`);
  const zone = zoneOfOwner(write, owner);
  const p = placing(write, owner);
  const block: BusyBlock = {
    ...emptyBusy(write, owner), title: "Time off", allDay: true,
    reason: placeWords(p, "reason", readReason(write.body.reason))?.value ?? null,
    start: new Date(startOfDay(from, zone)).toISOString(), end: new Date(startOfDay(addDays(to, 1), zone)).toISOString(),
  };
  commitBusy(write, block, 201, p);
}

/* ── Day overrides ──────────────────────────────────────────────────────────── */

/** What each kind's open hours must look like, so a mask cannot be mistaken for the hours to close. */
const OVERRIDE_SHAPES: Record<OverrideKind, readonly [(ranges: Array<[string, string]>) => boolean, string]> = {
  off: [(ranges) => ranges.length === 0, "off takes no ranges: the whole day is closed"],
  start_later: [(ranges) => ranges.length === 1 && ranges[0]![0] !== "00:00" && ranges[0]![1] === "24:00",
    'start_later keeps one range open, from the start time to 24:00: [["11:00","24:00"]]'],
  stop_early: [(ranges) => ranges.length === 1 && ranges[0]![0] === "00:00" && ranges[0]![1] !== "24:00",
    'stop_early keeps one range open, from 00:00 to the stop time: [["00:00","15:00"]]'],
  block: [(ranges) => ranges.length > 0, 'block keeps open the hours around what is blocked: [["00:00","13:00"],["15:00","24:00"]]'],
};

/** An override's `ranges` are the parts of the day that stay open, for every schedule; it never adds hours. */
function readOverrideBody(body: Body): Pick<DayOverride, "kind" | "ranges"> {
  onlyFields(body, ["owner", "kind", "ranges", "reason"]);
  const kind = body.kind as OverrideKind;
  if (!Object.hasOwn(OVERRIDE_SHAPES, kind as string)) throw invalid("kind must be start_later, stop_early, block or off");
  const ranges = body.ranges ?? [];
  if (!isDayRanges(ranges)) throw invalid('ranges must be sorted, separate ["HH:MM","HH:MM"] pairs: the hours left open');
  const [fits, wanted] = OVERRIDE_SHAPES[kind];
  if (!fits(ranges)) throw invalid(wanted);
  return { kind, ranges };
}

async function putOverride(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  const date = readDay(r.params.date, "date");
  const reason = readReason(write.body.reason);
  // Replacing a day's change replaces its reason, so a private one goes unless this write gives one.
  const p = placing(write, owner, { entity: "override", id: overrideId(owner, date) });
  const given = placeWords(p, "reason", reason ?? null);
  const author = authorWithWords(write.db, write.caller, owner, p.kept.has("reason") ? undefined : reason);
  const override: DayOverride = { owner, date, ...readOverrideBody(write.body), reason: given?.value ?? null, createdBy: author.actor };
  const version = commitChangeSet(write.db, owner, author, (set) => writeOverride(write.db, set, override, p.patch));
  json(r.res, overrideReply(write.db, r.deps.visibility(), override, version));
}

async function resetDay(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  const owner = write && ownerFor(r, write.caller, write.body.owner ?? r.route.url.searchParams.get("owner") ?? undefined);
  if (!write || !owner) return;
  const override = readOverride(write.db, owner, readDay(r.params.date, "date"));
  if (!override) throw missing("override on that date");
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  const version = commitChangeSet(write.db, owner, authorWithWords(write.db, write.caller, owner, reason), (set) => deleteOverride(write.db, set, override));
  json(r.res, { deleted: true, version });
}

/* ── Schedules ──────────────────────────────────────────────────────────────── */

const SCHEDULE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function readScheduleBody(body: Body): Pick<ScheduleRow, "name" | "timeZone" | "weekly"> {
  onlyFields(body, ["owner", "name", "timeZone", "weekly", "reason"]);
  const timeZone = body.timeZone === undefined || body.timeZone === null ? null : canonicalTimeZone(body.timeZone);
  if (timeZone === undefined) throw invalid("timeZone must be an IANA time zone or null");
  const weekly = parseWeekly(JSON.stringify(body.weekly ?? null));
  if (!weekly) throw invalid('weekly must map weekdays to sorted, separate ["HH:MM","HH:MM"] ranges');
  return { name: readText(body.name, "name", 80), timeZone, weekly };
}

/** The owner of the schedule a route writes: the stored one's, else the one the body names. */
function scheduleOwner(write: Write, stored: ScheduleRow | undefined): string | undefined {
  if (stored && write.body.owner !== undefined && write.body.owner !== stored.owner) {
    throw new CalendarError(403, "calendar_owner_forbidden", "That schedule is another calendar's");
  }
  return ownerFor(write.r, write.caller, stored?.owner ?? write.body.owner);
}

async function putSchedule(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  if (!write) return;
  const id = r.params.id!;
  if (!SCHEDULE_ID.test(id)) return badRequest(r.res, "a schedule id is up to 64 letters, digits, - and _");
  const stored = readScheduleRow(write.db, id);
  const owner = scheduleOwner(write, stored);
  if (!owner) return;
  const schedule: ScheduleRow = { id, owner, ...readScheduleBody(write.body) };
  refuseTakenName(write.db, schedule);
  const version = commitChangeSet(write.db, owner, authorOf(write.caller, owner, readReason(write.body.reason)), (set) =>
    writeScheduleRow(write.db, set, schedule));
  const { owner: _owner, ...view } = schedule;
  json(r.res, { schedule: view, version });
}

async function removeSchedule(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  if (!write) return;
  const schedule = readScheduleRow(write.db, r.params.id!);
  if (!schedule) throw missing("schedule");
  if (!ownerFor(r, write.caller, schedule.owner)) return;
  refuseUsedSchedule(write.db, schedule);
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  const version = commitChangeSet(write.db, schedule.owner, authorOf(write.caller, schedule.owner, reason), (set) =>
    deleteScheduleRow(write.db, set, schedule));
  json(r.res, { deleted: true, version });
}

export const BUSY_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: "/api/calendar/busy", run: createBusy },
  { method: "PATCH", pattern: "/api/calendar/busy/:id", run: patchBusy },
  { method: "DELETE", pattern: "/api/calendar/busy/:id", run: removeBusy },
  { method: "POST", pattern: "/api/calendar/time-off", run: createTimeOff },
  { method: "PUT", pattern: "/api/calendar/overrides/:date", run: putOverride },
  { method: "DELETE", pattern: "/api/calendar/overrides/:date", run: resetDay },
  { method: "PUT", pattern: "/api/calendar/schedules/:id", run: putSchedule },
  { method: "DELETE", pattern: "/api/calendar/schedules/:id", run: removeSchedule },
];
