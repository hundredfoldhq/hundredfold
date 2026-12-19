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
  title             TEXT,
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

/**
 * Words a session carrying private content gave on a calendar others read (plan call C56), kept apart from the row they
 * belong to, which holds null. `live` is what a thing says now; `before` and `after` are what a change record's two
 * images said (the ones that let it be undone); `reason` is the change's own. `boards` are the private boards the words
 * came from: only a reader of every one of them is shown the words. `entity` and `field` are open on purpose, so that a
 * new kind of words is added in code (`PRIVATE_FIELDS`) and not by changing this table.
 */
export const CALENDAR_PRIVATE_WORDS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_private_words (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  field      TEXT NOT NULL,
  side       TEXT NOT NULL CHECK (side IN ('live', 'before', 'after', 'reason')),
  change_id  TEXT,
  words      TEXT NOT NULL,
  boards     TEXT NOT NULL CHECK (json_valid(boards) AND json_type(boards) = 'array'),
  created_at TEXT NOT NULL,
  CHECK ((side = 'live') = (change_id IS NULL))
)`;

/** Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const PRIVATE_WORDS_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_private_words",
    tableDdl: CALENDAR_PRIVATE_WORDS_TABLE_DDL,
    ddl: `${CALENDAR_PRIVATE_WORDS_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_private_words_live ON calendar_private_words(entity, entity_id, field) WHERE side = 'live';
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_private_words_held ON calendar_private_words(change_id, side, field) WHERE side <> 'live';
CREATE INDEX IF NOT EXISTS idx_calendar_private_words_owner ON calendar_private_words(owner, entity) WHERE side = 'live'`,
  },
];

/**
 * Which kind of busy time a row is (plan call C68). No row means an Unavailable made before kinds existed: its `reason`
 * column is an old reason, never a note. A row means the row's `reason` column is its note, and `kind` says whether it
 * is Unavailable, a Block time or a Fixed event. New side table: `calendar_busy_blocks` does not change shape.
 */
export const CALENDAR_BUSY_KINDS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_busy_kinds (
  busy_id TEXT PRIMARY KEY,
  kind    TEXT NOT NULL CHECK (kind IN ('unavailable', 'block', 'event'))
)`;

/** Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const BUSY_KIND_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_busy_kinds", tableDdl: CALENDAR_BUSY_KINDS_TABLE_DDL, ddl: `${CALENDAR_BUSY_KINDS_TABLE_DDL};` },
];

/**
 * The session behind a calendar change, kept for a board member's employee alone (call C93). `calendar_changes.actor` names such an
 * employee by its slug, as it does any employee's, and says nothing of whose it is: the session says that, and with it who the
 * change is shown as after the employee has been removed. A side table, as `calendar_busy_kinds` is: `calendar_changes` keeps its shape.
 */
export const CALENDAR_CHANGE_SESSIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_change_sessions (
  change_id  TEXT PRIMARY KEY,
  session_id TEXT NOT NULL
)`;

/** Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const CHANGE_SESSION_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_change_sessions", tableDdl: CALENDAR_CHANGE_SESSIONS_TABLE_DDL, ddl: `${CALENDAR_CHANGE_SESSIONS_TABLE_DDL};` },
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
