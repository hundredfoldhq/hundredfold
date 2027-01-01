import type { Database as DatabaseType } from "better-sqlite3";
import { chatPersonOf } from "../../sessions/held/member-chats.js";
import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { chatClosed } from "./chat-access.js";
import { privateBoardsCarried, sessionsCarrying } from "./detect.js";
import { personSlots, Visibility } from "./readable.js";
import { closedOwnerOf, closedRunSessions, opensClosed } from "./run-sessions.js";
import { SHARED_CHAT } from "./session-chats.js";

/**
 * Who may read a session (FR-073, FR-078): one carrying private content, by being linked to a private Todo or by
 * having received some, is read by the members of those boards. A scheduler run's is first of all its calendar owner's
 * (run-sessions.ts), private boards or none. A session always reads itself.
 *
 * A session closed to private memory by a chat behind it (chat-access.ts) reads no chat that may hold some of it: one
 * carrying a private board whose memory store is in use (specs/017-memory-stores, FR-053), and so none of that chat's
 * files. Private boards' Todos, and boards with no store, are read as before.
 */

interface SessionRef {
  id: string;
  workItemId?: string | null;
}

const ownId = (visibility: Visibility): string | undefined =>
  visibility.reader.kind === "session" ? visibility.reader.sessionId : undefined;

/** The private-board half: everything the session carries is the reader's. */
function carriesOnlyReadable(visibility: Visibility, session: SessionRef): boolean {
  if (!visibility.active || session.id === ownId(visibility)) return true;
  return (!session.workItemId || visibility.canReadTodo(session.workItemId)) && visibility.canReadContent({ sessions: [{ id: session.id }] });
}

/**
 * Whether this account is on every private board the session carries, by its marks and by the Todo it is linked to. A
 * member's own chat is closed to them while they are not, as any session is to whoever is off its boards (FR-078).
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

const STORED_BOARDS_SQL = `SELECT privacy.department FROM board_privacy privacy
  JOIN memory_stores store ON store.id = 'board:' || privacy.department WHERE privacy.private = 1`;

/** The private boards whose memory store is in use. */
const storedBoards = (db: DatabaseType): string[] => db.prepare(STORED_BOARDS_SQL).pluck().all() as string[];

// A chat is given its parent's chats in the write that makes it, under the time it was made (sessions/registry.ts).
const MADE_CLOSED_SQL = `SELECT 1 FROM sessions child
  JOIN session_chats chat ON chat.session_id = child.id AND chat.added_at = child.created_at
 WHERE child.id = ? AND child.parent_session_id = ? AND chat.chat = ?`;

/**
 * Whether `parent` made this chat with a shared chat already behind it, so that it has had no private memory from its
 * first turn. A shared chat is nobody's own under any settings. A one-to-one chat behind it says nothing: `operatorId`
 * may have named it then, and the chat have recalled some.
 */
const madeClosed = (db: DatabaseType, parent: string, id: string): boolean =>
  db.prepare(MADE_CLOSED_SQL).pluck().get(id, parent, SHARED_CHAT) === 1;

/** Whether a chat behind the reader keeps it from this session, for what its transcript may hold of private memory. */
function keptFromMemory(visibility: Visibility, session: SessionRef): boolean {
  const reader = ownId(visibility);
  if (!visibility.active || reader === undefined || session.id === reader) return false;
  const db = initDb();
  const stored = new Set(storedBoards(db));
  if (!privateBoardsCarried(db, { sessions: [session] }).some((board) => stored.has(board))) return false;
  return chatClosed(db, reader) && !madeClosed(db, reader, session.id);
}

/** `keptFromMemory` asked the other way round, for a list. */
function sessionsKeptFromMemory(db: DatabaseType, visibility: Visibility): string[] {
  const reader = ownId(visibility);
  if (!visibility.active || reader === undefined) return [];
  const holding = sessionsCarrying(db, storedBoards(db)).filter((id) => id !== reader);
  if (holding.length === 0 || !chatClosed(db, reader)) return [];
  return holding.filter((id) => !madeClosed(db, reader, id));
}

export function canReadSession(visibility: Visibility, session: SessionRef): boolean {
  return !isClosedRun(visibility, session.id) && carriesOnlyReadable(visibility, session) && !keptFromMemory(visibility, session);
}

/** `canReadSession` for the rows of a list: the runs are read once for all of them, not once a row. */
export function sessionReader(visibility: Visibility): (session: SessionRef) => boolean {
  const db = initDb();
  const closed = new Set([...closedRunSessions(db, () => visibility.reader), ...sessionsKeptFromMemory(db, visibility)]);
  return (session) => (!closed.has(session.id) || session.id === ownId(visibility)) && carriesOnlyReadable(visibility, session);
}

/** The boards of the sessions a request names, so an agent's list may show what it asked about. */
function boardsNamed(db: DatabaseType, named: readonly string[]): Set<string> {
  const sessions = named.flatMap((id) => getSession(id) ?? []);
  return new Set(privateBoardsCarried(db, { sessions }));
}

/**
 * The sessions a list or search leaves out: the runs the reader may not open, those carrying a board the reader is not
 * on, for an agent session also those carrying any private board that no session it names carries, and for one closed to
 * private memory those that may hold some. Empty while no board is private and no run is closed to the reader.
 */
export function hiddenSessionIds(db: DatabaseType, visibility: Visibility, named: readonly string[] = []): string[] {
  const closed = closedRunSessions(db, () => visibility.reader);
  const carrying = visibility.active ? sessionsCarrying(db, visibility.hiddenBoards(boardsNamed(db, named))) : [];
  const kept = sessionsKeptFromMemory(db, visibility);
  if (closed.length + carrying.length + kept.length === 0) return [];
  const own = ownId(visibility);
  return [...new Set([...closed, ...carrying, ...kept])].filter((id) => id !== own);
}
