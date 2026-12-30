/**
 * Calendar time (specs/013-todo-calendar): zones are IANA names, instants are UTC, and a date is `YYYY-MM-DD`
 * read in some zone. Zone arithmetic is done with `Intl`, so the gateway takes no date library.
 *
 * A wall time that a clock change skips reads as the first valid instant after it (spec, "Edge cases"), and one
 * a change repeats takes the first of its two instants. So a later wall time never names an earlier instant,
 * and a range of hours can never turn inside out.
 *
 * The placer imports this file, so it imports nothing and reads no clock (placer/__tests__/purity.test.ts).
 */

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
/** How far back the owner's calendar in Google is written, and read. Older events are left as they are. */
export const LOOK_BACK_MS = 7 * DAY_MS;
const DAY_MIN = 24 * 60;
/** Every zone transition since 1970 falls on a quarter hour, so an offset holds across one. */
const OFFSET_STEP = 15;

/** Placement is in whole 5-minute steps (FR-029). */
export const GRID_MIN = 5;
const GRID_MS = GRID_MIN * MINUTE_MS;

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A weekly pattern of hour ranges, `{"mon": [["09:00", "17:30"]]}`: ranges sorted and not overlapping. */
export type Weekly = Partial<Record<Weekday, Array<[string, string]>>>;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let found = formatters.get(zone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(zone, found);
  }
  return found;
}

/** The canonical spelling of an IANA zone name, or undefined when it names no zone. */
export function canonicalTimeZone(value: unknown): string | undefined {
  // `Intl` also takes fixed offsets such as "+01:00", which are not zones: they have no clock changes to follow.
  if (typeof value !== "string" || !value || /^[+-]/.test(value)) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export const isTimeZone = (value: unknown): boolean => canonicalTimeZone(value) !== undefined;

export const hostTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export interface WallTime { year: number; month: number; day: number; hour: number; minute: number; second: number }

/** The clock in `zone` at an instant. */
export function wallTime(instant: number, zone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatterFor(zone).formatToParts(instant)) {
    if (type !== "literal") parts[type] = Number(value);
  }
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour!, minute: parts.minute!, second: parts.second! };
}

const utcOf = (w: WallTime): number => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

const dateOf = (w: Pick<WallTime, "year" | "month" | "day">): string => `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;

/** A real calendar date in `YYYY-MM-DD` form. */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

// A placement turns the same few hundred dates into numbers and back tens of thousands of times.
const dayNumbers = new Map<string, number>();
const dates = new Map<number, string>();

/** Whole days since 1970-01-01 for a calendar date, ignoring zones. */
export function dayNumber(date: string): number {
  let found = dayNumbers.get(date);
  if (found === undefined) {
    const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
    found = Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
    dayNumbers.set(date, found);
  }
  return found;
}

export function dateOfDay(day: number): string {
  let date = dates.get(day);
  if (date === undefined) {
    date = new Date(day * DAY_MS).toISOString().slice(0, 10);
    dates.set(day, date);
  }
  return date;
}

export const addDays = (date: string, days: number): string => dateOfDay(dayNumber(date) + days);

// 1970-01-01 was a Thursday.
export const weekdayOf = (date: string): Weekday => WEEKDAYS[(((dayNumber(date) + 4) % 7) + 7) % 7]!;

/** The date in `zone` at an instant. */
export const localDate = (instant: number, zone: string): string => dateOf(wallTime(instant, zone));

/** Instants as whole minutes since 1970, which is what the placer counts in. */
export const toMin = (instant: string): number => Math.floor(Date.parse(instant) / MINUTE_MS);
export const toInstant = (min: number): string => new Date(min * MINUTE_MS).toISOString();

/** `"17:30"` as minutes after midnight. */
export function clockMin(clock: string): number {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);
  return hours * 60 + minutes;
}

export interface LocalTime {
  date: string;
  /** Minutes after local midnight. */
  minute: number;
}

/** Reading an offset through `Intl` is the slow part, and an offset never changes, so every zone shares them. */
const offsetsByZone = new Map<string, Map<number, number>>();

function offsetsFor(zone: string): Map<number, number> {
  let offsets = offsetsByZone.get(zone);
  if (!offsets) {
    offsets = new Map();
    offsetsByZone.set(zone, offsets);
  }
  return offsets;
}

/** One IANA zone's clock, in whole minutes. */
export class Zone {
  private readonly offsets: Map<number, number>;
  private readonly midnights = new Map<string, number>();

  constructor(readonly name: string) {
    this.offsets = offsetsFor(name);
  }

  /** Minutes to add to an instant to get this zone's wall clock. */
  private offset(min: number): number {
    const step = Math.floor(min / OFFSET_STEP);
    let offset = this.offsets.get(step);
    if (offset === undefined) {
      const at = step * OFFSET_STEP * MINUTE_MS;
      offset = (utcOf(wallTime(at, this.name)) - at) / MINUTE_MS;
      this.offsets.set(step, offset);
    }
    return offset;
  }

  private wall(min: number): number {
    return min + this.offset(min);
  }

  local(min: number): LocalTime {
    const wall = this.wall(min);
    const day = Math.floor(wall / DAY_MIN);
    return { date: dateOfDay(day), minute: wall - day * DAY_MIN };
  }

  dateOf(min: number): string {
    return this.local(min).date;
  }

  /** The instant a wall-clock time names. */
  at(date: string, minute: number): number {
    const wall = dayNumber(date) * DAY_MIN + minute;
    const before = wall - this.offset(wall - DAY_MIN);
    const after = wall - this.offset(wall + DAY_MIN);
    const valid = [before, after].filter((min) => this.wall(min) === wall);
    if (valid.length > 0) return Math.min(...valid);
    return this.transition(Math.min(before, after), Math.max(before, after));
  }

  /** Whether the clock never reads this time, being put forward past it. */
  skips(date: string, minute: number): boolean {
    return this.wall(this.at(date, minute)) !== dayNumber(date) * DAY_MIN + minute;
  }

  /** The first instant in (low, high] on the far side of the offset change between them. */
  private transition(low: number, high: number): number {
    const start = this.offset(low);
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (this.offset(middle) === start) low = middle;
      else high = middle;
    }
    return high;
  }

  startOfDay(date: string): number {
    let start = this.midnights.get(date);
    if (start === undefined) {
      start = this.at(date, 0);
      this.midnights.set(date, start);
    }
    return start;
  }
}

const zones = new Map<string, Zone>();

export function zoneOf(name: string): Zone {
  let zone = zones.get(name);
  if (!zone) {
    zone = new Zone(name);
    zones.set(name, zone);
  }
  return zone;
}

/** The instant at which `zone`'s clock reads `date` and `time` (`HH:MM[:SS[.sss]]`). */
export function zonedInstant(date: string, time: string, zone: string): number {
  const [clock = "", fraction = ""] = time.split(".");
  const [, , second = 0] = clock.split(":").map(Number);
  const clockOf = zoneOf(zone);
  const minute = clockMin(clock);
  const at = clockOf.at(date, minute) * MINUTE_MS;
  // A skipped minute lands on the change itself, seconds and all.
  return clockOf.skips(date, minute) ? at : at + second * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3));
}

export const startOfDay = (date: string, zone: string): number => zonedInstant(date, "00:00", zone);

/** The instants a date-only value covers in `zone`: from its start up to, not including, the next day's. */
export function dayRange(date: string, zone: string): { start: number; end: number } {
  return { start: startOfDay(date, zone), end: startOfDay(addDays(date, 1), zone) };
}

/** A date, or a date and time with or without an offset. */
export const ISO_DATE_OR_INSTANT = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})?)?$/;

const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/;

/** A date-time that names no offset, so it means nothing until read in a zone. */
export function isLocalDateTime(raw: string): boolean {
  const match = ISO_DATE_OR_INSTANT.exec(raw);
  return match !== null && match[2] !== undefined && match[3] === undefined;
}

export interface DateInput {
  /** The stored ISO instant. */
  instant: string;
  /** The value named a day with no time of day. */
  dateOnly: boolean;
  /** The day as the caller wrote it. */
  date: string;
}

/**
 * Read an ISO date, an instant with an offset, or a date-time without one, which is read in `zone` (asked for
 * only then). Dates and offset instants parse exactly as `new Date` does, as they always have; undefined when
 * the value is none of the three.
 */
export function readDateInput(raw: string, zone: () => string): DateInput | undefined {
  const match = ISO_DATE_OR_INSTANT.exec(raw);
  if (!match) return undefined;
  const [, date = "", time, offset] = match;
  if (time !== undefined && offset === undefined) {
    if (!isDate(date) || !CLOCK_TIME.test(time)) return undefined;
    return { instant: new Date(zonedInstant(date, time, zone())).toISOString(), dateOnly: false, date };
  }
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? undefined : { instant: at.toISOString(), dateOnly: time === undefined, date };
}

/** An instant moved onto the 5-minute grid. */
export function roundToGrid(instant: number, mode: "floor" | "ceil" | "nearest" = "nearest"): number {
  const round = mode === "floor" ? Math.floor : mode === "ceil" ? Math.ceil : Math.round;
  return round(instant / GRID_MS) * GRID_MS;
}

export const isOnGrid = (instant: number): boolean => instant % GRID_MS === 0;

/* ── Weekly patterns and working days ───────────────────────────────────────── */

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

function isRange(value: unknown): value is [string, string] {
  return Array.isArray(value) && value.length === 2 && value.every((time) => typeof time === "string" && CLOCK.test(time))
    && (value[0] as string) < (value[1] as string);
}

function areRanges(value: unknown): value is Array<[string, string]> {
  return Array.isArray(value) && value.every((range, i) => isRange(range) && (i === 0 || (value[i - 1] as [string, string])[1] <= range[0]));
}

/** A stored weekly pattern, or undefined when it is not one. */
export function parseWeekly(json: string): Weekly | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const sound = Object.entries(value).every(([day, ranges]) => (WEEKDAYS as readonly string[]).includes(day) && areRanges(ranges));
  return sound ? (value as Weekly) : undefined;
}

/** A day is a working day when the pattern gives it hours. */
export function workingDaysOf(weekly: Weekly): (date: string) => boolean {
  return (date) => (weekly[weekdayOf(date)]?.length ?? 0) > 0;
}

/** The longest run of non-working days a search steps over before giving up: a pattern with no working day. */
const MAX_SCAN_DAYS = 3660;

/** Working days after `from` up to and including `to`; negative when `to` is before `from`. */
export function countWorkingDays(from: string, to: string, isWorking: (date: string) => boolean): number {
  if (to < from) return -countWorkingDays(to, from, isWorking);
  let count = 0;
  for (let date = from; date < to;) {
    date = addDays(date, 1);
    if (isWorking(date)) count += 1;
  }
  return count;
}

/** The date `days` working days after `date`, or before it when negative. Undefined if there is no working day to count. */
export function addWorkingDays(date: string, days: number, isWorking: (date: string) => boolean): string | undefined {
  const step = days < 0 ? -1 : 1;
  let at = date;
  let left = Math.abs(days);
  for (let scanned = 0; left > 0; scanned += 1) {
    if (scanned >= MAX_SCAN_DAYS) return undefined;
    at = addDays(at, step);
    if (isWorking(at)) left -= 1;
  }
  return at;
}

/* ── Text ───────────────────────────────────────────────────────────────────── */

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `"Fri 8 Jan"`. */
export function formatDay(date: string): string {
  const [, month = 1, day = 1] = date.split("-").map(Number);
  return `${DAY_NAMES[WEEKDAYS.indexOf(weekdayOf(date))]} ${day} ${MONTH_NAMES[month - 1]}`;
}

export const formatClock = (minute: number): string => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;

/** `45m`, `2h`, `2h 30m`: as the calendar's screens write a length, since these words are shown on them. */
export function formatDuration(min: number): string {
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}
