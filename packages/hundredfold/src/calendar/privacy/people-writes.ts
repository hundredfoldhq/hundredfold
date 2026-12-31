import type { Database as DatabaseType } from "better-sqlite3";
import { noteBehindTodos, peopleBehindChat } from "../../notes/human/chat-people.js";
import { employeeStanding } from "./personal-employees.js";
import { addNotePeople, addPeople, behindSession, joinNoteBehind, NOTE_UNRECORDED, startPeople, UNKNOWN_BEHIND, type Behind, type NoteBehind } from "./session-people.js";

/**
 * Who is behind a session once somebody writes into it (spec 013, call C85). Every way of writing into an existing session
 * names the people behind what is written and comes through here: a message, one sent for later, typing in the terminal view,
 * a comment that wakes it, a child's reply, an answered decision, a spoken word, an attachment. A way that names nobody is
 * `unknown`, so one that forgets to say fails shut.
 *
 * A person's own employee's chat is the exception: it is reachable by its person and their other employees alone, so
 * nobody else can write into it, and what comes back to it is a reply to a request it made (a child's answer, however many
 * hands that child has had). Its people stay as they were made, which is what its own children, and the messages it sends,
 * carry on. The list human notes are judged by is written for every chat, that one too.
 */

/** Add these people behind the session `sessionId`, which something is being written into. */
export function recordWriters(db: DatabaseType, sessionId: string, behind: readonly string[] | undefined, noteBehind: NoteBehind): void {
  db.transaction(() => {
    const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
    if (employeeStanding(db, employee).kind !== "ordinary") return addNotePeople(db, sessionId, noteBehind);
    addPeople(db, sessionId, behind && behind.length > 0 ? behind : UNKNOWN_BEHIND, noteBehind);
  })();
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

/**
 * The same for notes. A chat that sends something carries everybody behind it, and words about a Todo, its writers, whether or
 * not the maker says so; `named` is whoever else the maker knows of. With neither, nobody can say.
 */
export function noteBehindOfDelivery(
  db: DatabaseType, delivery: { targetSessionId: string; sourceKind: string; sourceId: string }, named: NoteBehind | undefined,
): NoteBehind {
  const sent = delivery.sourceKind === "session" ? peopleBehindChat(db, delivery.sourceId) : undefined;
  const quoted = delivery.sourceKind === "work-item" ? noteBehindTodos(db, [delivery.sourceId], delivery.targetSessionId) : undefined;
  // Only a chat speaks for itself: a maker that names nobody, for words from anywhere else, is not recorded.
  return joinNoteBehind(named ?? (sent ? undefined : NOTE_UNRECORDED), sent, quoted);
}

/** A copy of a session has everybody behind its source, and whoever copied it. */
export function recordCopy(db: DatabaseType, source: string, copy: string, copiedBy: readonly string[], noteCopiedBy: NoteBehind): void {
  startPeople(db, copy, [...behindSession(db, source), ...copiedBy], joinNoteBehind(peopleBehindChat(db, source), noteCopiedBy));
}
