import type Database from 'better-sqlite3';
import type { CostMark } from '../shared/cost-mark.js';

/**
 * How far into its conversation each session's cost reaches (shared/cost-mark.ts).
 *
 * Kept beside `sessions` because it is read once per turn, never when sessions are listed. `total_turns` is the
 * session's own at that moment: a gateway version that does not know this table adds turns without moving the mark,
 * and a mark it left behind would have them all counted a second time. One that no longer matches is not used.
 */
export const CREATE_SESSION_COST_MARKS_TABLE = `
CREATE TABLE IF NOT EXISTS session_cost_marks (
  session_id TEXT PRIMARY KEY,
  mark TEXT NOT NULL,
  total_turns INTEGER NOT NULL
)
`;

export function readCostMark(database: Database.Database, sessionId: string): CostMark | undefined {
  const row = database.prepare(
    `SELECT m.mark FROM session_cost_marks m JOIN sessions s ON s.id = m.session_id AND s.total_turns = m.total_turns
     WHERE m.session_id = ?`,
  ).get(sessionId) as { mark: string } | undefined;
  return row ? JSON.parse(row.mark) as CostMark : undefined;
}

/** Keep the mark in step with a cost just added. Called inside the transaction that adds it: a cost without its mark
 *  is counted again, and a mark without its cost is never counted. `turns` is what the cost added to `total_turns`. */
export function recordCostMark(database: Database.Database, sessionId: string, mark: CostMark | undefined, turns: number): void {
  if (!mark) {
    database.prepare('UPDATE session_cost_marks SET total_turns = total_turns + ? WHERE session_id = ?').run(turns, sessionId);
    return;
  }
  database.prepare(
    `INSERT INTO session_cost_marks (session_id, mark, total_turns) SELECT id, ?, total_turns FROM sessions WHERE id = ?
     ON CONFLICT (session_id) DO UPDATE SET mark = excluded.mark, total_turns = excluded.total_turns`,
  ).run(JSON.stringify(mark), sessionId);
}
