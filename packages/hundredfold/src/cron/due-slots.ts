import { createRequire } from "node:module";

/** The scheduler's own reading of a schedule into field lists (seconds first), so both agree on what it says. */
const TimeMatcher = createRequire(import.meta.url)("node-cron/src/time-matcher.js") as
  new (schedule: string) => { expressions: string[] };

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
/** A zone's offset only ever changes on one of these boundaries, so it is looked up once for each. */
const BLOCK_MS = 15 * MINUTE_MS;
export const DAY_MS = 24 * 60 * MINUTE_MS;

/** The scheduled times of a window, as instants in milliseconds. */
export interface DueSlots {
  oldest: number;
  newest: number;
  count: number;
}

export interface DueScan {
  due: DueSlots | null;
  /** The window began longer ago than is looked back, so its start was left out. */
  cutShort: boolean;
}

interface Fields {
  seconds: number[];
  minutes: Set<string>;
  hours: Set<string>;
  days: Set<string>;
  months: Set<string>;
  weekdays: Set<string>;
}

function fieldsOf(schedule: string): Fields {
  const [seconds = [], minutes, hours, days, months, weekdays] = new TimeMatcher(schedule).expressions.map((field) => field.split(","));
  return {
    seconds: [...new Set(seconds.map(Number))].filter((second) => Number.isInteger(second) && second >= 0 && second < 60).sort((a, b) => a - b),
    minutes: new Set(minutes),
    hours: new Set(hours),
    days: new Set(days),
    months: new Set(months),
    weekdays: new Set(weekdays),
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** How far the zone's wall clock is ahead of UTC at a whole second. No zone means the host's. */
function offsetOf(timezone: string | undefined, at: number): number {
  if (!timezone) return -new Date(at).getTimezoneOffset() * MINUTE_MS;
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterFor(timezone).formatToParts(at)) parts[part.type] = Number(part.value);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!) - at;
}

/** `offsetOf`, asked once per block of one scan. */
function offsetReader(timezone: string | undefined): (at: number) => number {
  const known = new Map<number, number>();
  return (at) => {
    const block = Math.floor(at / BLOCK_MS) * BLOCK_MS;
    let offset = known.get(block);
    if (offset === undefined) known.set(block, (offset = offsetOf(timezone, block)));
    return offset;
  };
}

/** Whether the wall clock already showed this time once, because it has since been put back. */
function isSecondPass(at: number, offsetAt: (at: number) => number): boolean {
  const offset = offsetAt(at);
  const before = offsetAt(at - DAY_MS);
  return before > offset && offsetAt(at - (before - offset)) === before;
}

/** Whether the date and hour of a wall-clock time are scheduled ones. */
function matchesHour(fields: Fields, wall: number): boolean {
  const date = new Date(wall);
  return fields.hours.has(String(date.getUTCHours()))
    && fields.days.has(String(date.getUTCDate()))
    && fields.months.has(String(date.getUTCMonth() + 1))
    && fields.weekdays.has(String(date.getUTCDay()));
}

/** The start of each minute in `[from, to]` whose wall-clock time in `timezone` is a scheduled one. */
function* scheduledMinutes(fields: Fields, timezone: string | undefined, from: number, to: number): Generator<number> {
  const offsetAt = offsetReader(timezone);
  for (let minute = Math.floor(from / MINUTE_MS) * MINUTE_MS; minute <= to; minute += MINUTE_MS) {
    const wall = minute + offsetAt(minute);
    if (!matchesHour(fields, wall)) {
      // The wall clock's date and hour hold for a whole block, so the rest of this one cannot match either.
      minute = Math.floor(minute / BLOCK_MS) * BLOCK_MS + BLOCK_MS - MINUTE_MS;
      continue;
    }
    if (!fields.minutes.has(String(Math.floor(wall / MINUTE_MS) % 60))) continue;
    if (timezone && isSecondPass(minute, offsetAt)) continue;
    yield minute;
  }
}

/**
 * The scheduled times of `schedule` in `(after, now]`, leaving out any more than `lookback` milliseconds old, read on the wall clock of `timezone` (the host's when there is none).
 * A time the clock skips in spring is none. A time it shows twice in autumn counts once for a named zone and twice for the
 * host's, which is what the live scheduler does with each.
 *
 * The wall clock is worked out here and not by node-cron, which rebuilds it through a string the host's own clock changes
 * can move when the host and the job are in different zones.
 */
export function dueSlots(
  schedule: string,
  timezone: string | undefined,
  { after, now, lookback, firstOnly = false }: { after: number; now: number; lookback: number; firstOnly?: boolean },
): DueScan {
  const from = Math.max(after, now - lookback);
  const cutShort = from > after;
  const fields = fieldsOf(schedule);
  let due: DueSlots | null = null;
  for (const minute of scheduledMinutes(fields, timezone, from, now)) {
    for (const second of fields.seconds) {
      const at = minute + second * SECOND_MS;
      if (at <= from || at > now) continue;
      due ??= { oldest: at, newest: at, count: 0 };
      due.newest = at;
      due.count += 1;
      if (firstOnly) return { due, cutShort };
    }
  }
  return { due, cutShort };
}
