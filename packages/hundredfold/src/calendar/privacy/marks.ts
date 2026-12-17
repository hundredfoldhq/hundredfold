import type { Database as DatabaseType } from "better-sqlite3";
import { REMOTE_MCP_SESSION_SOURCE } from "../../sessions/remote-mcp-session.js";
import { sessionStanding } from "./personal-employees.js";
import { boardsOfTodos } from "./todo-boards.js";

/**
 * Session private marks (FR-078): a session that has received private content carries its board for the rest of its
 * life. This is the only module that reads or writes `session_private_marks`; a mark is only ever added. A session
 * needs no Todo link to carry one: its marks alone decide who reads it and what it may write. A remote connector
 * anchor, one row for a person's every conversation, is the exception for writing only: its marks hold writes back
 * for `CONNECTOR_WRITE_GATE_MS` after its last read of that board (C34).
 */

export const CONNECTOR_WRITE_GATE_MS = 60 * 60 * 1000;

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

/** The marks that still hold a session's writes back: all it has, less a connector anchor's lapsed ones. */
function writeMarks(db: DatabaseType, sessionId: string): Array<{ board: string; lastAt: string }> {
  const marks = db.prepare(`SELECT mark.department AS board, mark.last_at AS lastAt FROM session_private_marks mark
      JOIN board_privacy privacy ON privacy.department = mark.department AND privacy.private = 1
     WHERE mark.session_id = ?`).all(sessionId) as Array<{ board: string; lastAt: string }>;
  if (marks.length === 0 || !isConnectorAnchor(db, sessionId)) return marks;
  const cutoff = new Date(Date.now() - CONNECTOR_WRITE_GATE_MS).toISOString();
  return marks.filter((mark) => mark.lastAt > cutoff);
}

/** The private board of the Todo the session is linked to. */
function linkedBoards(db: DatabaseType, sessionId: string): string[] {
  const workItemId = db.prepare("SELECT work_item_id FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  return boardsOfTodos(db, workItemId ? [workItemId] : []);
}

/** The private boards a session writes and hands on with: its marks that still hold, and its linked Todo's board. */
export function boardsOfSession(db: DatabaseType, sessionId: string): string[] {
  return [...new Set([...writeMarks(db, sessionId).map((mark) => mark.board), ...linkedBoards(db, sessionId)])].sort();
}

/** When a connector anchor's writes open again; undefined where time alone will not open them. */
export function writesReopenAt(db: DatabaseType, sessionId: string): string | undefined {
  if (!isConnectorAnchor(db, sessionId) || linkedBoards(db, sessionId).length > 0) return undefined;
  const last = writeMarks(db, sessionId).map((mark) => mark.lastAt).sort().at(-1);
  return last ? new Date(Date.parse(last) + CONNECTOR_WRITE_GATE_MS).toISOString() : undefined;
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
 * What a session holds its writes back for, and hands on to whoever it writes to (call C84). A person's own employee reads its
 * person's board and calendar as its person does, and what it says of them in its own words is its person's to say, so that one
 * mark alone holds nothing back and travels nowhere. Any other private board it has read as well, and every session that is
 * not one of these, is held to all its marks: they are then what {@link boardsOfSession} says.
 */
export function boardsHeldBack(db: DatabaseType, sessionId: string): string[] {
  const marks = boardsOfSession(db, sessionId);
  if (marks.length === 0) return marks;
  const own = ownPersonalBoardOf(db, sessionId);
  return own !== undefined && marks.every((board) => board === own) ? [] : marks;
}

/** Whether this session's only marks are its own personal board's: what a person's own employee carries from its first moment. */
export function carriesOnlyItsOwnBoard(db: DatabaseType, sessionId: string): boolean {
  const marks = boardsOfSession(db, sessionId);
  return marks.length > 0 && boardsHeldBack(db, sessionId).length === 0;
}

/** `to` has been handed something of `from`'s: what `from` holds its writes back for, which its own personal board's mark does not. */
export function inheritMarks(db: DatabaseType, from: string, to: string): void {
  recordMarks(db, to, boardsHeldBack(db, from));
}

/** `to` is a copy of `from`: it holds what `from` holds, all of it, its own personal board's mark included. */
export function copyMarks(db: DatabaseType, from: string, to: string): void {
  recordMarks(db, to, boardsOfSession(db, from));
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
