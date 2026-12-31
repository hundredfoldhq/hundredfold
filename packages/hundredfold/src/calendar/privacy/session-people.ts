import type { Database as DatabaseType } from "better-sqlite3";
import { isPersonSlot } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import type { RequestPerson } from "./request-person.js";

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
 * It also keeps the list of its own that human notes are judged by (`session_note_people`, specs/025-notes-canvas, P7), and
 * is the only module that reads or writes that. Every write of `session_people` takes what goes on that list as an argument it
 * must be given. The two differ: this module's first list leaves people out on purpose, such as who wrote a hook or who
 * answered a person's own agent, and the second leaves out nobody. Who is behind a chat for notes is asked of
 * `peopleBehindChat` (notes/human/chat-people.ts), never of the rows.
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

/** What is behind a start or a write: the tokens stored in `session_people.person`. Never empty. */
export type Behind = readonly [string, ...string[]];

export const NOBODY_BEHIND: Behind = [BEHIND_NOBODY];
export const UNKNOWN_BEHIND: Behind = [BEHIND_UNKNOWN];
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

declare const noteBrand: unique symbol;

/**
 * Everybody behind a start or a write, for human notes: `@operator`, `user:<id>`, a connector's `email:`, `unrecorded` for
 * somebody who cannot be named, and `nobody` alone for the gateway's own words. Never empty. Branded, so that a `Behind` is
 * never passed for it: build one with `asNoteBehind`, or ask `peopleBehindChat` for a chat's.
 */
export type NoteBehind = readonly string[] & { readonly [noteBrand]: true };

/**
 * Both, or neither. Neither records nothing, and a chat that nothing is recorded for reads as "not recorded" to notes and as
 * unknown or from before the records to everything else.
 */
export type BehindBoth =
  | { behind: Behind; noteBehind: NoteBehind }
  | { behind?: undefined; noteBehind?: NoteBehind };

/** The same for the other way of naming the people, `people`. */
export type PeopleBoth =
  | { people: readonly string[]; noteBehind: NoteBehind }
  | { people?: undefined; noteBehind?: NoteBehind };

/** The list alone, where a writer of it has a value of its own for `session_people`, or none. */
export type BehindClaim =
  | { behind: readonly string[]; noteBehind: NoteBehind }
  | { behind?: undefined; noteBehind?: NoteBehind };

/**
 * The writers as the list keeps them. Whoever cannot be named is `unrecorded`, and so is an empty list: only `nobody`, said in
 * as many words, says that no person is behind something. `nobody` beside a person adds nothing and goes.
 */
export function asNoteBehind(writers: readonly string[]): NoteBehind {
  const kept = (writer: string): boolean =>
    isPersonSlot(writer) || writer === BEHIND_NOBODY || writer.startsWith(BEHIND_EMAIL_PREFIX);
  const people = new Set(writers.map((writer) => (kept(writer) ? writer : BEHIND_UNRECORDED)));
  if (people.size > 1) people.delete(BEHIND_NOBODY);
  if (people.size === 0) people.add(BEHIND_UNRECORDED);
  return [...people] as unknown as NoteBehind;
}

// Written out, not built: nothing may be called while the modules of this cycle are still loading.
export const NOTE_NOBODY = [BEHIND_NOBODY] as readonly string[] as NoteBehind;
export const NOTE_UNRECORDED = [BEHIND_UNRECORDED] as readonly string[] as NoteBehind;

/** Everybody in any of these. Parts that are not there add nobody; with no part there at all it is `unrecorded`. */
export function joinNoteBehind(...parts: ReadonlyArray<readonly string[] | undefined>): NoteBehind {
  return asNoteBehind(parts.flatMap((part) => part ?? []));
}

/**
 * Add to the list of a session that is being made now. `at` moves forward each time somebody is added again. A writer that
 * got past the types with nothing to say records that nobody can be named.
 */
export function startNotePeople(db: DatabaseType, sessionId: string, people: NoteBehind = NOTE_UNRECORDED): void {
  const add = db.prepare(`INSERT INTO session_note_people (session_id, person, at) VALUES (?, ?, ?)
    ON CONFLICT(session_id, person) DO UPDATE SET at = excluded.at`);
  const at = new Date().toISOString();
  for (const person of people) add.run(sessionId, person, at);
}

/**
 * Add to the list of a session that already exists. One with no row is "not recorded", and stays so: `unrecorded` goes in with
 * the first people added, as `addPeople` does for the other list.
 */
export function addNotePeople(db: DatabaseType, sessionId: string, people: NoteBehind = NOTE_UNRECORDED): void {
  db.transaction(() => {
    const vouched = hasNotePeople(db, sessionId);
    startNotePeople(db, sessionId, vouched ? people : [...people, BEHIND_UNRECORDED] as unknown as NoteBehind);
  })();
}

export function hasNotePeople(db: DatabaseType, sessionId: string): boolean {
  return db.prepare("SELECT 1 FROM session_note_people WHERE session_id = ? LIMIT 1").pluck().get(sessionId) === 1;
}

/** The rows as they are. Only `peopleBehindChat` reads them: they are not the whole answer. */
export function noteRowsOf(db: DatabaseType, sessionId: string): Array<{ person: string; at: string }> {
  return db.prepare("SELECT person, at FROM session_note_people WHERE session_id = ? ORDER BY at, person").all(sessionId) as Array<{ person: string; at: string }>;
}

/** What a chat was copied from, kept for human notes: a copy can what its source can (specs/025-notes-canvas, FR-031). */
export function recordNoteCopy(db: DatabaseType, source: string, copy: string): void {
  db.prepare("INSERT OR IGNORE INTO session_note_copies (session_id, source_id) VALUES (?, ?)").run(copy, source);
}

/**
 * The chat that started this one, kept where that is not the chat it is recorded under: a caller may name its child's parent,
 * and human notes judge a chat by both (specs/025-notes-canvas, P7). Written in the transaction that makes the session.
 */
export function recordNoteStarter(db: DatabaseType, sessionId: string, starterId: string): void {
  db.prepare("INSERT OR IGNORE INTO session_note_starters (session_id, starter_id) SELECT id, ? FROM sessions WHERE id = ? AND parent_session_id IS NOT ?")
    .run(starterId, sessionId, starterId);
}

export function noteStarterOf(db: DatabaseType, sessionId: string): string | undefined {
  return db.prepare("SELECT starter_id FROM session_note_starters WHERE session_id = ?").pluck().get(sessionId) as string | undefined;
}

export function noteCopySource(db: DatabaseType, sessionId: string): string | undefined {
  return db.prepare("SELECT source_id FROM session_note_copies WHERE session_id = ?").pluck().get(sessionId) as string | undefined;
}

/**
 * Start the list of a session that is being made now (its own `createSession`, a copy, or the anchor of a connector account,
 * whose only people are the account its email names). Only this write may start a clean list: it is the one place that knows
 * the session has nobody behind it yet because it has just been made. A session that is gone has no row to add, and the
 * insert is ignored.
 */
export function startPeople(db: DatabaseType, sessionId: string, behind: readonly string[], noteBehind: NoteBehind): void {
  insertPeople(db, sessionId, behind);
  startNotePeople(db, sessionId, noteBehind);
}

function insertPeople(db: DatabaseType, sessionId: string, behind: readonly string[]): void {
  const add = db.prepare("INSERT OR IGNORE INTO session_people (session_id, person, added_at) VALUES (?, ?, ?)");
  const at = new Date().toISOString();
  for (const person of behind) add.run(sessionId, person, at);
}

/**
 * Add these people behind a session that already exists. A session with no row is one from before the table (or one made
 * without its people), and it stays one nobody can vouch for: `unrecorded` goes in with the first people added, so that a write
 * does not turn "no row" into "only that person". The absence has to survive the first write.
 */
export function addPeople(db: DatabaseType, sessionId: string, behind: readonly string[], noteBehind: NoteBehind): void {
  db.transaction(() => {
    const vouched = db.prepare("SELECT 1 FROM session_people WHERE session_id = ? LIMIT 1").pluck().get(sessionId) === 1;
    insertPeople(db, sessionId, vouched ? behind : [...behind, BEHIND_UNRECORDED]);
    addNotePeople(db, sessionId, noteBehind);
  })();
}

/** One indexed read: every row of the session, in the order they came. Empty for a session with none. */
export function peopleOf(db: DatabaseType, sessionId: string): string[] {
  return db.prepare("SELECT person FROM session_people WHERE session_id = ? ORDER BY added_at, person").pluck().all(sessionId) as string[];
}

/**
 * What a session carries to whatever it hands something to. A session with no row carries `unknown`, so that what it
 * touches does not come out clean of it: the absence must not be a way round (no row means no).
 */
export function behindSession(db: DatabaseType, sessionId: string): Behind {
  const people = peopleOf(db, sessionId);
  return people.length > 0 ? people as unknown as Behind : UNRECORDED_BEHIND;
}

/** `to` has been handed something, or started, by `from`. `noteBehind` is `peopleBehindChat` of `from`. */
export function inheritPeople(db: DatabaseType, from: string, to: string, noteBehind: NoteBehind): void {
  addPeople(db, to, behindSession(db, from), noteBehind);
}

/**
 * Everybody behind a session that is being made: whoever starts it, and everybody behind its parent (a session made by
 * another has all of its parent's). A start that names nobody is `nobody`, and a parent that has no row is `unknown`.
 */
export function behindStart(db: DatabaseType, started: Behind, parentSessionId?: string | null): Behind {
  const people = parentSessionId ? [...started, ...behindSession(db, parentSessionId)] : [...started];
  return [...new Set(people)] as unknown as Behind;
}
