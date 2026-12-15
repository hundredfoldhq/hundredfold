import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Rows the private-board tests write directly: the routes that make a board private are a later stream's, and the
 * reading rules take the tables as they find them.
 */

const AT = "2026-01-01T00:00:00.000Z";

export function makePrivate(db: DatabaseType, department: string, opts: { personalOwner?: string; changedBy?: string } = {}): void {
  db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES (?, 1, ?, ?, ?)")
    .run(department, opts.personalOwner ?? null, opts.changedBy ?? "@operator", AT);
}

export function grantEmployee(db: DatabaseType, department: string, employee: string): void {
  db.prepare("INSERT OR REPLACE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, ?, '@operator', ?)")
    .run(department, employee, AT);
}

export function markSession(db: DatabaseType, sessionId: string, department: string): void {
  db.prepare("INSERT OR IGNORE INTO session_private_marks (session_id, department, first_at, last_at) VALUES (?, ?, ?, ?)")
    .run(sessionId, department, AT, AT);
}

export function clearPrivacy(db: DatabaseType): void {
  for (const table of ["board_privacy", "board_employee_grants", "session_requesters", "session_private_marks"]) db.exec(`DELETE FROM ${table}`);
}

/** The same path segment with its first letter percent-encoded, which a route decodes to the same id. */
export const encodedId = (id: string): string => `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`;
