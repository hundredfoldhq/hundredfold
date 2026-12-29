/**
 * The Todo a session's memory follows (plan M4, §3.1), and setting it as a turn starts. The turn runner loads this, so
 * it needs only the database.
 */
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";

/** The Todo a session was dispatched or delegated to execute, by a link made before `@before`. */
const STARTED_ON_SQL = `SELECT work_item_id FROM work_item_events
 WHERE kind = 'session_linked' AND json_extract(detail, '$.sessionId') = @sessionId
   AND json_extract(detail, '$.role') = 'execute' AND json_extract(detail, '$.via') IN ('dispatch', 'delegation')
   AND (@before IS NULL OR created_at < @before)
 ORDER BY created_at, rowid LIMIT 1`;

/** When the session first answered, or null while it has had no turn that did. */
function firstReplyAt(db: Database, sessionId: string): string | null {
  const at = db.prepare("SELECT MIN(timestamp) FROM messages WHERE session_id = ? AND role = 'assistant'").pluck().get(sessionId) as number | null;
  return at === null ? null : new Date(at).toISOString();
}

/**
 * The Todo the session started on, or null. It is set the first time it is asked, which the turn runner does as the
 * first turn starts, and never changes (plan M4): a later link cannot move a session's memory. A session from before
 * this is judged by the links it had when it first answered.
 */
export function pinnedTodo(db: Database, sessionId: string, now: Date = new Date()): string | null {
  const pinned = db.prepare("SELECT todo_id AS todoId FROM session_memory_scope WHERE session_id = ?").get(sessionId) as
    { todoId: string | null } | undefined;
  if (pinned) return pinned.todoId;
  const todoId = (db.prepare(STARTED_ON_SQL).pluck().get({ sessionId, before: firstReplyAt(db, sessionId) }) as string | undefined) ?? null;
  db.prepare("INSERT OR IGNORE INTO session_memory_scope (session_id, todo_id, pinned_at) VALUES (?, ?, ?)")
    .run(sessionId, todoId, now.toISOString());
  return todoId;
}

/** While memory is on. It never fails the turn: a session not pinned here is pinned when memory is next asked about it. */
export function pinMemoryTodo(config: HundredfoldConfig, sessionId: string): void {
  if (!memoryOn(config)) return;
  try {
    pinnedTodo(initDb(), sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not set the Todo its memory follows: ${error instanceof Error ? error.message : error}`);
  }
}
