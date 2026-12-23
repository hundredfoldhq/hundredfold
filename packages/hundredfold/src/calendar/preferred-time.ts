import type { Database as DatabaseType } from "better-sqlite3";
import { GRID_MIN } from "./time.js";

/**
 * A Todo's preferred time (plan call G10.5): a time of day the placer aims for and may move from, and how far. It is a side
 * table beside `todo_schedule`, which does not change shape: the exact-shape check refuses a table that has drifted, so a
 * home released without the column would not boot. No row means no preferred time.
 *
 * A repeating Todo keeps its preferred time in its template (`series.ts`), which its occurrences inherit by being made with
 * a row of their own.
 */

/** How far a block may be placed from the preferred time. `ANY_TIME_FLEX` is any time that day. */
export const FLEX_CHOICES = [30, 60, 120, 1440] as const;
export const ANY_TIME_FLEX = 1440;
export const DEFAULT_FLEX_MIN = 60;
/**
 * Any time that day has no time of day. The row keeps one beside every flex (it is NOT NULL, and a preferred time and how far it
 * may move go together), so a preference given with none holds this neutral clock, which nothing reads or shows.
 */
export const ANY_TIME_CLOCK = "00:00";

export type PreferredFlexMin = (typeof FLEX_CHOICES)[number];

export interface PreferredTime {
  /** `HH:MM`, on the 5-minute step, in the calendar owner's zone. */
  time: string;
  flexMin: PreferredFlexMin;
}

export const CALENDAR_PREFERRED_TIMES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS todo_preferred_time (
  todo_id  TEXT PRIMARY KEY,
  time     TEXT NOT NULL,
  flex_min INTEGER NOT NULL CHECK (flex_min IN (30, 60, 120, 1440))
)`;

/** Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const PREFERRED_TIME_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "todo_preferred_time", tableDdl: CALENDAR_PREFERRED_TIMES_TABLE_DDL, ddl: `${CALENDAR_PREFERRED_TIMES_TABLE_DDL};` },
];

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether a value is a time of day on the grid: `HH:MM`, a multiple of 5 minutes. */
export function isPreferredClock(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const minute = CLOCK.exec(value)?.[2];
  return minute !== undefined && Number(minute) % GRID_MIN === 0;
}

export const isFlexChoice = (value: unknown): value is PreferredFlexMin => (FLEX_CHOICES as readonly unknown[]).includes(value);

/** Minutes after midnight of an `HH:MM`. */
export const clockOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The words for a flex: "give or take 1 hour", or "any time that day". */
export function flexWords(flexMin: number): string {
  if (flexMin >= ANY_TIME_FLEX) return "any time that day";
  const words = flexMin % 60 === 0 ? `${flexMin / 60} hour${flexMin === 60 ? "" : "s"}` : `${flexMin} minutes`;
  return `give or take ${words}`;
}

export function readPreferredTime(db: DatabaseType, todoId: string): PreferredTime | null {
  const row = db.prepare("SELECT time, flex_min AS flexMin FROM todo_preferred_time WHERE todo_id = ?").get(todoId) as
    { time: string; flexMin: PreferredFlexMin } | undefined;
  return row ?? null;
}

/** Keep, replace or take away a Todo's preferred time. */
export function writePreferredTime(db: DatabaseType, todoId: string, preferred: PreferredTime | null): void {
  if (preferred === null) {
    db.prepare("DELETE FROM todo_preferred_time WHERE todo_id = ?").run(todoId);
    return;
  }
  db.prepare(
    `INSERT INTO todo_preferred_time (todo_id, time, flex_min) VALUES (?, ?, ?)
     ON CONFLICT(todo_id) DO UPDATE SET time = excluded.time, flex_min = excluded.flex_min`,
  ).run(todoId, preferred.time, preferred.flexMin);
}

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function preferredTimeRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT time FROM todo_preferred_time").pluck().all() as string[];
  return rows.every(isPreferredClock);
}
