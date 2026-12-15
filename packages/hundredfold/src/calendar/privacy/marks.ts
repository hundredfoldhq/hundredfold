import type { Database as DatabaseType } from "better-sqlite3";
import { boardsOfTodos } from "./todo-boards.js";

/**
 * Session private marks (FR-078): a session that has received private content carries its board for the rest of its
 * life. This is the only module that reads or writes `session_private_marks`; a mark is only ever added. A session
 * needs no Todo link to carry one: its marks alone decide who reads it and what it may write.
 */

export function recordMarks(db: DatabaseType, sessionId: string, boards: readonly string[]): void {
  if (boards.length === 0) return;
  const insert = db.prepare("INSERT OR IGNORE INTO session_private_marks (session_id, department, first_at) VALUES (?, ?, ?)");
  const at = new Date().toISOString();
  for (const board of boards) insert.run(sessionId, board, at);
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

/** The private boards a session carries: what it is marked with and the board of the Todo it is linked to. */
export function boardsOfSession(db: DatabaseType, sessionId: string): string[] {
  const workItemId = db.prepare("SELECT work_item_id FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  return [...new Set([...markedBoards(db, [sessionId]), ...boardsOfTodos(db, workItemId ? [workItemId] : [])])].sort();
}

/** `to` has been handed something of `from`'s. */
export function inheritMarks(db: DatabaseType, from: string, to: string): void {
  recordMarks(db, to, boardsOfSession(db, from));
}

/** Called before a session's Todo link changes: what it received through the link stays with it. */
export function keepLinkMark(db: DatabaseType, sessionId: string): void {
  inheritMarks(db, sessionId, sessionId);
}

/** Every message the gateway pushes into a session is claimed once; what its source carries goes with it. */
export function markDelivery(db: DatabaseType, delivery: { targetSessionId: string; sourceKind: string; sourceId: string }): void {
  if (delivery.sourceKind === "session") inheritMarks(db, delivery.sourceId, delivery.targetSessionId);
  if (delivery.sourceKind === "work-item") {
    recordMarks(db, delivery.targetSessionId, boardsOfTodos(db, [delivery.sourceId]));
  }
}
