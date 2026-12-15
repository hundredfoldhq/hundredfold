import type { Database as DatabaseType } from "better-sqlite3";
import { isPersonSlot } from "../work-items/member-identity.js";

/**
 * The private-board tables (specs/013-todo-calendar/data-model.md, "Privacy"). All side tables: nothing here changes
 * an existing table, and no row means "not private", so a database with no private board behaves as it did before.
 *
 * A person slot is `@operator` or `user:<id>`, as in `todo_people`.
 */

/** A board with no row is not private. A personal board is always private. */
export const BOARD_PRIVACY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS board_privacy (
  department     TEXT PRIMARY KEY,
  private        INTEGER NOT NULL CHECK (private IN (0, 1)),
  personal_owner TEXT,
  changed_by     TEXT NOT NULL,
  changed_at     TEXT NOT NULL,
  CHECK (personal_owner IS NULL OR private = 1)
)`;

export const BOARD_EMPLOYEE_GRANTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS board_employee_grants (
  department TEXT NOT NULL,
  employee   TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (department, employee)
)`;

/** The person a session acts for (research R15). No row: it acts for nobody. */
export const SESSION_REQUESTERS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_requesters (
  session_id  TEXT PRIMARY KEY,
  person      TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('started', 'connector', 'inherited', 'dispatch', 'calendar_run')),
  scope_board TEXT,
  created_at  TEXT NOT NULL,
  CHECK (source <> 'dispatch' OR scope_board IS NOT NULL)
)`;

/** The private boards whose content a session has received. Never removed during the session's life. */
export const SESSION_PRIVATE_MARKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_private_marks (
  session_id TEXT NOT NULL,
  department TEXT NOT NULL,
  first_at   TEXT NOT NULL,
  PRIMARY KEY (session_id, department)
)`;

export const PRIVACY_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  {
    name: "board_privacy",
    tableDdl: BOARD_PRIVACY_TABLE_DDL,
    ddl: `${BOARD_PRIVACY_TABLE_DDL};
CREATE UNIQUE INDEX IF NOT EXISTS uq_board_privacy_personal_owner ON board_privacy(personal_owner) WHERE personal_owner IS NOT NULL;`,
  },
  { name: "board_employee_grants", tableDdl: BOARD_EMPLOYEE_GRANTS_TABLE_DDL, ddl: `${BOARD_EMPLOYEE_GRANTS_TABLE_DDL};` },
  { name: "session_requesters", tableDdl: SESSION_REQUESTERS_TABLE_DDL, ddl: `${SESSION_REQUESTERS_TABLE_DDL};` },
  { name: "session_private_marks", tableDdl: SESSION_PRIVATE_MARKS_TABLE_DDL, ddl: `${SESSION_PRIVATE_MARKS_TABLE_DDL};` },
];

export function isPrivateBoard(db: DatabaseType, department: string | null): boolean {
  return department !== null && db.prepare("SELECT 1 FROM board_privacy WHERE department = ? AND private = 1").get(department) !== undefined;
}

/** Boot verification of the rows the DDL's CHECK constraints cannot express: every person named is a person slot. */
export function privacyRowsAreSound(db: DatabaseType): boolean {
  const people = db.prepare(
    "SELECT personal_owner FROM board_privacy WHERE personal_owner IS NOT NULL UNION ALL SELECT person FROM session_requesters",
  ).pluck().all() as string[];
  return people.every(isPersonSlot);
}
