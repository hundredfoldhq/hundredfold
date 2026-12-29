import { invalid } from "./request.js";
import { isDate, readDateInput, startOfDay, addDays, localDate, MINUTE_MS } from "./time.js";

/** Reading the values a calendar body carries. Each throws the refusal that names the field. */

export type Body = Record<string, unknown>;

export function onlyFields(body: Body, allowed: readonly string[]): void {
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw invalid(`Unsupported field: ${unknown}`);
}

export function readText(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw invalid(`${field} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

export const readReason = (value: unknown): string | undefined =>
  (value === undefined || value === null ? undefined : readText(value, "reason", 500));

export function readDay(value: unknown, field: string): string {
  if (!isDate(value)) throw invalid(`${field} must be a date, YYYY-MM-DD`);
  return value;
}

export function readInteger(value: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw invalid(`${field} must be a whole number from ${min} to ${max}`);
  }
  return value as number;
}

/** A date and time, with an offset or read in `zone`, to the minute. */
export function readTime(value: unknown, field: string, zone: string): number {
  const read = typeof value === "string" ? readDateInput(value.trim(), () => zone) : undefined;
  if (!read || read.dateOnly) throw invalid(`${field} must be an ISO 8601 date and time`);
  return Math.floor(Date.parse(read.instant) / MINUTE_MS) * MINUTE_MS;
}

/** Where a day, or the day a time falls in, begins; `end` takes in the whole of its day. */
export function readDayBound(value: unknown, field: string, zone: string, end: boolean): number {
  if (isDate(value)) return startOfDay(end ? addDays(value, 1) : value, zone);
  const at = readTime(value, field, zone);
  // An end at a midnight already takes in the day before it and no more.
  const day = localDate(end ? at - 1 : at, zone);
  return startOfDay(end ? addDays(day, 1) : day, zone);
}
