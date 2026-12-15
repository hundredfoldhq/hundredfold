import type { Database as DatabaseType } from "better-sqlite3";
import { privateBoardsCarried } from "./detect.js";

/**
 * Session private marks (FR-078): a session that has received private content carries its board for the rest of its
 * life. A mark is only ever added. The mark gate and the session reads ask the detector, which counts them.
 */

export function recordMarks(db: DatabaseType, sessionId: string, boards: readonly string[]): void {
  if (boards.length === 0) return;
  const insert = db.prepare("INSERT OR IGNORE INTO session_private_marks (session_id, department, first_at) VALUES (?, ?, ?)");
  const at = new Date().toISOString();
  for (const board of boards) insert.run(sessionId, board, at);
}

/** The private boards a session carries: what it is marked with and the board of the Todo it is linked to. */
export function boardsOfSession(db: DatabaseType, sessionId: string): string[] {
  const workItemId = db.prepare("SELECT work_item_id FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined;
  return privateBoardsCarried(db, { sessions: [{ id: sessionId, workItemId }] });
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
    recordMarks(db, delivery.targetSessionId, privateBoardsCarried(db, { todos: [delivery.sourceId] }));
  }
}
