/**
 * The Todo a session's memory follows and the board it was on (plan M4, §3.1), and setting them as a turn
 * starts. The turn runner loads this, so it needs only the database.
 */
import type { Database } from "better-sqlite3";
import { ENGINE_REACH_META_KEY } from "../sessions/engine-reach.js";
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
  /** The Todo the session started on, or null. */
  todoId: string | null;
  /** The department of the board that Todo was on as the session was pinned; null for the company's, or with no Todo. */
  board: string | null;
  /** Whether rule 3 takes that board's store: only for a session pinned as its first turn started. */
  counts: boolean;
}

/** A Todo's board is its root's department. No row for a Todo that is gone. */
const BOARD_SQL = `SELECT root.department AS board FROM work_items item
  LEFT JOIN work_items root ON root.id = item.root_id WHERE item.id = ?`;

function readPin(db: Database, sessionId: string): Pinned | undefined {
  const row = db.prepare("SELECT todo_id AS todoId, todo_board AS board, todo_counts AS counts FROM session_memory_scope WHERE session_id = ?")
    .get(sessionId) as { todoId: string | null; board: string | null; counts: number } | undefined;
  return row && { todoId: row.todoId, board: row.board, counts: row.counts === 1 };
}

function writePin(db: Database, sessionId: string, { todoId, board, counts }: Pinned, now: Date): void {
  db.prepare("INSERT OR IGNORE INTO session_memory_scope (session_id, todo_id, todo_board, todo_counts, pinned_at) VALUES (?, ?, ?, ?, ?)")
    .run(sessionId, todoId, board, counts ? 1 : 0, now.toISOString());
}

/** The Todo the session started on and the board that is on now, giving no store. */
function startedOn(db: Database, sessionId: string, answeredAt: string | null): Pinned {
  const todoId = db.prepare(STARTED_ON_SQL).pluck().get({ sessionId, before: answeredAt }) as string | undefined;
  const todo = todoId === undefined ? undefined : db.prepare(BOARD_SQL).get(todoId) as { board: string | null } | undefined;
  return todo ? { todoId: todoId!, board: todo.board, counts: false } : { todoId: null, board: null, counts: false };
}

/**
 * Whether an earlier turn got as far as its engine, which the turn starting now has not yet. A recorded turn says so too,
 * should the mark have been lost (`sessions/engine-reach.ts`).
 */
function hasRun(db: Database, sessionId: string): boolean {
  return db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND (total_turns > 0 OR json_extract(transport_meta, '$.${ENGINE_REACH_META_KEY}') = 'reached')`)
    .get(sessionId) !== undefined;
}

/**
 * What the session's memory follows. It is set the first time it is asked, and never changes (plan M4): neither a later
 * link nor a later move of the Todo moves a session's memory, which a session could otherwise do for itself by
 * reassigning its Todo.
 *
 * Rule 3 takes the Todo's board only when the turn runner asks as the first turn starts (`turnStarting`), before the
 * session can have moved anything. Pinned any later, or from anywhere else, the board it is on now may be one the
 * session chose, so the Todo gives no store. It is still recorded, for what a private board must hide. A session from
 * before this is judged by the links it had when it first answered.
 */
export function pinnedTodo(db: Database, sessionId: string, { turnStarting = false, now = new Date() } = {}): Pinned {
  const pinned = readPin(db, sessionId);
  if (pinned) return pinned;
  const answeredAt = firstReplyAt(db, sessionId);
  const made = startedOn(db, sessionId, answeredAt);
  if (made.todoId !== null) made.counts = turnStarting && answeredAt === null && !hasRun(db, sessionId);
  writePin(db, sessionId, made, now);
  return made;
}

/**
 * A copy of a session holds what the session does, so its memory follows the same Todo: a copy has no link of its own to
 * tell it by. Written with memory off too, since nothing could tell it later. What the session was told is not copied:
 * the copy is a conversation of its own.
 */
export function copyPinnedTodo(db: Database, from: string, to: string, now: Date = new Date()): void {
  const pinned = readPin(db, from) ?? startedOn(db, from, firstReplyAt(db, from));
  if (pinned.todoId !== null) writePin(db, to, pinned, now);
}

/**
 * As a turn starts, which only the turn runner says. While memory is on, the session is pinned. While it is off, what its
 * conversations were told of memory is forgotten, so that turning it on again tells them afresh. It never fails the turn:
 * a session not pinned here is pinned when memory is next asked about it, and its Todo gives it no store.
 */
export function pinMemoryTodo(config: HundredfoldConfig, sessionId: string): void {
  try {
    if (memoryOn(config)) pinnedTodo(initDb(), sessionId, { turnStarting: true });
    else initDb().prepare("UPDATE session_memory_scope SET told = NULL WHERE session_id = ? AND told IS NOT NULL").run(sessionId);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not set what its memory follows: ${error instanceof Error ? error.message : error}`);
  }
}
