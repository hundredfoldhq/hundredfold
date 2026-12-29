import type { Database as DatabaseType } from "better-sqlite3";
import { isDate } from "./time.js";
import { isSeriesRule } from "./series-rule.js";

/**
 * The repeating-Todo tables (specs/013-todo-calendar/data-model.md, "Repeating Todos"). Side tables like the rest of
 * the calendar's (schema.ts): no foreign keys to `work_items`, and readers tolerate a missing Todo.
 *
 * `calendar_occurrences` is keyed on (series, period), which is what makes materialising idempotent: the same period
 * cannot get a second row however often, or however many times, the materialiser runs.
 */

export const CALENDAR_SERIES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_series (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  board      TEXT NOT NULL,
  template   TEXT NOT NULL CHECK (json_valid(template)),
  rule       TEXT NOT NULL CHECK (json_valid(rule)),
  fixed_time TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('must_do', 'skippable')),
  stack_limit INTEGER NOT NULL DEFAULT 5 CHECK (stack_limit >= 1),
  lead_min   INTEGER NOT NULL DEFAULT 720 CHECK (lead_min >= 0),
  starts_on  TEXT NOT NULL,
  ends_on    TEXT,
  owed_from  TEXT NOT NULL,
  paused     INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  ended_at   TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

export const CALENDAR_OCCURRENCES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_occurrences (
  series_id    TEXT NOT NULL,
  period_start TEXT NOT NULL,
  todo_id      TEXT NOT NULL,
  due_at       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('must_do', 'skippable')),
  outcome      TEXT CHECK (outcome IN ('done', 'skipped', 'skipped_by_person')),
  closed_at    TEXT,
  reopened_at  TEXT,
  PRIMARY KEY (series_id, period_start)
)`;

/** In creation order. New calendar tables are appended to the END of `V2_ADDITIVE_TABLES` by their stream. */
export const CALENDAR_SERIES_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_series", tableDdl: CALENDAR_SERIES_TABLE_DDL, ddl: `${CALENDAR_SERIES_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_series_owner ON calendar_series(owner);` },
  {
    name: "calendar_occurrences",
    tableDdl: CALENDAR_OCCURRENCES_TABLE_DDL,
    ddl: `${CALENDAR_OCCURRENCES_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_occurrences_todo ON calendar_occurrences(todo_id);`,
  },
];

/**
 * The Todo a series makes its occurrences under, when it names one. A side table, as the kinds of busy time are
 * (`calendar_busy_kinds`): `calendar_series` keeps its shape, so a home that was released without this table is
 * brought to it at boot and every repeat it has reads as before, with none.
 */
export const CALENDAR_SERIES_PARENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_series_parents (
  series_id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL
)`;

/** Added after every table before it, so it goes at the very end of `V2_ADDITIVE_TABLES`. */
export const SERIES_PARENT_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "calendar_series_parents",
    tableDdl: CALENDAR_SERIES_PARENTS_TABLE_DDL,
    ddl: `${CALENDAR_SERIES_PARENTS_TABLE_DDL};
CREATE INDEX IF NOT EXISTS idx_calendar_series_parents_parent ON calendar_series_parents(parent_id);`,
  },
];

/**
 * The board a series makes Todos on, as SQL over `calendar_series`: the board of its parent Todo as it is now (its root's
 * department, so a parent moved to another board takes the repeat with it), and its own column when it has no parent.
 */
export const SERIES_BOARD_SQL = `COALESCE(
  (SELECT root.department FROM calendar_series_parents link
     JOIN work_items parent ON parent.id = link.parent_id
     JOIN work_items root ON root.id = parent.root_id
    WHERE link.series_id = calendar_series.id),
  calendar_series.board)`;

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Boot verification of the rows the DDL's CHECK constraints cannot express. */
export function seriesRowsAreSound(db: DatabaseType): boolean {
  const rows = db.prepare("SELECT rule, template, starts_on AS startsOn, ends_on AS endsOn, owed_from AS owedFrom, fixed_time AS fixedTime FROM calendar_series").all() as
    Array<{ rule: string; template: string; startsOn: string; endsOn: string | null; owedFrom: string; fixedTime: string | null }>;
  return rows.every((row) => {
    const template = parse(row.template);
    return isSeriesRule(parse(row.rule)) && typeof template === "object" && template !== null && !Array.isArray(template)
      && isDate(row.startsOn) && (row.endsOn === null || isDate(row.endsOn)) && isDate(row.owedFrom)
      && (row.fixedTime === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(row.fixedTime));
  });
}
