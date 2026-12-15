import type { Database as DatabaseType } from "better-sqlite3";
import { isDate, WEEKDAYS } from "./time.js";

/**
 * The tables the placer works on (specs/013-todo-calendar/data-model.md): day overrides, busy time, work blocks,
 * deadline states and the change log. Side tables like the rest of the calendar's (schema.ts): no foreign keys to
 * `work_items`, and readers tolerate a missing Todo.
 */

export const CALENDAR_DAY_OVERRIDES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_day_overrides (
  owner      TEXT NOT NULL,
  date       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('start_later', 'stop_early', 'block', 'off')),
  ranges     TEXT NOT NULL CHECK (json_valid(ranges)),
  reason     TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner, date)
)`;

export const CALENDAR_BUSY_BLOCKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_busy_blocks (
  id                TEXT PRIMARY KEY,
  owner             TEXT NOT NULL,
  title             TEXT NOT NULL,
  "start"           TEXT NOT NULL,
  "end"             TEXT NOT NULL,
  all_day           INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
  repeat            TEXT CHECK (repeat IS NULL OR json_valid(repeat)),
  buffer_before_min INTEGER CHECK (buffer_before_min >= 0),
  buffer_after_min  INTEGER CHECK (buffer_after_min >= 0),
  created_by        TEXT NOT NULL,
  reason            TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK ("end" > "start")
)`;

export const CALENDAR_WORK_BLOCKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_work_blocks (
  id              TEXT PRIMARY KEY,
  todo_id         TEXT NOT NULL,
  owner           TEXT NOT NULL,
  "start"         TEXT NOT NULL,
  "end"           TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('placer', 'run', 'person', 'fixed', 'google')),
  pinned          INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  done_min        INTEGER NOT NULL DEFAULT 0 CHECK (done_min >= 0),
  run_id          TEXT,
  reason          TEXT NOT NULL,
  google_event_id TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK ("end" > "start")
)`;

/** `why` is the placer's line on what took the time (FR-033), so the Todo can show it without placing again. */
export const CALENDAR_DEADLINE_STATES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_deadline_states (
  todo_id       TEXT PRIMARY KEY,
  owner         TEXT NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('on_track', 'at_risk', 'will_miss', 'missed')),
  shortfall_min INTEGER NOT NULL DEFAULT 0 CHECK (shortfall_min >= 0),
  why           TEXT,
  since         TEXT NOT NULL,
  told_state    TEXT CHECK (told_state IN ('at_risk', 'will_miss')),
  told_at       TEXT
)`;

export const CALENDAR_CHANGES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_changes (
  id        TEXT PRIMARY KEY,
  owner     TEXT NOT NULL,
  at        TEXT NOT NULL,
  actor     TEXT NOT NULL,
  source    TEXT NOT NULL CHECK (source IN ('web', 'tool', 'api', 'sync', 'placer', 'run')),
  entity    TEXT NOT NULL CHECK (entity IN ('block', 'busy', 'override', 'todo_schedule', 'schedule', 'series', 'config', 'event')),
  entity_id TEXT NOT NULL,
  before    TEXT CHECK (before IS NULL OR json_valid(before)),
  after     TEXT CHECK (after IS NULL OR json_valid(after)),
  reason    TEXT,
  undone_by TEXT
)`;

/** In creation order; `V2_ADDITIVE_TABLES` takes them after the tables of the streams before this one. */
export const PLACEMENT_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_day_overrides", tableDdl: CALENDAR_DAY_OVERRIDES_TABLE_DDL, ddl: `${CALENDAR_DAY_OVERRIDES_TABLE_DDL};` },
  {
    name: "calendar_busy_blocks",
    tableDdl: CALENDAR_BUSY_BLOCKS_TABLE_DDL,
    ddl: `${CALENDAR_BUSY_BLOCKS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_busy_blocks_owner ON calendar_busy_blocks(owner);`,
  },
  {
    name: "calendar_work_blocks",
    tableDdl: CALENDAR_WORK_BLOCKS_TABLE_DDL,
    ddl: `${CALENDAR_WORK_BLOCKS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_work_blocks_owner ON calendar_work_blocks(owner, "start");
CREATE INDEX IF NOT EXISTS idx_calendar_work_blocks_todo ON calendar_work_blocks(todo_id);`,
  },
  {
    name: "calendar_deadline_states",
    tableDdl: CALENDAR_DEADLINE_STATES_TABLE_DDL,
    ddl: `${CALENDAR_DEADLINE_STATES_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_deadline_states_owner ON calendar_deadline_states(owner, state);`,
  },
  {
    name: "calendar_changes",
    tableDdl: CALENDAR_CHANGES_TABLE_DDL,
    ddl: `${CALENDAR_CHANGES_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_changes_owner ON calendar_changes(owner, at);
CREATE INDEX IF NOT EXISTS idx_calendar_changes_entity ON calendar_changes(entity, entity_id);`,
  },
];

const isInstant = (value: string): boolean => Number.isFinite(Date.parse(value));

const CLOCK = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

/** Hours of a day: `[from, to]` pairs, sorted and not overlapping. */
export function isDayRanges(value: unknown): value is Array<[string, string]> {
  if (!Array.isArray(value)) return false;
  let last = "00:00";
  return value.every((range) => {
    if (!Array.isArray(range) || range.length !== 2) return false;
    const [from, to] = range as unknown[];
    if (typeof from !== "string" || typeof to !== "string" || !CLOCK.test(from) || !CLOCK.test(to)) return false;
    if (from >= to || from < last) return false;
    last = to;
    return true;
  });
}

/** Whether an entry of a rule's `days` fits its frequency: weekday keys weekly, days of the month monthly, none daily. */
const REPEAT_DAYS: Record<string, (day: unknown) => boolean> = {
  daily: () => false,
  weekly: (day) => (WEEKDAYS as readonly unknown[]).includes(day),
  monthly: (day) => Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 31,
};

const isInterval = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1;

function daysFit(freq: unknown, days: unknown): boolean {
  const fits = typeof freq === "string" && Object.hasOwn(REPEAT_DAYS, freq) ? REPEAT_DAYS[freq] : undefined;
  return fits !== undefined && (days === undefined || (Array.isArray(days) && days.every(fits)));
}

/** A stored repeat rule of a busy block. */
export function isRepeatRule(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { freq, interval, days, until } = value as Record<string, unknown>;
  return daysFit(freq, days) && isInterval(interval) && (until === undefined || isDate(until));
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function overrideRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT date, ranges FROM calendar_day_overrides").all() as Array<{ date: string; ranges: string }>;
  return rows.every((row) => isDate(row.date) && isDayRanges(json(row.ranges)));
}

function busyRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare('SELECT "start" AS start, "end" AS end, repeat FROM calendar_busy_blocks').all() as
    Array<{ start: string; end: string; repeat: string | null }>;
  return rows.every((row) => isInstant(row.start) && isInstant(row.end) && (row.repeat === null || isRepeatRule(json(row.repeat))));
}

function blockRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare('SELECT "start" AS start, "end" AS end FROM calendar_work_blocks').all() as Array<{ start: string; end: string }>;
  return rows.every((row) => isInstant(row.start) && isInstant(row.end));
}

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function placementRowsAreSound(db: DatabaseType): boolean {
  return overrideRowsAreSound(db) && busyRowsAreSound(db) && blockRowsAreSound(db);
}
