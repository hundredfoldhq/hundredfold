import type { Database as DatabaseType } from "better-sqlite3";
import { getHold } from "../../sessions/held/held-sessions.js";
import { chatPersonOf, chatPersons, chatSessionsOf } from "../../sessions/held/member-chats.js";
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
 *
 * A chat of a board member's own employee is closed the same way (call C97), and to the same readers: the member's own, in the app. The
 * owners see what the chats cost and which employee ran, never a title or a word, by any list, search, feed or socket. Whose chat it
 * is comes from the hold row alone, so it stays so for an account that is disabled, removed or made an owner: an owner made from a member
 * reads their old chats in the ordinary list, and nobody else does.
 */

/** The calendar a session's run plans; undefined for a session that is no run's. */
export function runOwner(db: DatabaseType, sessionId: string): string | undefined {
  return db.prepare("SELECT owner FROM calendar_runs WHERE session_id = ?").pluck().get(sessionId) as string | undefined;
}

/** Whether the session is a scheduler run's, whoever's calendar it planned. */
export function isRun(db: DatabaseType, sessionId: string): boolean {
  return runOwner(db, sessionId) !== undefined;
}

/** A closed session's person, and whether it is a scheduler run's or a chat's: they are opened by different readers. */
export interface ClosedOwner { person: string; kind: "run" | "chat" }

/** The person whose scheduler run or whose own employee's chat this session is, or undefined: the one whose it is to open. */
export function closedOwnerOf(db: DatabaseType, sessionId: string): ClosedOwner | undefined {
  const run = runOwner(db, sessionId);
  if (run !== undefined) return { person: run, kind: "run" };
  const chat = chatPersonOf(db, sessionId);
  return chat === undefined ? undefined : { person: chat, kind: "chat" };
}

/**
 * Whether this reader may open a chat of `person`'s: the person themselves in the app (a member made an owner reads their old chats), and a
 * session held for them, which is one of their own employees writing into another of their chats (the held router judges which, call C94).
 */
export function opensChatsOf(reader: Reader, person: string): boolean {
  if (opensRunsOf(reader, person)) return true;
  return reader.kind === "session" && getHold(reader.sessionId)?.person === person;
}

/** Whether this reader may open what `owner` has closed: a run is read by its person alone, a chat by them and by their own held employees. */
export function opensClosed(reader: Reader, closed: ClosedOwner): boolean {
  return closed.kind === "run" ? opensRunsOf(reader, closed.person) : opensChatsOf(reader, closed.person);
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

/** Every run's session and member's chat the reader may not open. The reader is asked for only once there is one. */
export function closedRunSessions(db: DatabaseType, reader: () => Reader): string[] {
  const closedRuns = runOwners(db).filter((owner) => !opensRunsOf(reader(), owner));
  const closedChats = chatPersons(db).filter((person) => !opensChatsOf(reader(), person));
  return [...sessionsOf(db, closedRuns), ...chatSessionsOf(db, closedChats)];
}

/** The sessions of every run and every member's chat, which the gateway hands no one's message or notice, and which no tag, copy or manager's notice reaches. */
export function runSessions(db: DatabaseType): string[] {
  const everyone = [...new Set([...runOwners(db), ...chatPersons(db)])];
  return [...sessionsOf(db, everyone), ...chatSessionsOf(db, everyone)];
}
