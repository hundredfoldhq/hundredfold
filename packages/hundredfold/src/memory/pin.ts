/**
 * The Todo a session's memory follows and the board it was on (plan M4, §3.1), and setting them as a turn starts. The turn runner loads this, so
 * it needs only the database.
 */
import type { Database } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";

/**
 * The Todo a session was dispatched or delegated to execute when that was the first link it was ever given, made before
 * `@before`. A dispatch or delegation that starts a session is its first link. A delegation that lands in a running
 * session finds it already on the Todo, so is not (plan §3.1), however early in its first turn it arrives.
 * The filter and the session expression are those of `idx_wi_events_session`, word for word, or it goes unused.
 */
export const STARTED_ON_SQL = `SELECT work_item_id FROM (
   SELECT work_item_id, kind, detail, created_at FROM work_item_events
    WHERE kind IN ('session_linked', 'delegation_landed')
      AND (CASE WHEN json_valid(detail) THEN json_extract(detail, '$.sessionId') END) = @sessionId
    ORDER BY created_at, rowid LIMIT 1)
 WHERE kind = 'session_linked' AND json_extract(detail, '$.role') = 'execute'
   AND json_extract(detail, '$.via') IN ('dispatch', 'delegation')
   AND (@before IS NULL OR created_at < @before)`;

/** When the session first answered, or null while it has had no turn that did. */
function firstReplyAt(db: Database, sessionId: string): string | null {
  const at = db.prepare("SELECT MIN(timestamp) FROM messages WHERE session_id = ? AND role = 'assistant'").pluck().get(sessionId) as number | null;
  return at === null ? null : new Date(at).toISOString();
}

export interface Pinned {
  todoId: string | null;
  /** The department of the board that Todo was on as the session was pinned; null for the company's, or with no Todo. */
  board: string | null;
}

/** A Todo's board is its root's department. No row for a Todo that is gone. */
const BOARD_SQL = `SELECT root.department AS board FROM work_items item
  LEFT JOIN work_items root ON root.id = item.root_id WHERE item.id = ?`;

/**
 * The Todo the session started on and that Todo's board. Both are set the first time they are asked, which the turn
 * runner does as the first turn starts, and never change (plan M4): neither a later link nor a later move of the Todo
 * moves a session's memory, which a session could otherwise do for itself by reassigning its Todo. A session from before
 * this is judged by the links it had when it first answered.
 */
export function pinnedTodo(db: Database, sessionId: string, now: Date = new Date()): Pinned {
  const read = db.prepare("SELECT todo_id AS todoId, todo_board AS board FROM session_memory_scope WHERE session_id = ?");
  const pinned = read.get(sessionId) as Pinned | undefined;
  if (pinned) return pinned;
  const startedOn = db.prepare(STARTED_ON_SQL).pluck().get({ sessionId, before: firstReplyAt(db, sessionId) }) as string | undefined;
  const todo = startedOn === undefined ? undefined : db.prepare(BOARD_SQL).get(startedOn) as { board: string | null } | undefined;
  const made: Pinned = todo ? { todoId: startedOn!, board: todo.board } : { todoId: null, board: null };
  db.prepare("INSERT OR IGNORE INTO session_memory_scope (session_id, todo_id, todo_board, pinned_at) VALUES (?, ?, ?, ?)")
    .run(sessionId, made.todoId, made.board, now.toISOString());
  return made;
}

/**
 * As a turn starts. While memory is on, the session is pinned. While it is off, what its conversations were told of
 * memory is forgotten, so that turning it on again tells them afresh. It never fails the turn: a session not pinned here
 * is pinned when memory is next asked about it.
 */
export function pinMemoryTodo(config: HundredfoldConfig, sessionId: string): void {
  try {
    if (memoryOn(config)) pinnedTodo(initDb(), sessionId);
    else initDb().prepare("UPDATE session_memory_scope SET told = NULL WHERE session_id = ? AND told IS NOT NULL").run(sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not set what its memory follows: ${error instanceof Error ? error.message : error}`);
  }
}
