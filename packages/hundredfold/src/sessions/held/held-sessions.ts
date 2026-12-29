import type { Database as DatabaseType } from "better-sqlite3";
import { initDb } from "../../shared/db.js";

/**
 * Held sessions. A session is held when the person it belongs to is not an active owner as it is made; it has the
 * gateway's own tools, the list recorded here, and nothing else. A scheduler run on a board member's calendar is held
 * the same way, with its own tools as its list.
 */

/** The person of the check's own chats (check/start.ts): no account, and only a version that is being checked runs their turns. */
export const HOLD_CHECK_PERSON = "held-check";

/** The toolsets a held session may be held to: served by the gateway's own server and by nothing else. */
export type HeldToolset = "held-chat" | "calendar-run";

export interface HeldGrant {
  /** The person the session belongs to. */
  person: string;
  toolset: HeldToolset;
  /** The names of the tools it is held to, as the gateway's server serves them. */
  tools: string[];
}

export interface HeldRecord extends HeldGrant {
  sessionId: string;
  madeAt: string;
  closedAt: string | null;
  closedReason: string | null;
}

interface HeldRow {
  session_id: string; person: string; toolset: HeldToolset; tools: string; made_at: string;
  closed_at: string | null; closed_reason: string | null;
}

function toRecord(row: HeldRow): HeldRecord {
  return {
    sessionId: row.session_id, person: row.person, toolset: row.toolset, tools: JSON.parse(row.tools) as string[],
    madeAt: row.made_at, closedAt: row.closed_at, closedReason: row.closed_reason,
  };
}

/** Written in the write that makes the session: the caller passes the same connection, inside its transaction. */
export function recordHold(db: DatabaseType, sessionId: string, grant: HeldGrant, now: string = new Date().toISOString()): void {
  db.prepare("INSERT INTO held_sessions (session_id, person, toolset, tools, made_at) VALUES (?, ?, ?, ?, ?)")
    .run(sessionId, grant.person, grant.toolset, JSON.stringify(grant.tools), now);
}

export function getHold(sessionId: string): HeldRecord | undefined {
  const row = initDb().prepare("SELECT * FROM held_sessions WHERE session_id = ?").get(sessionId) as HeldRow | undefined;
  return row ? toRecord(row) : undefined;
}

export function isHeldSession(sessionId: string): boolean {
  return initDb().prepare("SELECT 1 FROM held_sessions WHERE session_id = ?").get(sessionId) !== undefined;
}

/** Closes the chat for good. Returns false when it was not held, or was closed already. */
export function closeHold(sessionId: string, reason: string, now: string = new Date().toISOString()): boolean {
  return initDb().prepare("UPDATE held_sessions SET closed_at = ?, closed_reason = ? WHERE session_id = ? AND closed_at IS NULL")
    .run(now, reason, sessionId).changes > 0;
}

/**
 * Closes the holds of sessions that are being deleted, in the deletion's own write. The row stays: a session that is gone
 * is still held, so no turn waiting for it (a usage limit to lift, a second try) can run as an ordinary session would.
 */
export function closeHoldsOf(db: DatabaseType, sessionIds: string[], reason: string, now: string = new Date().toISOString()): void {
  const close = db.prepare("UPDATE held_sessions SET closed_at = ?, closed_reason = ? WHERE session_id = ? AND closed_at IS NULL");
  for (const id of sessionIds) close.run(now, reason, id);
}
