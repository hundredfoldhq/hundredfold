import type { Database as DatabaseType } from "better-sqlite3";
import { recordMarks } from "./marks.js";
import { employeeStanding } from "./personal-employees.js";

/**
 * Every session of a personal employee carries its personal board's mark from the write that makes it (call C82), so its
 * chats are readable only by that person and the department, whoever started them. Written in the session's own
 * transaction: there is no moment a session of one exists without it.
 */
export function markPersonalEmployeeSession(db: DatabaseType, sessionId: string, employee: string | null | undefined): void {
  const standing = employeeStanding(db, employee);
  if (standing.kind === "personal") recordMarks(db, sessionId, [standing.department]);
}
