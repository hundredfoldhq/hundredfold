import type { Database as DatabaseType } from "better-sqlite3";
import { isPersonSlot } from "../work-items/member-identity.js";

/**
 * The private-board tables (specs/013-todo-calendar/data-model.md, "Privacy"). All side tables: nothing here changes
 * an existing table, and no row means "not private", so a database with no private board behaves as it did before.
 *
 * A person slot is `@operator` or `user:<id>`, as in `todo_people`.
 */

/**
 * A board with no row is not private. A personal board is always private. `created_by` is the person who made the board
 * as a board of their own (C33); it is null for a department that was made private, and no later change rewrites it.
 */
export const BOARD_PRIVACY_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS board_privacy (
  department     TEXT PRIMARY KEY,
  private        INTEGER NOT NULL CHECK (private IN (0, 1)),
  personal_owner TEXT,
  changed_by     TEXT NOT NULL,
  changed_at     TEXT NOT NULL,
  created_by     TEXT,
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

/** The private boards whose content a session has received, and when. Never removed during the session's life. */
export const SESSION_PRIVATE_MARKS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_private_marks (
  session_id TEXT NOT NULL,
  department TEXT NOT NULL,
  first_at   TEXT NOT NULL,
  last_at    TEXT NOT NULL,
  PRIMARY KEY (session_id, department)
)`;

/**
 * The employees that are a person's own (specs/013-todo-calendar/personal-department.md, section 3; call C81). A personal
 * employee is one whose file names a personal board's department AND that has a row here, which only the person's own route
 * writes: the file alone is whatever anybody who can edit `org/` wrote. `fingerprint` is a hash of the persona, engine and
 * model as the person last saved them, so a change made outside the app can be told. A new table: nothing existing changes.
 */
export const PERSONAL_EMPLOYEES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS personal_employees (
  employee    TEXT PRIMARY KEY,
  department  TEXT NOT NULL,
  person      TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at  TEXT NOT NULL
)`;

/**
 * The employees of a board member's that were removed (call C88): a mark, so that the name is never an ordinary employee again whatever is done to a file
 * of that name afterwards. No person and no display name: nothing personal outlives the account. A new table: nothing existing changes.
 */
export const REMOVED_MEMBER_EMPLOYEES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS removed_member_employees (
  employee   TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  removed_at TEXT NOT NULL
)`;

/**
 * The sessions started as a person's own employee, with whose employee it was then: what lets a chat of one that has since
 * been removed, or moved out of its department, keep reading nothing. A new table: nothing existing changes.
 */
export const PERSONAL_EMPLOYEE_SESSIONS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS personal_employee_sessions (
  session_id TEXT PRIMARY KEY,
  employee   TEXT NOT NULL,
  department TEXT NOT NULL,
  person     TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;

/**
 * Everybody behind a session: who started, dispatched or woke it or wrote in it, and (copied in as they happen) everybody
 * behind its parent and behind every session that sent it something. `person` is `user:<id>` whenever the account is
 * known, `@operator` for the gateway's own token and the messaging connectors, `unknown` for a browser or connector with
 * no account (or an account that could not be read), and `nobody` when the gateway started it by itself. Who of them is
 * the operator is worked out when it is asked, so a later confirmation or hand-over needs no rewrite. Rows are only added.
 * A new table: nothing existing changes. A session with no row here is one from before it, and reaches no personal employee.
 */
export const SESSION_PEOPLE_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_people (
  session_id TEXT NOT NULL,
  person     TEXT NOT NULL,
  added_at   TEXT NOT NULL,
  PRIMARY KEY (session_id, person)
)`;

/**
 * The chat apps' chats behind a session, beside its people (specs/017-memory-stores, "chat apps"): `chat:shared`, or
 * `chat:<connector id>:<sender id>` for a one-to-one chat. Rows are only added. Not in `session_people`, whose tokens a
 * released build checks at start and would refuse. A new table: nothing existing changes.
 */
export const SESSION_CHATS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS session_chats (
  session_id TEXT NOT NULL,
  chat       TEXT NOT NULL,
  added_at   TEXT NOT NULL,
  PRIMARY KEY (session_id, chat)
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
  { name: "personal_employees", tableDdl: PERSONAL_EMPLOYEES_TABLE_DDL, ddl: `${PERSONAL_EMPLOYEES_TABLE_DDL};` },
  { name: "removed_member_employees", tableDdl: REMOVED_MEMBER_EMPLOYEES_TABLE_DDL, ddl: `${REMOVED_MEMBER_EMPLOYEES_TABLE_DDL};` },
  { name: "personal_employee_sessions", tableDdl: PERSONAL_EMPLOYEE_SESSIONS_TABLE_DDL, ddl: `${PERSONAL_EMPLOYEE_SESSIONS_TABLE_DDL};` },
  { name: "session_people", tableDdl: SESSION_PEOPLE_TABLE_DDL, ddl: `${SESSION_PEOPLE_TABLE_DDL};` },
];

/** Boot verification of the rows the DDL's CHECK constraints cannot express: every person named is a person slot. */
export function privacyRowsAreSound(db: DatabaseType): boolean {
  const people = db.prepare(
    "SELECT personal_owner FROM board_privacy WHERE personal_owner IS NOT NULL UNION ALL SELECT person FROM session_requesters UNION ALL SELECT person FROM personal_employees UNION ALL SELECT person FROM personal_employee_sessions",
  ).pluck().all() as string[];
  // A session's people may also be `unknown`, `unrecorded`, `nobody` or a connector's `email:`, which are no person slot.
  const behind = db.prepare("SELECT person FROM session_people").pluck().all() as string[];
  const named = (person: string): boolean => ["unknown", "unrecorded", "nobody"].includes(person) || person.startsWith("email:");
  return people.every(isPersonSlot) && behind.every((person) => named(person) || isPersonSlot(person));
}
