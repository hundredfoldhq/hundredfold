import type { Database as DatabaseType } from "better-sqlite3";

/**
 * `calendar_runs` (specs/013-todo-calendar/data-model.md): one row for every trigger that reached a calendar, the
 * skipped ones too. A `running` row is the lock on its calendar, held by the partial unique index.
 */

export const CALENDAR_RUNS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_runs (
  id          TEXT PRIMARY KEY,
  owner       TEXT NOT NULL,
  "trigger"   TEXT NOT NULL CHECK ("trigger" IN ('hourly', 'time_off', 'busy', 'override', 'sync', 'edit', 'manual', 'hook')),
  status      TEXT NOT NULL CHECK (status IN ('skipped', 'refused', 'running', 'applied', 'failed', 'interrupted', 'undone')),
  skip_reason TEXT CHECK (skip_reason IN ('unchanged', 'daily_cap', 'monthly_cost_cap', 'concurrency', 'engine_unavailable', 'disabled', 'config_problem', 'unpriced_model')),
  fail_reason TEXT CHECK (fail_reason IN ('deadline', 'no_submit', 'session_error')),
  deadline_at TEXT,
  fingerprint TEXT NOT NULL,
  session_id  TEXT,
  employee    TEXT,
  engine      TEXT,
  model       TEXT,
  effort      TEXT,
  cost_usd    REAL CHECK (cost_usd >= 0),
  started_at  TEXT NOT NULL,
  ended_at    TEXT,
  summary     TEXT,
  changes     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(changes)),
  rejected    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rejected)),
  at_risk     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(at_risk))
)`;

/** The Todos a run was shown, any of which its words can name. */
export const CALENDAR_RUN_TODOS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_run_todos (
  run_id  TEXT NOT NULL,
  todo_id TEXT NOT NULL,
  PRIMARY KEY (run_id, todo_id)
)`;

/** The earlier runs whose words a run was given: its own can name whatever theirs could. */
export const CALENDAR_RUN_WORDS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_run_words (
  run_id      TEXT NOT NULL,
  from_run_id TEXT NOT NULL,
  PRIMARY KEY (run_id, from_run_id)
)`;

export const CALENDAR_RUN_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_runs",
    tableDdl: CALENDAR_RUNS_TABLE_DDL,
    ddl: `${CALENDAR_RUNS_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS uq_calendar_runs_running ON calendar_runs(owner) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_calendar_runs_owner ON calendar_runs(owner, started_at);
CREATE INDEX IF NOT EXISTS idx_calendar_runs_session ON calendar_runs(session_id);
CREATE INDEX IF NOT EXISTS idx_calendar_runs_owner_session ON calendar_runs(owner, session_id) WHERE session_id IS NOT NULL;`,
  },
  { name: "calendar_run_todos", tableDdl: CALENDAR_RUN_TODOS_TABLE_DDL, ddl: `${CALENDAR_RUN_TODOS_TABLE_DDL};` },
  { name: "calendar_run_words", tableDdl: CALENDAR_RUN_WORDS_TABLE_DDL, ddl: `${CALENDAR_RUN_WORDS_TABLE_DDL};` },
];

const isInstant = (value: string | null): boolean => value === null || Number.isFinite(Date.parse(value));

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function runRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT started_at AS startedAt, ended_at AS endedAt, deadline_at AS deadlineAt FROM calendar_runs").all() as
    Array<{ startedAt: string; endedAt: string | null; deadlineAt: string | null }>;
  return rows.every((row) => isInstant(row.startedAt) && isInstant(row.endedAt) && isInstant(row.deadlineAt));
}
