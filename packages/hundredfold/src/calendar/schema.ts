import type { Database as DatabaseType } from "better-sqlite3";
import { isTimeZone, parseWeekly } from "./time.js";

/**
 * The calendar's side tables (specs/013-todo-calendar/data-model.md): all new state lives beside `work_items`,
 * never in a column of it, because the exact-shape verifier refuses any drift in an existing table. There are
 * no foreign keys to `work_items`: a Todo id is plain text and readers tolerate a missing Todo.
 *
 * A person slot (`owner`) is `@operator` or `user:<id>`, as in `todo_people`.
 */

export const CALENDAR_OWNERS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_owners (
  owner               TEXT PRIMARY KEY,
  enabled             INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  time_zone           TEXT,
  default_schedule_id TEXT,
  changes_seen_at     TEXT,
  run_requested_at    TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
)`;

/** `owner` is null while the Todo follows its person (the default); set only when somebody chose a calendar. */
export const TODO_SCHEDULE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS todo_schedule (
  todo_id            TEXT PRIMARY KEY,
  owner              TEXT,
  estimate_min       INTEGER CHECK (estimate_min > 0),
  estimate_kind      TEXT CHECK (estimate_kind IN ('confirmed', 'suggested', 'default')),
  progress_min       INTEGER NOT NULL DEFAULT 0 CHECK (progress_min >= 0),
  auto_schedule      INTEGER NOT NULL DEFAULT 0 CHECK (auto_schedule IN (0, 1)),
  min_chunk_min      INTEGER CHECK (min_chunk_min >= 5),
  no_chunks          INTEGER NOT NULL DEFAULT 0 CHECK (no_chunks IN (0, 1)),
  schedule_id        TEXT,
  deadline_kind      TEXT NOT NULL DEFAULT 'soft' CHECK (deadline_kind IN ('soft', 'hard')),
  fixed_start        TEXT,
  fixed_duration_min INTEGER CHECK (fixed_duration_min > 0),
  series_id          TEXT,
  daily_cap_min      INTEGER CHECK (daily_cap_min > 0),
  updated_at         TEXT NOT NULL,
  CHECK ((fixed_start IS NULL) = (fixed_duration_min IS NULL))
)`;

/** A row means the stored instant of that date is a whole day, not a time. */
export const TODO_TIME_PRECISION_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS todo_time_precision (
  todo_id   TEXT NOT NULL,
  field     TEXT NOT NULL CHECK (field IN ('due', 'start')),
  date_only INTEGER NOT NULL CHECK (date_only = 1),
  PRIMARY KEY (todo_id, field)
)`;

export const CALENDAR_SCHEDULES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_schedules (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  name       TEXT NOT NULL,
  time_zone  TEXT,
  weekly     TEXT NOT NULL CHECK (json_valid(weekly)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner, name)
)`;

/** In creation order. New calendar tables are appended to the END of `V2_ADDITIVE_TABLES` by their stream. */
export const CALENDAR_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_owners", tableDdl: CALENDAR_OWNERS_TABLE_DDL, ddl: `${CALENDAR_OWNERS_TABLE_DDL};` },
  {
    name: "todo_schedule",
    tableDdl: TODO_SCHEDULE_TABLE_DDL,
    ddl: `${TODO_SCHEDULE_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_todo_schedule_owner ON todo_schedule(owner);`,
  },
  { name: "todo_time_precision", tableDdl: TODO_TIME_PRECISION_TABLE_DDL, ddl: `${TODO_TIME_PRECISION_TABLE_DDL};` },
  { name: "calendar_schedules", tableDdl: CALENDAR_SCHEDULES_TABLE_DDL, ddl: `${CALENDAR_SCHEDULES_TABLE_DDL};` },
];

const zoneIsKnown = (zone: string | null): boolean => zone === null || isTimeZone(zone);

function ownerRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare(
    `SELECT o.time_zone AS zone, o.default_schedule_id AS schedule, s.owner AS scheduleOwner, o.owner AS owner
       FROM calendar_owners o LEFT JOIN calendar_schedules s ON s.id = o.default_schedule_id`,
  ).all() as Array<{ zone: string | null; schedule: string | null; scheduleOwner: string | null; owner: string }>;
  return rows.every((row) => zoneIsKnown(row.zone) && (row.schedule === null || row.scheduleOwner === row.owner));
}

function scheduleRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT time_zone AS zone, weekly FROM calendar_schedules").all() as Array<{ zone: string | null; weekly: string }>;
  return rows.every((row) => zoneIsKnown(row.zone) && parseWeekly(row.weekly) !== undefined);
}

function todoScheduleRowsAreSound(db: DatabaseType): boolean {
  const starts = db.prepare("SELECT fixed_start FROM todo_schedule WHERE fixed_start IS NOT NULL").pluck().all() as string[];
  return starts.every((start) => Number.isFinite(Date.parse(start)));
}

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function calendarRowsAreSound(db: DatabaseType): boolean {
  return ownerRowsAreSound(db) && scheduleRowsAreSound(db) && todoScheduleRowsAreSound(db);
}
