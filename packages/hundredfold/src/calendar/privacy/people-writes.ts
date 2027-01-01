import type { Database as DatabaseType } from "better-sqlite3";
import { employeeStanding } from "./personal-employees.js";
import { addChats } from "./session-chats.js";
import { addPeople, behindSession, startPeople, UNKNOWN_BEHIND, type Behind } from "./session-people.js";

/**
 * Who is behind a session once somebody writes into it (spec 013, call C85). Every way of writing into an existing session
 * names the people behind what is written and comes through here: a message, one sent for later, typing in the terminal view,
 * a comment that wakes it, a child's reply, an answered decision, a spoken word, an attachment. A way that names nobody is
 * `unknown`, so one that forgets to say fails shut.
 *
 * A person's own employee's chat is the exception: it is reachable by its person and their other employees alone, so
 * nobody else can write into it, and what comes back to it is a reply to a request it made (a child's answer, however many
 * hands that child has had). Its people stay as they were made, which is what its own children, and the messages it sends,
 * carry on. A chat behind what is written is still added: it closes that chat of theirs to private memory.
 */

/** Add these people behind the session `sessionId`, which something is being written into. */
export function recordWriters(db: DatabaseType, sessionId: string, behind: readonly string[] | undefined): void {
  const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  if (employeeStanding(db, employee).kind !== "ordinary") return addChats(db, sessionId, behind ?? []);
  addPeople(db, sessionId, behind && behind.length > 0 ? behind : UNKNOWN_BEHIND);
}

/** The people behind a delivery the gateway claims: the source session's, when a session sent it, and whoever the maker names. */
export function peopleOfDelivery(
  db: DatabaseType, delivery: { sourceKind: string; sourceId: string }, named: readonly string[] | undefined,
): Behind {
  const own = named ?? [];
  const sent = delivery.sourceKind === "session" ? [...behindSession(db, delivery.sourceId)] : [];
  const all = [...own, ...sent];
  return (all.length > 0 ? [...new Set(all)] : [...UNKNOWN_BEHIND]) as unknown as Behind;
}

/** A copy of a session has everybody behind its source, and whoever copied it. */
export function recordCopy(db: DatabaseType, source: string, copy: string, copiedBy: readonly string[]): void {
  startPeople(db, copy, [...behindSession(db, source), ...copiedBy]);
}
