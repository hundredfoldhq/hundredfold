import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { RequestPerson } from "./request-person.js";
import { addChats, chatsOf, isChatToken, SHARED_CHAT, startChats } from "./session-chats.js";

/**
 * Who is behind a session (spec 013, personal-department.md, call C85). A session's people are everybody who started it,
 * dispatched it, woke it with a comment or wrote in it, and (copied in as it happens) everybody behind its parent and behind
 * every session that sent it something. `session_people` keeps them as the account whenever it is known, and who of them is
 * the operator is worked out when it is asked, so a later confirmation or hand-over rewrites nothing.
 *
 * This is the only module that reads or writes the table. Rows are only added. A session with no row is one from before the
 * table, and reaches no personal employee: a way of starting one that forgets to write a row fails shut, and so does one that
 * writes into it (`addPeople`: the first people added to a session with no row come with `unrecorded`).
 *
 * The chats behind a session travel in the same lists, as `chat:` tokens, and are kept apart (`session-chats.ts`):
 * `peopleOf` answers people alone, `behindSession` both.
 */

/** The gateway's own token and the messaging connectors: a person on the gateway's machine, who stands for the operator. */
export const BEHIND_OPERATOR = OPERATOR_ASSIGNEE;
/** A browser or connector with no account, or an account that could not be read: somebody else once a choice is confirmed. */
export const BEHIND_UNKNOWN = "unknown";
/** The gateway started it by itself: a board walk, an auto-start, a sweep. */
export const BEHIND_NOBODY = "nobody";
/**
 * From before the records: what a session with no row carries (or an answer recorded before the answerer was kept). It says
 * "who wrote here earlier was not kept", which is not "somebody we cannot name wrote here": for reaching a personal employee it
 * counts as `unknown` does, and for whether a chat still acts for its person it is ignored, as a chat with no row is.
 */
export const BEHIND_UNRECORDED = "unrecorded";
/** A remote connector's account, named by the email that was verified. Resolved to the account when it is read. */
export const BEHIND_EMAIL_PREFIX = "email:";

/** What is behind a start or a write: the tokens stored in `session_people.person`, and any `chat:` ones. Never empty. */
export type Behind = readonly [string, ...string[]];

export const NOBODY_BEHIND: Behind = [BEHIND_NOBODY];
export const UNKNOWN_BEHIND: Behind = [BEHIND_UNKNOWN];

/**
 * What an app starts. The gateway cannot prove who called the app, a group's chat included, so what it starts counts as
 * having a shared chat behind it and reads no private memory (specs/017-memory-stores, FR-049).
 */
export const APP_BEHIND: Behind = [BEHIND_UNKNOWN, SHARED_CHAT];
export const UNRECORDED_BEHIND: Behind = [BEHIND_UNRECORDED];
export const OPERATOR_BEHIND: Behind = [BEHIND_OPERATOR];

/** A person slot (`@operator` or `user:<id>`) as what is behind a write: the account whenever the slot names one. */
export function behindSlot(slot: string | null | undefined): Behind {
  return slot ? [slot] : NOBODY_BEHIND;
}

/** A web or tool request as what is behind it: its account, the gateway's own token, or an unknown. */
export function behindRequest(person: RequestPerson): Behind {
  if (person.kind === "account") return [`user:${person.userId}`];
  return person.kind === "gateway" ? OPERATOR_BEHIND : UNKNOWN_BEHIND;
}

/**
 * Start the list of a session that is being made now (its own `createSession`, a copy, or the anchor of a connector account,
 * whose only people are the account its email names). Only this write may start a clean list: it is the one place that knows
 * the session has nobody behind it yet because it has just been made. A session that is gone has no row to add, and the
 * insert is ignored.
 */
export function startPeople(db: DatabaseType, sessionId: string, behind: readonly string[], at = new Date().toISOString()): void {
  const add = db.prepare("INSERT OR IGNORE INTO session_people (session_id, person, added_at) VALUES (?, ?, ?)");
  for (const person of behind) if (!isChatToken(person)) add.run(sessionId, person, at);
  startChats(db, sessionId, behind, at);
}

/**
 * Add these people behind a session that already exists. A session with no row is one from before the table (or one made
 * without its people), and it stays one nobody can vouch for: `unrecorded` goes in with the first people added, so that a write
 * does not turn "no row" into "only that person". The absence has to survive the first write.
 */
export function addPeople(db: DatabaseType, sessionId: string, behind: readonly string[]): void {
  db.transaction(() => {
    const vouched = db.prepare("SELECT 1 FROM session_people WHERE session_id = ? LIMIT 1").pluck().get(sessionId) === 1;
    addChats(db, sessionId, behind);
    startPeople(db, sessionId, vouched ? behind : [...behind, BEHIND_UNRECORDED]);
  })();
}

/** One indexed read: every row of the session, in the order they came. Empty for a session with none. */
export function peopleOf(db: DatabaseType, sessionId: string): string[] {
  return db.prepare("SELECT person FROM session_people WHERE session_id = ? ORDER BY added_at, person").pluck().all(sessionId) as string[];
}

/**
 * What a session carries to whatever it hands something to. A session with no row carries `unknown`, so that what it
 * touches does not come out clean of it: the absence must not be a way round (no row means no). Its chats go with it.
 */
export function behindSession(db: DatabaseType, sessionId: string): Behind {
  const people = peopleOf(db, sessionId);
  return [...(people.length > 0 ? people : UNRECORDED_BEHIND), ...chatsOf(db, sessionId)] as unknown as Behind;
}

/** `to` has been handed something, or started, by `from`. */
export function inheritPeople(db: DatabaseType, from: string, to: string): void {
  addPeople(db, to, behindSession(db, from));
}

/**
 * Everybody behind a session that is being made: whoever starts it, and everybody behind its parent (a session made by
 * another has all of its parent's). A start that names nobody is `nobody`, and a parent that has no row is `unknown`.
 */
export function behindStart(db: DatabaseType, started: Behind, parentSessionId?: string | null): Behind {
  const people = parentSessionId ? [...started, ...behindSession(db, parentSessionId)] : [...started];
  return [...new Set(people)] as unknown as Behind;
}
