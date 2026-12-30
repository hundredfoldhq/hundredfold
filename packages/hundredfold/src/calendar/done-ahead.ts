import type { Database as DatabaseType } from "better-sqlite3";
import { ceilGrid } from "./placer/free.js";
import { listBlocks, type WorkBlock } from "./placement-store.js";
import { DAY_MS, LOOK_BACK_MS, toMin } from "./time.js";
import { CALENDAR_OF_TODO_SQL } from "./todo-schedule.js";

/**
 * Blocks that were done before they began. Each stays where it was, as the record of what was planned and is finished, and holds
 * no time: the placer is not told of it, so work goes there as if it were gone. Either its Todo was done before then, or all of it
 * was marked done while the Todo stays open, as when it can't be closed. One that had begun is when the work was done, and is ended
 * then (placer/pass.ts, block-routes.ts). A cancelled Todo's go, and so do those the calendar placed for a Todo that is on another
 * calendar now: only what a person placed stays behind there.
 */
const ON_ITS_CALENDAR_SQL = `
  SELECT b.id AS id, work_items.status = 'done' AND (work_items.closed_at IS NULL OR b."start" >= work_items.closed_at) AS doneFirst
    FROM calendar_work_blocks b JOIN work_items ON work_items.id = b.todo_id LEFT JOIN todo_schedule ts ON ts.todo_id = b.todo_id
   WHERE b.owner = ? AND work_items.status <> 'cancelled'
     AND (b.source = 'person' OR (b.pinned = 1 AND b.source <> 'fixed') OR ${CALENDAR_OF_TODO_SQL} = b.owner)`;

/**
 * Whether all of a block still ahead is marked done. One under way when it was marked was cut to the next five minutes, so it is not
 * ahead of them. A fixed time is its Todo's, which would only be given another block for it.
 */
export const markedAhead = (block: WorkBlock, now: number): boolean =>
  block.source !== "fixed" && block.doneMin >= toMin(block.end) - toMin(block.start) && toMin(block.end) > ceilGrid(Math.ceil(now / 60_000));

const MARKED_AT_SQL = `SELECT at FROM calendar_changes WHERE entity = 'block' AND entity_id = ?
  AND json_extract(after, '$.doneMin') > COALESCE(json_extract(before, '$.doneMin'), 0) ORDER BY rowid DESC LIMIT 1`;

/** A day more than Google's calendar is written for, so none that is still written there is taken for one that held its time. */
const TOLD_APART_MS = LOOK_BACK_MS + DAY_MS;

/**
 * Whether all of it was marked done before it began, as the record has it: still so once its time has come and gone. One long over
 * is history like any other and is not looked up, or every reading of a calendar would cost more the longer it has been kept.
 */
function markedBefore(db: DatabaseType, block: WorkBlock, now: number): boolean {
  if (Date.parse(block.end) < now - TOLD_APART_MS) return false;
  if (block.source === "fixed" || block.doneMin < toMin(block.end) - toMin(block.start)) return false;
  const at = db.prepare(MARKED_AT_SQL).pluck().get(block.id) as string | undefined;
  return at !== undefined && Date.parse(at) <= Date.parse(block.start);
}

function split(db: DatabaseType, owner: string, now: number): { ahead: WorkBlock[]; holding: WorkBlock[] } {
  const doneFirst = new Map((db.prepare(ON_ITS_CALENDAR_SQL).all(owner) as Array<{ id: string; doneFirst: number }>).map((row) => [row.id, row.doneFirst === 1]));
  const isAhead = (block: WorkBlock) => doneFirst.has(block.id) && (doneFirst.get(block.id)! || markedAhead(block, now) || markedBefore(db, block, now));
  const ahead: WorkBlock[] = [];
  const holding: WorkBlock[] = [];
  for (const block of listBlocks(db, owner)) (isAhead(block) ? ahead : holding).push(block);
  return { ahead, holding };
}

export const doneAhead = (db: DatabaseType, owner: string, now: number): WorkBlock[] => split(db, owner, now).ahead;

/** The blocks that hold their time: every one on the calendar but those. */
export const holdingBlocks = (db: DatabaseType, owner: string, now: number): WorkBlock[] => split(db, owner, now).holding;
