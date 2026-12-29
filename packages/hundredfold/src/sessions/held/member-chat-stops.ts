import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Who ended a member's chat, and why, so that a member whose chat was ended by an owner is told so (call C97). One row for each
 * chat: a later stop replaces it, and the next message the member sends removes it, since that starts the chat again.
 *
 * The words an owner might have said are not kept here and there are none: the reason is one of a short list.
 */

export type StoppedBy = "owner" | "member";

/** Why a chat ended: an owner stopped it, or turned the member's assistants off, disabled the account, removed it, or changed its role. */
export type StopReason = "stopped" | "turned-off" | "disabled" | "removed" | "role-changed";

export interface ChatStop {
  by: StoppedBy;
  reason: StopReason;
  at: string;
}

export function recordChatStop(db: DatabaseType, sessionId: string, by: StoppedBy, reason: StopReason, at: string = new Date().toISOString()): void {
  db.prepare("INSERT OR REPLACE INTO member_chat_stops (session_id, by, reason, at) VALUES (?, ?, ?, ?)").run(sessionId, by, reason, at);
}

export function clearChatStop(db: DatabaseType, sessionId: string): void {
  db.prepare("DELETE FROM member_chat_stops WHERE session_id = ?").run(sessionId);
}

export function chatStopOf(db: DatabaseType, sessionId: string): ChatStop | undefined {
  return db.prepare("SELECT by, reason, at FROM member_chat_stops WHERE session_id = ?").get(sessionId) as ChatStop | undefined;
}
