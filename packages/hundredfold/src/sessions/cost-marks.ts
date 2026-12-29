import type Database from 'better-sqlite3';
import type { CostMark, CostMarkUpdate, StoredCostMark } from '../shared/cost-mark.js';

/**
 * How far into each of its conversations a session's cost reaches (shared/cost-mark.ts).
 *
 * Kept beside `sessions` because it is read once per turn, never when sessions are listed. `total_turns` is the
 * session's own at that moment: a gateway version that does not know this table adds turns without moving the marks,
 * and one it left behind would have them all counted a second time. A mark that no longer matches is not used.
 */
export const CREATE_SESSION_COST_MARKS_TABLE = `
CREATE TABLE IF NOT EXISTS session_cost_marks (
  session_id TEXT NOT NULL,
  conversation TEXT NOT NULL,
  mark TEXT NOT NULL,
  revision INTEGER NOT NULL,
  total_turns INTEGER NOT NULL,
  PRIMARY KEY (session_id, conversation)
)
`;

export function readCostMark(database: Database.Database, sessionId: string, conversation: string): StoredCostMark | undefined {
  const row = database.prepare(
    `SELECT m.mark, m.revision FROM session_cost_marks m JOIN sessions s ON s.id = m.session_id AND s.total_turns = m.total_turns
     WHERE m.session_id = ? AND m.conversation = ?`,
  ).get(sessionId, conversation) as { mark: string; revision: number } | undefined;
  return row ? { mark: JSON.parse(row.mark) as CostMark, revision: row.revision } : undefined;
}

/** Whether the mark a cost was counted from is still the one kept. */
export function isCurrentCostMark(database: Database.Database, sessionId: string, update: CostMarkUpdate): boolean {
  return (readCostMark(database, sessionId, update.conversation)?.revision ?? 0) === update.after;
}

/** Keep the marks in step with a cost just added. Called inside the transaction that adds it: a cost without its mark
 *  is counted again, and a mark without its cost is never counted. `turns` is what the cost added to `total_turns`. */
export function recordCostMark(database: Database.Database, sessionId: string, update: CostMarkUpdate | undefined, turns: number): void {
  database.prepare('UPDATE session_cost_marks SET total_turns = total_turns + ? WHERE session_id = ?').run(turns, sessionId);
  if (!update) return;
  database.prepare(
    `INSERT INTO session_cost_marks (session_id, conversation, mark, revision, total_turns) SELECT id, ?, ?, 1, total_turns FROM sessions WHERE id = ?
     ON CONFLICT (session_id, conversation) DO UPDATE SET mark = excluded.mark, revision = revision + 1, total_turns = excluded.total_turns`,
  ).run(update.conversation, JSON.stringify(update.mark), sessionId);
}
