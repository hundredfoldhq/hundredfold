import type { Database as DatabaseType } from "better-sqlite3";

/**
 * `calendar_hook_runs` (specs/013-todo-calendar/data-model.md): the sibling of `board_hook_runs` for calendar events,
 * which have no Todo. It keeps a digest of what a hook was sent, never the payload, so the log holds nothing private.
 * `chain` is the hooks upstream of the run, which the loop guard reads back from the session a spawn started.
 *
 * `calendar_notices` remembers which block starts and daily plans have been told, so a restart, or a block placed again
 * at a time it was already told for, does not tell twice.
 *
 * `calendar_causes` is who the calendar still owes a repair or a scheduler run to, who each recent run was for, and who
 * set each repeating Todo (calendar/causes.ts).
 */

export const CALENDAR_HOOK_RUNS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_hook_runs (
  id             TEXT PRIMARY KEY,
  hook_id        TEXT NOT NULL,
  event          TEXT NOT NULL CHECK (event IN ('calendar.time_off_changed', 'calendar.busy_changed', 'calendar.block_changed', 'calendar.synced', 'calendar.at_risk_changed')),
  owner          TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('spawn', 'command', 'notify', 'none')),
  status         TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error', 'suppressed', 'interrupted')),
  chain          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(chain)),
  started_at     TEXT NOT NULL,
  ended_at       TEXT,
  error          TEXT
)`;

export const CALENDAR_NOTICES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_notices (
  owner   TEXT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('block_start', 'daily_plan')),
  key     TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (owner, kind, key)
)`;

/** `scope`: `repair`, `owed` (a run), `run:<id>` once that run has started, or `series:<id>`, who set a Todo to repeat. `cause` is a hook's `HookActor`. */
export const CALENDAR_CAUSES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_causes (
  scope    TEXT NOT NULL CHECK (scope IN ('repair', 'owed') OR scope LIKE 'run:%' OR scope LIKE 'series:%'),
  owner    TEXT NOT NULL,
  cause    TEXT NOT NULL CHECK (json_valid(cause)),
  noted_at TEXT NOT NULL,
  PRIMARY KEY (scope, owner, cause)
)`;

export const CALENDAR_HOOK_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_hook_runs",
    tableDdl: CALENDAR_HOOK_RUNS_TABLE_DDL,
    ddl: `${CALENDAR_HOOK_RUNS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_hook_runs_hook ON calendar_hook_runs(hook_id, started_at);
CREATE INDEX IF NOT EXISTS idx_calendar_hook_runs_owner ON calendar_hook_runs(owner, started_at);`,
  },
  {
    name: "calendar_notices",
    tableDdl: CALENDAR_NOTICES_TABLE_DDL,
    ddl: `${CALENDAR_NOTICES_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_notices_sent ON calendar_notices(sent_at);`,
  },
  { name: "calendar_causes", tableDdl: CALENDAR_CAUSES_TABLE_DDL, ddl: `${CALENDAR_CAUSES_TABLE_DDL};` },
];

const isInstant = (value: string | null): boolean => value === null || Number.isFinite(Date.parse(value));

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function hookRowsAreSound(db: DatabaseType): boolean {
  const runs = db.prepare("SELECT started_at AS startedAt, ended_at AS endedAt FROM calendar_hook_runs").all() as
    Array<{ startedAt: string; endedAt: string | null }>;
  const notices = db.prepare("SELECT sent_at AS sentAt FROM calendar_notices").all() as Array<{ sentAt: string }>;
  const causes = db.prepare("SELECT noted_at FROM calendar_causes").pluck().all() as string[];
  return runs.every((row) => isInstant(row.startedAt) && isInstant(row.endedAt)) && notices.every((row) => isInstant(row.sentAt)) && causes.every(isInstant);
}
