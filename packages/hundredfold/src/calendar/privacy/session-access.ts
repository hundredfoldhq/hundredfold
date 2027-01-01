import type { Database as DatabaseType } from "better-sqlite3";
import { chatPersonOf } from "../../sessions/held/member-chats.js";
import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { notesCarried, privateBoardsCarried, sessionsCarrying } from "./detect.js";
import { sessionsMarkedNote } from "./marks.js";
import { personSlots, Visibility } from "./readable.js";
import { closedOwnerOf, closedRunSessions, opensClosed } from "./run-sessions.js";

/**
 * Who may read a session (FR-073, FR-078): one carrying private content, by being linked to a private Todo or by
 * having received some, is read by the members of those boards, and one marked by a note by those who may read it. A scheduler run's is first of all its calendar owner's
 * (run-sessions.ts), private boards or none. A session always reads itself.
 */

interface SessionRef {
  id: string;
  workItemId?: string | null;
}

const ownId = (visibility: Visibility): string | undefined =>
  visibility.reader.kind === "session" ? visibility.reader.sessionId : undefined;

/** The private half: everything the session carries is the reader's. */
function carriesOnlyReadable(visibility: Visibility, session: SessionRef): boolean {
  if (!visibility.anyMarked || session.id === ownId(visibility)) return true;
  return (!session.workItemId || visibility.canReadTodo(session.workItemId)) && visibility.canReadContent({ sessions: [{ id: session.id }] });
}

/**
 * Whether this account is on every private board the session carries, by its marks and by the Todo it is linked to, and
 * may read every note it is marked with. A member's own chat is closed to them while they are not, as any session is to
 * whoever is off its boards (FR-078) or may not read its notes (specs/025-notes-canvas, FR-032).
 */
export function memberReadsCarried(db: DatabaseType, userId: string, session: SessionRef): boolean {
  return carriesOnlyReadable(new Visibility(db, () => ({ kind: "person", slots: personSlots(db, userId) })), session);
}

/**
 * Whether the session is a board member's chat that is closed to that member now. Nothing is started, woken or written in
 * one: what it then said, its member could not read, stop or see the cost of. False for every other session.
 */
export function isClosedToItsMember(db: DatabaseType, sessionId: string): boolean {
  const userId = memberIdOf(chatPersonOf(db, sessionId));
  return userId !== undefined && !memberReadsCarried(db, userId, getSession(sessionId) ?? { id: sessionId });
}

/** Whether the session is a scheduler run's, or a board member's chat, that this reader may not open (calls C38 and C97). */
export function isClosedRun(visibility: Visibility, sessionId: string): boolean {
  const owner = closedOwnerOf(initDb(), sessionId);
  return owner !== undefined && sessionId !== ownId(visibility) && !opensClosed(visibility.reader, owner);
}

export function canReadSession(visibility: Visibility, session: SessionRef): boolean {
  return !isClosedRun(visibility, session.id) && carriesOnlyReadable(visibility, session);
}

/** `canReadSession` for the rows of a list: the runs are read once for all of them, not once a row. */
export function sessionReader(visibility: Visibility): (session: SessionRef) => boolean {
  const closed = new Set(closedRunSessions(initDb(), () => visibility.reader));
  return (session) => (!closed.has(session.id) || session.id === ownId(visibility)) && carriesOnlyReadable(visibility, session);
}

/** The boards or notes of the sessions a request names, so an agent's list may show what it asked about. */
function carriedByNamed(db: DatabaseType, named: readonly string[], carried: typeof privateBoardsCarried): Set<string> {
  const sessions = named.flatMap((id) => getSession(id) ?? []);
  return new Set(carried(db, { sessions }));
}

/**
 * The sessions a list or search leaves out: the runs the reader may not open, those carrying a board the reader is not
 * on or marked with a note it may not read, and for an agent session also those carrying any private board or note that
 * no session it names carries. Empty while nothing is private and no run is closed to the reader.
 */
export function hiddenSessionIds(db: DatabaseType, visibility: Visibility, named: readonly string[] = []): string[] {
  const closed = closedRunSessions(db, () => visibility.reader);
  const carrying = visibility.active ? sessionsCarrying(db, visibility.hiddenBoards(carriedByNamed(db, named, privateBoardsCarried))) : [];
  const noted = visibility.noteMarked ? sessionsMarkedNote(db, visibility.hiddenNotes(carriedByNamed(db, named, notesCarried))) : [];
  if (closed.length + carrying.length + noted.length === 0) return [];
  const own = ownId(visibility);
  return [...new Set([...closed, ...carrying, ...noted])].filter((id) => id !== own);
}
