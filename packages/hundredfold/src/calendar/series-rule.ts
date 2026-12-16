import { addDays, dayNumber, WEEKDAYS, weekdayOf, type Weekday } from "./time.js";

/**
 * When a repeating series has a period (FR-040, assumption A8): daily, weekly on chosen days, monthly on a day, every
 * N days, weeks or months. Everything here works on local calendar dates in the owner's zone and never on instants,
 * so a daylight-saving change cannot move a period: the caller turns a date into the instant it starts in its zone.
 */

export interface SeriesRule {
  freq: "daily" | "weekly" | "monthly";
  interval: number;
  /** Weekly: the weekdays; the weekday of the series' first date when left out. */
  days?: Weekday[];
  /** Monthly: the day of the month, 1 to 31, held to the month's last day; the first date's day when left out. */
  monthDay?: number;
}

export const MAX_INTERVAL = 99;

const isInterval = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_INTERVAL;

const isWeekdays = (days: unknown): boolean =>
  Array.isArray(days) && days.length > 0 && days.length <= 7 && new Set(days).size === days.length && days.every((day) => WEEKDAYS.includes(day as Weekday));

const isMonthDay = (day: unknown): boolean => Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 31;

/** Whether the rest of the rule fits its frequency: weekly names weekdays, monthly a day, daily neither. */
function fitsFrequency(freq: unknown, days: unknown, monthDay: unknown): boolean {
  if (freq === "daily") return days === undefined && monthDay === undefined;
  if (freq === "weekly") return monthDay === undefined && (days === undefined || isWeekdays(days));
  return freq === "monthly" && days === undefined && (monthDay === undefined || isMonthDay(monthDay));
}

export function isSeriesRule(value: unknown): value is SeriesRule {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { freq, interval, days, monthDay, ...rest } = value as Record<string, unknown>;
  return Object.keys(rest).length === 0 && isInterval(interval) && fitsFrequency(freq, days, monthDay);
}

/** Monday-based week index, so "every other week" counts calendar weeks. */
const weekNumber = (date: string): number => Math.floor((dayNumber(date) + 3) / 7);
const monthNumber = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

const daysInMonth = (date: string): number => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();

/** Whether `date` (not before `startsOn`) is the first day of a period of the rule. */
export function startsPeriod(rule: SeriesRule, startsOn: string, date: string): boolean {
  if (date < startsOn) return false;
  if (rule.freq === "daily") return (dayNumber(date) - dayNumber(startsOn)) % rule.interval === 0;
  if (rule.freq === "weekly") {
    const days = rule.days ?? [weekdayOf(startsOn)];
    return (weekNumber(date) - weekNumber(startsOn)) % rule.interval === 0 && days.includes(weekdayOf(date));
  }
  const day = Math.min(rule.monthDay ?? Number(startsOn.slice(8)), daysInMonth(date));
  return (monthNumber(date) - monthNumber(startsOn)) % rule.interval === 0 && Number(date.slice(8)) === day;
}

/** The longest stretch between two periods a valid rule can have: 99 months. */
const SEARCH_DAYS = Math.ceil(MAX_INTERVAL * 31) + 31;

/** The first period start after `date`, or undefined when the rule has none within its longest gap. */
export function nextPeriodStart(rule: SeriesRule, startsOn: string, date: string): string | undefined {
  const first = date < startsOn ? addDays(startsOn, -1) : date;
  for (let offset = 1; offset <= SEARCH_DAYS; offset++) {
    const candidate = addDays(first, offset);
    if (startsPeriod(rule, startsOn, candidate)) return candidate;
  }
  return undefined;
}

/** The longest a period of the rule lasts, in days: how far back a period still running can have started. */
function longestPeriodDays(rule: SeriesRule): number {
  return rule.interval * (rule.freq === "daily" ? 1 : rule.freq === "weekly" ? 7 : 31);
}

/** The start of the period running on `date`, or `date` itself when the first period is still to come. */
export function runningPeriodStart(rule: SeriesRule, startsOn: string, date: string): string {
  return periodStarts(rule, startsOn, addDays(date, -longestPeriodDays(rule)), date).at(-1) ?? date;
}

/** Whether some period of the rule lasts a single day, as each of a daily one's does, or a weekday's before the next. */
export function hasOneDayPeriod(rule: SeriesRule, startsOn: string): boolean {
  if (rule.freq === "monthly") return false;
  // Every gap a daily or weekly rule has is within one turn of it and the week after.
  const starts = periodStarts(rule, startsOn, startsOn, addDays(startsOn, 7 * rule.interval + 7));
  return starts.some((date, index) => index > 0 && addDays(starts[index - 1]!, 1) === date);
}

/** Whether two rules have the same periods: days in any order, and a day left out read from the first date. */
export function samePeriods(a: { rule: SeriesRule; startsOn: string }, b: { rule: SeriesRule; startsOn: string }): boolean {
  return periodsKey(a) === periodsKey(b);
}

function periodsKey({ rule, startsOn }: { rule: SeriesRule; startsOn: string }): string {
  const days = rule.freq === "weekly" ? [...(rule.days ?? [weekdayOf(startsOn)])].sort() : [];
  const monthDay = rule.freq === "monthly" ? rule.monthDay ?? Number(startsOn.slice(8)) : null;
  return JSON.stringify([rule.freq, rule.interval, days, monthDay, startsOn]);
}

/** Every period start from `from` to `to`, both included, oldest first, none past `endsOn`. */
export function periodStarts(rule: SeriesRule, startsOn: string, from: string, to: string, endsOn: string | null = null): string[] {
  const last = endsOn !== null && endsOn < to ? endsOn : to;
  const starts: string[] = [];
  for (let date = from < startsOn ? startsOn : from; date <= last; date = addDays(date, 1)) {
    if (startsPeriod(rule, startsOn, date)) starts.push(date);
  }
  return starts;
}
