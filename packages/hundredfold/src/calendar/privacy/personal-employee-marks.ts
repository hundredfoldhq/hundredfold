import type { Database as DatabaseType } from "better-sqlite3";
import { recordMarks } from "./marks.js";
import { employeeStanding } from "./personal-employees.js";

/**
 * Every session of a personal employee carries its personal board's mark from the write that makes it (call C82), so its
 * chats are readable only by that person and the department, whoever started them. Written in the session's own
 * transaction: there is no moment a session of one exists without it. The same write says whose employee it was, so the
 * chat keeps reading as that person's employee or as nothing, never through whoever started it, once the employee is gone.
 */
export function markPersonalEmployeeSession(db: DatabaseType, sessionId: string, employee: string | null | undefined): void {
  const standing = employeeStanding(db, employee);
  if (standing.kind !== "personal") return;
  recordMarks(db, sessionId, [standing.department]);
  db.prepare("INSERT OR IGNORE INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(sessionId, employee, standing.department, standing.person, new Date().toISOString());
}
