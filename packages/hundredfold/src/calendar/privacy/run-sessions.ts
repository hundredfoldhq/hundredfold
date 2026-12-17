import type { Database as DatabaseType } from "better-sqlite3";
import type { Reader } from "./readable.js";

/**
 * Who may read a scheduler run's session (plan calls C38 and C86). A run holds its person's rules, busy time and Todos, so
 * it is theirs alone, on the operator's calendar as on anyone's, whichever boards it touched: the instance owner, employees
 * (their own personal employees included), connectors and other people may not open it, as they may not open the calendar.
 * The run's record, and the reasons in it, are read by whoever may open the calendar and is on every board the run carried
 * (`runView`), and a person's chat with their planner answers from that record, never by opening the run's session.
 *
 * Whose run it is comes from the `calendar_runs` row, which the gateway writes with the session and never deletes: not
 * from the session, its key or its words. That holds for a run made before this rule, since the row is all it asks.
 */

/** The calendar a session's run plans; undefined for a session that is no run's. */
export function runOwner(db: DatabaseType, sessionId: string): string | undefined {
  return db.prepare("SELECT owner FROM calendar_runs WHERE session_id = ?").pluck().get(sessionId) as string | undefined;
}

/** Whether the session is a scheduler run's, whoever's calendar it planned. */
export function isRun(db: DatabaseType, sessionId: string): boolean {
  return runOwner(db, sessionId) !== undefined;
}

/**
 * Whether this reader may open the runs of `owner`'s calendar: the person whose calendar it is, in the app, and nobody else.
 * A session never does (an employee's, a connector's, another of the person's own employees'): a run's own session is the
 * caller's to let through.
 */
export function opensRunsOf(reader: Reader, owner: string): boolean {
  return reader.kind === "person" && reader.slots.includes(owner);
}

const SESSIONS_OF_SQL = "SELECT session_id FROM calendar_runs WHERE session_id IS NOT NULL AND owner IN (SELECT value FROM json_each(?))";

const runOwners = (db: DatabaseType): string[] => db.prepare("SELECT DISTINCT owner FROM calendar_runs WHERE session_id IS NOT NULL").pluck().all() as string[];

const sessionsOf = (db: DatabaseType, owners: readonly string[]): string[] =>
  (owners.length > 0 ? db.prepare(SESSIONS_OF_SQL).pluck().all(JSON.stringify(owners)) as string[] : []);

/** Every run's session the reader may not open. The reader is asked for only once there is a run. */
export function closedRunSessions(db: DatabaseType, reader: () => Reader): string[] {
  return sessionsOf(db, runOwners(db).filter((owner) => !opensRunsOf(reader(), owner)));
}

/** The sessions of every run, which the gateway hands no one's message or notice, and which no tag, copy or manager's notice reaches. */
export function runSessions(db: DatabaseType): string[] {
  return sessionsOf(db, runOwners(db));
}
