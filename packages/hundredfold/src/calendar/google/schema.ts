import type { Database as DatabaseType } from "better-sqlite3";

/**
 * The Google side tables (specs/013-todo-calendar/data-model.md, "Google"). No credential is ever a column:
 * tokens live in `secrets/calendar/` (token-files.ts, FR-067).
 */

export const CALENDAR_CONNECTIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_connections (
  owner                 TEXT PRIMARY KEY,
  provider              TEXT NOT NULL CHECK (provider = 'google'),
  account               TEXT NOT NULL,
  dedicated_calendar_id TEXT,
  read_calendars        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(read_calendars)),
  sync_tokens           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(sync_tokens)),
  hide_titles           INTEGER NOT NULL DEFAULT 0 CHECK (hide_titles IN (0, 1)),
  todo_rules            TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(todo_rules)),
  status                TEXT NOT NULL CHECK (status IN ('ok', 'auth_expired', 'error')),
  last_sync_at          TEXT,
  last_error            TEXT,
  told_error_at         TEXT
)`;

/** `editable` is derived (FR-064); the database holds it to the two of its conditions that are in the row. */
export const CALENDAR_EXTERNAL_EVENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_external_events (
  owner             TEXT NOT NULL,
  calendar_id       TEXT NOT NULL,
  event_id          TEXT NOT NULL,
  title             TEXT NOT NULL,
  "start"           TEXT NOT NULL,
  "end"             TEXT NOT NULL,
  all_day           INTEGER NOT NULL CHECK (all_day IN (0, 1)),
  busy              INTEGER NOT NULL CHECK (busy IN (0, 1)),
  organizer_self    INTEGER NOT NULL CHECK (organizer_self IN (0, 1)),
  attendee_count    INTEGER NOT NULL CHECK (attendee_count >= 0),
  editable          INTEGER NOT NULL CHECK (editable IN (0, 1)),
  linked_todo_id    TEXT,
  ignored           INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0, 1)),
  etag              TEXT NOT NULL,
  updated           TEXT NOT NULL,
  buffer_before_min INTEGER CHECK (buffer_before_min >= 0),
  buffer_after_min  INTEGER CHECK (buffer_after_min >= 0),
  PRIMARY KEY (owner, calendar_id, event_id),
  CHECK (editable = 0 OR (organizer_self = 1 AND attendee_count = 0))
)`;

/** In creation order; appended to the end of `V2_ADDITIVE_TABLES`. */
export const GOOGLE_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_connections", tableDdl: CALENDAR_CONNECTIONS_TABLE_DDL, ddl: `${CALENDAR_CONNECTIONS_TABLE_DDL};` },
  {
    name: "calendar_external_events",
    tableDdl: CALENDAR_EXTERNAL_EVENTS_TABLE_DDL,
    ddl: `${CALENDAR_EXTERNAL_EVENTS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_external_events_start ON calendar_external_events(owner, "start");`,
  },
];

/**
 * What Hundredfold and Google last agreed on, one row per thing on Google's side (FR-064). `ref` names it on
 * Hundredfold's: the block for a `block`, the Todo for `fixed` and `deadline`, the event itself for a `link` (an
 * external event turned into a Todo). `wanted` is what Hundredfold had when it last wrote or applied, so a
 * difference from it is Hundredfold's change; `seen` is what Google last held, so a difference from that is the
 * user's. `dismissed` keeps what the user removed in Google from being silently put back.
 */
export const CALENDAR_GOOGLE_EVENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_google_events (
  owner       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('block', 'fixed', 'deadline', 'link')),
  ref         TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  todo_id     TEXT,
  wanted      TEXT NOT NULL CHECK (json_valid(wanted)),
  seen        TEXT NOT NULL CHECK (json_valid(seen)),
  dismissed   INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
  PRIMARY KEY (owner, kind, ref)
)`;

/** Added after the tables of the streams before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const GOOGLE_SYNC_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_google_events",
    tableDdl: CALENDAR_GOOGLE_EVENTS_TABLE_DDL,
    ddl: `${CALENDAR_GOOGLE_EVENTS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_google_events_event ON calendar_google_events(owner, calendar_id, event_id);
CREATE INDEX IF NOT EXISTS idx_calendar_google_events_todo ON calendar_google_events(todo_id);`,
  },
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isInstant = (value: string | null): boolean => value === null || Number.isFinite(Date.parse(value));

const isReadCalendar = (value: unknown): boolean =>
  isObject(value) && typeof value.id === "string" && typeof value.name === "string"
  && (value.ignore === undefined || typeof value.ignore === "boolean");

interface ConnectionRow {
  readCalendars: string;
  syncTokens: string;
  todoRules: string;
  lastSyncAt: string | null;
  toldErrorAt: string | null;
}

function connectionJsonIsSound(row: ConnectionRow): boolean {
  const calendars: unknown = JSON.parse(row.readCalendars);
  const tokens: unknown = JSON.parse(row.syncTokens);
  return Array.isArray(calendars) && calendars.every(isReadCalendar)
    && isObject(tokens) && Object.values(tokens).every((token) => typeof token === "string")
    && isObject(JSON.parse(row.todoRules));
}

function connectionRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare(
    `SELECT read_calendars AS readCalendars, sync_tokens AS syncTokens, todo_rules AS todoRules,
            last_sync_at AS lastSyncAt, told_error_at AS toldErrorAt FROM calendar_connections`,
  ).all() as ConnectionRow[];
  return rows.every((row) => connectionJsonIsSound(row) && isInstant(row.lastSyncAt) && isInstant(row.toldErrorAt));
}

function externalEventRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare('SELECT "start" AS startsAt, "end" AS endsAt, updated FROM calendar_external_events').all() as
    Array<{ startsAt: string; endsAt: string; updated: string }>;
  return rows.every((row) => isInstant(row.startsAt) && isInstant(row.endsAt) && isInstant(row.updated));
}

/** An event's title and times, as `wanted` and `seen` hold them. */
const isEventShape = (value: unknown): boolean =>
  isObject(value) && typeof value.title === "string" && typeof value.start === "string" && typeof value.end === "string"
  && typeof value.allDay === "boolean";

function syncRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT wanted, seen FROM calendar_google_events").all() as Array<{ wanted: string; seen: string }>;
  return rows.every((row) => isEventShape(JSON.parse(row.wanted)) && isEventShape(JSON.parse(row.seen)));
}

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function googleRowsAreSound(db: DatabaseType): boolean {
  return connectionRowsAreSound(db) && externalEventRowsAreSound(db) && syncRowsAreSound(db);
}
