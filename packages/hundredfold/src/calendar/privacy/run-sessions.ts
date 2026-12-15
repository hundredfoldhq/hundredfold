import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { Reader } from "./readable.js";
import { requesterOf } from "./requesters.js";

/**
 * Who may read a scheduler run's session (plan call C38). One on a member's calendar holds their rules, busy time and
 * Todos, so it is theirs alone whichever boards it touched: the instance owner, employees and other members may not
 * open it, as they may not open the calendar. One on the operator's calendar is under the private-board rules like any
 * session, except that no member reads it.
 *
 * Whose run it is comes from the `calendar_runs` row, which the gateway writes with the session and never deletes: not
 * from the session, its key or its words.
 */

/** The calendar a session's run plans; undefined for a session that is no run's. */
export function runOwner(db: DatabaseType, sessionId: string): string | undefined {
  return db.prepare("SELECT owner FROM calendar_runs WHERE session_id = ?").pluck().get(sessionId) as string | undefined;
}

/** Whether the session is a run's on a member's calendar. */
export function isMemberRun(db: DatabaseType, sessionId: string): boolean {
  return (runOwner(db, sessionId) ?? OPERATOR_ASSIGNEE) !== OPERATOR_ASSIGNEE;
}

/** A member in the app, or through the remote connector, which acts for the account behind it (call C32). */
function isMemberReader(db: DatabaseType, reader: Reader): boolean {
  if (reader.kind === "person") return !reader.slots.includes(OPERATOR_ASSIGNEE);
  if (reader.kind !== "session") return false;
  const requester = requesterOf(db, reader.sessionId);
  return requester?.source === "connector" && requester.person !== OPERATOR_ASSIGNEE;
}

/** Whether this reader may open the runs of `owner`'s calendar. A run's own session is the caller's to let through. */
export function opensRunsOf(db: DatabaseType, reader: Reader, owner: string): boolean {
  if (owner === OPERATOR_ASSIGNEE) return !isMemberReader(db, reader);
  return reader.kind === "person" && reader.slots.includes(owner);
}

const SESSIONS_OF_SQL = "SELECT session_id FROM calendar_runs WHERE session_id IS NOT NULL AND owner IN (SELECT value FROM json_each(?))";

const runOwners = (db: DatabaseType): string[] => db.prepare("SELECT DISTINCT owner FROM calendar_runs WHERE session_id IS NOT NULL").pluck().all() as string[];

const sessionsOf = (db: DatabaseType, owners: readonly string[]): string[] =>
  (owners.length > 0 ? db.prepare(SESSIONS_OF_SQL).pluck().all(JSON.stringify(owners)) as string[] : []);

/** Every run's session the reader may not open. The reader is asked for only once there is a run. */
export function closedRunSessions(db: DatabaseType, reader: () => Reader): string[] {
  return sessionsOf(db, runOwners(db).filter((owner) => !opensRunsOf(db, reader(), owner)));
}

/** The sessions of runs on members' calendars, which the gateway hands no one's message or notice. */
export function memberRunSessions(db: DatabaseType): string[] {
  return sessionsOf(db, runOwners(db).filter((owner) => owner !== OPERATOR_ASSIGNEE));
}
