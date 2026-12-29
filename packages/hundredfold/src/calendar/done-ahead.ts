import type { Database as DatabaseType } from "better-sqlite3";
import { listBlocks, type WorkBlock } from "./placement-store.js";

/**
 * The blocks of a Todo that was done before they began. Each stays where it was, as the record of what was planned and is
 * finished, and holds no time: the placer is not told of it, so work goes there as if it were gone. One that had begun is
 * when the Todo was worked on, and the placer ends it itself (placer/pass.ts). A cancelled Todo's go.
 */
const DONE_AHEAD_SQL = `SELECT b.id FROM calendar_work_blocks b JOIN work_items w ON w.id = b.todo_id
   WHERE b.owner = ? AND w.status = 'done' AND (w.closed_at IS NULL OR b."start" >= w.closed_at)`;

const doneAheadIds = (db: DatabaseType, owner: string): ReadonlySet<string> =>
  new Set(db.prepare(DONE_AHEAD_SQL).pluck().all(owner) as string[]);

export function doneAhead(db: DatabaseType, owner: string): WorkBlock[] {
  const ids = doneAheadIds(db, owner);
  return ids.size === 0 ? [] : listBlocks(db, owner).filter((block) => ids.has(block.id));
}

/** The blocks that hold their time: every one on the calendar but those. */
export function holdingBlocks(db: DatabaseType, owner: string): WorkBlock[] {
  const ids = doneAheadIds(db, owner);
  return listBlocks(db, owner).filter((block) => !ids.has(block.id));
}
