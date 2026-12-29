import type { Database as DatabaseType } from "better-sqlite3";
import { listBlocks, type WorkBlock } from "./placement-store.js";
import { CALENDAR_OF_TODO_SQL } from "./todo-schedule.js";

/**
 * The blocks of a Todo that was done before they began. Each stays where it was, as the record of what was planned and is
 * finished, and holds no time: the placer is not told of it, so work goes there as if it were gone. One that had begun is
 * when the Todo was worked on, and the placer ends it itself (placer/pass.ts). A cancelled Todo's go, and so do those the
 * calendar placed for a Todo that is on another calendar now: only what a person placed stays behind there.
 */
const DONE_AHEAD_SQL = `
  SELECT b.id FROM calendar_work_blocks b JOIN work_items ON work_items.id = b.todo_id LEFT JOIN todo_schedule ts ON ts.todo_id = b.todo_id
   WHERE b.owner = ? AND work_items.status = 'done' AND (work_items.closed_at IS NULL OR b."start" >= work_items.closed_at)
     AND (b.source = 'person' OR (b.pinned = 1 AND b.source <> 'fixed') OR ${CALENDAR_OF_TODO_SQL} = b.owner)`;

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
