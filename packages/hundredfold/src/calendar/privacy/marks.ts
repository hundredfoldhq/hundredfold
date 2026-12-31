import type { Database as DatabaseType } from "better-sqlite3";
import { REMOTE_MCP_SESSION_SOURCE } from "../../sessions/remote-mcp-session.js";
import { sessionStanding } from "./personal-employees.js";
import { boardsOfTodos } from "./todo-boards.js";

/**
 * Session private marks (FR-078): a session that has received private content carries its board for the rest of its
 * life. This is the only module that reads or writes `session_private_marks`; a mark is only ever added. A session
 * needs no Todo link to carry one: its marks alone decide who reads it, and, for a held session, what a scheduled dispatch it armed may still
 * do. A mark limits no write a session makes: it keeps the session, and whatever it hands content to, readable by the
 * board's members alone. A remote connector anchor, one row for a person's every conversation, hands its marks on to what
 * it messages or delegates to only for `CONNECTOR_HAND_ON_MS` after its last read of that board (C34).
 *
 * Note marks (specs/025-notes-canvas, P8) sit beside them: a chat that received something of a person's note carries that
 * note for the rest of its life, whatever happens to boards or to the note, and `session_note_marks` is read and written
 * here and nowhere else. They are handed on as board marks are, with no exception for anybody's own.
 */

export const CONNECTOR_HAND_ON_MS = 60 * 60 * 1000;

export function recordMarks(db: DatabaseType, sessionId: string, boards: readonly string[]): void {
  if (boards.length === 0) return;
  const record = db.prepare(`INSERT INTO session_private_marks (session_id, department, first_at, last_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, department) DO UPDATE SET last_at = excluded.last_at`);
  const at = new Date().toISOString();
  for (const board of boards) record.run(sessionId, board, at, at);
}

const BOARDS_MARKED_SQL = `
SELECT DISTINCT mark.department FROM session_private_marks mark
  JOIN board_privacy privacy ON privacy.department = mark.department AND privacy.private = 1
 WHERE mark.session_id IN (SELECT value FROM json_each(?))`;

/** The private boards these sessions are marked with. */
export function markedBoards(db: DatabaseType, sessionIds: readonly string[]): string[] {
  return sessionIds.length > 0 ? db.prepare(BOARDS_MARKED_SQL).pluck().all(JSON.stringify(sessionIds)) as string[] : [];
}

/** The sessions marked with any of these boards. */
export function sessionsMarked(db: DatabaseType, boards: readonly string[]): string[] {
  return db.prepare("SELECT DISTINCT session_id FROM session_private_marks WHERE department IN (SELECT value FROM json_each(?))")
    .pluck().all(JSON.stringify(boards)) as string[];
}

/** A connector anchor is told by the source the gateway gave its row (gateway/remote-mcp/principal.ts); no caller sets one. */
function isConnectorAnchor(db: DatabaseType, sessionId: string): boolean {
  return db.prepare("SELECT 1 FROM sessions WHERE id = ? AND source = ?")
    .get(sessionId, REMOTE_MCP_SESSION_SOURCE) !== undefined;
}

/** The marks a session still hands on: all it has, less a connector anchor's lapsed ones. */
function handedOn<Mark extends { lastAt: string }>(db: DatabaseType, sessionId: string, marks: Mark[]): Mark[] {
  if (marks.length === 0 || !isConnectorAnchor(db, sessionId)) return marks;
  const cutoff = new Date(Date.now() - CONNECTOR_HAND_ON_MS).toISOString();
  return marks.filter((mark) => mark.lastAt > cutoff);
}

function liveMarks(db: DatabaseType, sessionId: string): Array<{ board: string; lastAt: string }> {
  const marks = db.prepare(`SELECT mark.department AS board, mark.last_at AS lastAt FROM session_private_marks mark
      JOIN board_privacy privacy ON privacy.department = mark.department AND privacy.private = 1
     WHERE mark.session_id = ?`).all(sessionId) as Array<{ board: string; lastAt: string }>;
  return handedOn(db, sessionId, marks);
}

/** The private board of the Todo the session is linked to. */
function linkedBoards(db: DatabaseType, sessionId: string): string[] {
  const workItemId = db.prepare("SELECT work_item_id FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  return boardsOfTodos(db, workItemId ? [workItemId] : []);
}

/** The private boards a session hands on with: its marks that still hold, and its linked Todo's board. */
export function boardsOfSession(db: DatabaseType, sessionId: string): string[] {
  return [...new Set([...liveMarks(db, sessionId).map((mark) => mark.board), ...linkedBoards(db, sessionId)])].sort();
}

/**
 * The personal board a person's own employee's session carries as its own (call C84): the department its employee is in, while
 * that employee is still the person's and the person an active owner or an active board member. Undefined for any other session, one of a stray, and one
 * whose employee has since gone: those carry their marks as today.
 */
export function ownPersonalBoardOf(db: DatabaseType, sessionId: string): string | undefined {
  const employee = db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  const standing = sessionStanding(db, sessionId, employee);
  return standing.kind === "personal" && (standing.activeOwner || standing.activeMember) ? standing.department : undefined;
}

/**
 * What a session hands on to whoever it messages, delegates to or spawns (call C84), so that they are readable by the board's
 * members alone. A person's own employee reads its person's board and calendar as its person does, so that one mark alone
 * travels nowhere. Any other private board it has read as well, and every session that is not one of these, hands on all its
 * marks: they are then what {@link boardsOfSession} says.
 */
export function boardsHeldBack(db: DatabaseType, sessionId: string): string[] {
  const marks = boardsOfSession(db, sessionId);
  if (marks.length === 0) return marks;
  const own = ownPersonalBoardOf(db, sessionId);
  return own !== undefined && marks.every((board) => board === own) ? [] : marks;
}

/** `to` has been handed something of `from`'s: what `from` hands on, which its own personal board's mark does not. */
export function inheritMarks(db: DatabaseType, from: string, to: string): void {
  recordMarks(db, to, boardsHeldBack(db, from));
  inheritNoteMarks(db, from, to);
}

/** `to` is a copy of `from`: it holds what `from` holds, all of it, its own personal board's mark included. */
export function copyMarks(db: DatabaseType, from: string, to: string): void {
  recordMarks(db, to, boardsOfSession(db, from));
  // A copy holds the source's words, however long ago the source read them: a connector anchor's lapsed marks included.
  recordNoteMarks(db, to, markedNotes(db, [from]));
}

/** Called before a session's Todo link changes: what it received through the link stays with it. */
export function keepLinkMark(db: DatabaseType, sessionId: string): void {
  // The linked board only: recording its own marks again would restart a connector anchor's window on every call.
  recordMarks(db, sessionId, linkedBoards(db, sessionId));
}

/** Every message the gateway pushes into a session is claimed once; what its source carries goes with it. */
export function markDelivery(db: DatabaseType, delivery: { targetSessionId: string; sourceKind: string; sourceId: string }): void {
  if (delivery.sourceKind === "session") inheritMarks(db, delivery.sourceId, delivery.targetSessionId);
  if (delivery.sourceKind === "work-item") {
    recordMarks(db, delivery.targetSessionId, boardsOfTodos(db, [delivery.sourceId]));
  }
}

/* ── Notes ──────────────────────────────────────────────────────────────────── */

export function recordNoteMarks(db: DatabaseType, sessionId: string, notes: readonly string[]): void {
  if (notes.length === 0) return;
  const record = db.prepare(`INSERT INTO session_note_marks (session_id, note_id, first_at, last_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, note_id) DO UPDATE SET last_at = excluded.last_at`);
  const at = new Date().toISOString();
  for (const note of notes) record.run(sessionId, note, at, at);
}

/** The notes these chats are marked with. */
export function markedNotes(db: DatabaseType, sessionIds: readonly string[]): string[] {
  return sessionIds.length === 0 ? [] : db.prepare("SELECT DISTINCT note_id FROM session_note_marks WHERE session_id IN (SELECT value FROM json_each(?))")
    .pluck().all(JSON.stringify(sessionIds)) as string[];
}

/** The chats marked with any of these notes. */
export function sessionsMarkedNote(db: DatabaseType, notes: readonly string[]): string[] {
  return notes.length === 0 ? [] : db.prepare("SELECT DISTINCT session_id FROM session_note_marks WHERE note_id IN (SELECT value FROM json_each(?))")
    .pluck().all(JSON.stringify(notes)) as string[];
}

/** Every note some chat is marked with. */
export function everyMarkedNote(db: DatabaseType): string[] {
  return db.prepare("SELECT DISTINCT note_id FROM session_note_marks").pluck().all() as string[];
}

/** The notes a chat hands on with: all it is marked with, less a connector anchor's lapsed ones. */
export function notesHandedOn(db: DatabaseType, sessionId: string): string[] {
  const marks = db.prepare("SELECT note_id AS note, last_at AS lastAt FROM session_note_marks WHERE session_id = ?")
    .all(sessionId) as Array<{ note: string; lastAt: string }>;
  return handedOn(db, sessionId, marks).map((mark) => mark.note);
}

/** `to` has been handed something of `from`'s: the notes `from` hands on. */
export function inheritNoteMarks(db: DatabaseType, from: string, to: string): void {
  // A chat handing itself its own would start a connector anchor's hour again.
  if (from !== to) recordNoteMarks(db, to, notesHandedOn(db, from));
}

/* ── Asked together ─────────────────────────────────────────────────────────── */

export interface PrivacyRows {
  boards: Array<{ department: string; personal_owner: string | null; changed_by: string }>;
  noteMarked: boolean;
}

/**
 * The private boards, and whether any chat is marked by a note, in the one statement the boards alone took: it is asked
 * for every live frame, and notes must cost an instance that has none no statement of its own. A row with no department
 * is the second answer.
 */
export function privacyRows(db: DatabaseType): PrivacyRows {
  const rows = db.prepare(`SELECT department, personal_owner, changed_by FROM board_privacy WHERE private = 1
    UNION ALL SELECT NULL, NULL, NULL WHERE EXISTS (SELECT 1 FROM session_note_marks)`)
    .all() as Array<{ department: string | null; personal_owner: string | null; changed_by: string }>;
  const boards = rows.filter((row): row is PrivacyRows["boards"][number] => row.department !== null);
  return { boards, noteMarked: boards.length < rows.length };
}

/** Whether a session is a scheduler run's, and the notes it is marked with, in one statement: asked for every frame of a member's socket. */
export function runAndNotes(db: DatabaseType, sessionId: string): { run: boolean; notes: string[] } {
  const row = db.prepare(`SELECT EXISTS (SELECT 1 FROM calendar_runs WHERE session_id = @sessionId) AS run,
      (SELECT json_group_array(note_id) FROM session_note_marks WHERE session_id = @sessionId) AS notes`)
    .get({ sessionId }) as { run: number; notes: string };
  return { run: row.run === 1, notes: JSON.parse(row.notes) as string[] };
}
