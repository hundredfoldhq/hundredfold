import { USAGE_MAX_BUCKETS, type UsageBucketSize } from "../shared/usage-analytics-wire.js";

/**
 * The buckets of a usage analytics range, cut at the local midnights of an IANA time zone.
 *
 * Bounds are computed here, in JS, because SQLite has no time zones: a day is 23 or 25 hours long where the zone
 * changes its clock, and only `Intl` knows when. Each bucket is the half-open instant range `[lo, hi)` in epoch
 * milliseconds, and its labels are the first and last local day it holds.
 */

export interface UsageBucketPlan {
  /** First local day, YYYY-MM-DD. */
  start: string;
  /** Last local day, inclusive. */
  end: string;
  /** First instant of `start`, epoch ms. */
  lo: number;
  /** First instant after `end`, epoch ms. */
  hi: number;
}

export type UsageRangeProblem = { error: string };

const DAY_MS = 86_400_000;
/** Dates before this have no data and a zone's pre-standard-time offsets are not worth planning for. */
const MIN_YEAR = 1970;
const MAX_YEAR = 9999;

/** Days since 1970-01-01 of a civil date (proleptic Gregorian). */
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function civilFromDays(days: number): { y: number; m: number; d: number } {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

const pad = (n: number, width: number): string => String(n).padStart(width, "0");
const label = (days: number): string => {
  const { y, m, d } = civilFromDays(days);
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
};

/** A `YYYY-MM-DD` that names a real day in the supported years, as a day number; undefined otherwise. */
export function parseLocalDay(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1) return undefined;
  const days = daysFromCivil(y, m, d);
  return label(days) === value ? days : undefined;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The zone's formatter, or undefined when `Intl` does not know it. Offsets such as `+01:00` are not IANA zones. */
function formatterFor(timeZone: string): Intl.DateTimeFormat | undefined {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  if (!timeZone || timeZone.length > 64 || /^[+-]/.test(timeZone)) return undefined;
  try {
    const made = new Intl.DateTimeFormat("en-US", {
      timeZone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    if (formatters.size > 64) formatters.clear();
    formatters.set(timeZone, made);
    return made;
  } catch {
    return undefined;
  }
}

export function isKnownTimeZone(timeZone: string): boolean {
  return formatterFor(timeZone) !== undefined;
}

interface LocalClock {
  day: number;
  /** Local wall-clock time as if it were UTC, in ms. */
  wall: number;
}

function localClock(formatter: Intl.DateTimeFormat, instant: number): LocalClock {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(instant)) if (part.type !== "literal") parts[part.type] = Number(part.value);
  const day = daysFromCivil(parts.year!, parts.month!, parts.day!);
  return { day, wall: day * DAY_MS + (parts.hour! * 3600 + parts.minute! * 60 + parts.second!) * 1000 };
}

/**
 * The first instant that falls on `day` or later in the zone. Normally that is its local midnight; where midnight
 * does not exist (a clock that skips it) it is the first instant after the gap; and where the whole day does not
 * exist, the start of the next day, which leaves an empty bucket rather than a wrong one.
 */
function startOfLocalDay(formatter: Intl.DateTimeFormat, day: number): number {
  const utcMidnight = day * DAY_MS;
  // The offset at UTC midnight is the right one except on a clock-change day: check the guess, then search.
  const guess = utcMidnight - (localClock(formatter, utcMidnight).wall - utcMidnight);
  if (localClock(formatter, guess).day === day && localClock(formatter, guess - 1).day < day) return guess;
  // No zone is further than 15 hours from UTC, so the answer is in [utcMidnight - 15h, utcMidnight + 15h].
  let lo = utcMidnight - 15 * 3_600_000;
  let hi = utcMidnight + 15 * 3_600_000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (localClock(formatter, mid).day >= day) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** How many days `size` buckets of the range hold at most, so a huge range is refused before any bound is computed. */
function bucketCount(first: number, last: number, size: UsageBucketSize): number {
  if (size === "day") return last - first + 1;
  if (size === "week") {
    const mondayOf = (days: number) => days - ((days + 3) % 7 + 7) % 7; // 1970-01-01 was a Thursday
    return (mondayOf(last) - mondayOf(first)) / 7 + 1;
  }
  const a = civilFromDays(first);
  const b = civilFromDays(last);
  return (b.y - a.y) * 12 + (b.m - a.m) + 1;
}

/** The local-day ranges of each bucket: the first starts at `from` and the last ends at `to`, wherever they fall. */
function dayRanges(first: number, last: number, size: UsageBucketSize): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = first;
  while (start <= last) {
    let end: number;
    if (size === "day") end = start;
    else if (size === "week") end = start + (6 - (((start + 3) % 7) + 7) % 7); // up to the Sunday
    else {
      const { y, m } = civilFromDays(start);
      end = (m === 12 ? daysFromCivil(y + 1, 1, 1) : daysFromCivil(y, m + 1, 1)) - 1;
    }
    end = Math.min(end, last);
    ranges.push([start, end]);
    start = end + 1;
  }
  return ranges;
}

/**
 * The buckets of `from`..`to` (local days, inclusive) in `timeZone`, or the reason the range is refused.
 * The answer is never longer than `USAGE_MAX_BUCKETS`.
 */
export function planUsageBuckets(from: string, to: string, timeZone: string, size: UsageBucketSize): UsageBucketPlan[] | UsageRangeProblem {
  const first = parseLocalDay(from);
  if (first === undefined) return { error: "from must be a day, YYYY-MM-DD" };
  const last = parseLocalDay(to);
  if (last === undefined) return { error: "to must be a day, YYYY-MM-DD" };
  if (first > last) return { error: "from must not be after to" };
  const formatter = formatterFor(timeZone);
  if (!formatter) return { error: "tz must be an IANA time zone, such as Europe/London" };
  const count = bucketCount(first, last, size);
  if (count > USAGE_MAX_BUCKETS) {
    return { error: `The range holds ${count} ${size} buckets, more than the ${USAGE_MAX_BUCKETS} allowed: choose a wider bucket or a shorter range` };
  }
  const ranges = dayRanges(first, last, size);
  const starts = ranges.map(([start]) => startOfLocalDay(formatter, start));
  const afterLast = startOfLocalDay(formatter, last + 1);
  return ranges.map(([start, end], index) => ({
    start: label(start),
    end: label(end),
    lo: starts[index]!,
    hi: index + 1 < ranges.length ? starts[index + 1]! : afterLast,
  }));
}
