import type { Database as DatabaseType } from "better-sqlite3";
import { PLACER } from "./apply.js";
import { arrivedSince } from "./arrived.js";
import { commitChangeSet } from "./changes.js";
import { deleteBlock, listBlocks, type WorkBlock } from "./placement-store.js";
import { endOfLogAt } from "./plan-back.js";
import { makeRoom, TAKEN_SINCE, timeTaken, type Placing } from "./put-back.js";
import { CalendarError } from "./request.js";

/**
 * A done Todo opened again: the blocks it kept from before they began (done-ahead.ts) hold their time once more. One whose time
 * something else has taken since gives way to it, and its work is planned afresh. One with work marked done stays, as it does in
 * any plan (placer/pass.ts): taking that mark back is what then says where it goes.
 */

const KEPT_ON_SQL = `SELECT DISTINCT owner FROM calendar_work_blocks WHERE todo_id = ? AND "start" >= ?`;

export interface Reopened {
  todoId: string;
  closedAt: string;
  /** The close was taken back, rather than the Todo opened again: work the calendar has put in the time since makes way. */
  undone: boolean;
}

function giveWay(db: DatabaseType, block: WorkBlock, { closedAt, undone }: Reopened, placing: Placing): void {
  const { owner } = block;
  const arrived = arrivedSince(db, owner, endOfLogAt(db, owner, closedAt));
  // What it already lay over when its Todo was closed has taken nothing from it since.
  const keep = new Set([block.id, ...listBlocks(db, owner).filter((other) => !arrived.block(other)).map(({ id }) => id)]);
  const taken = () => timeTaken(db, owner, [block], { arrived, besides: keep }, placing);
  if (!taken()) return;
  try {
    if (undone) {
      return commitChangeSet(db, owner, { ...PLACER, reason: "Todo's close undone" }, (set) => {
        const full = makeRoom(db, set, block, undefined, { ...placing, keep });
        if (full || taken()) throw new CalendarError(409, "calendar_block_no_room", full ?? TAKEN_SINCE);
      });
    }
  } catch (error) {
    if (!(error instanceof CalendarError)) throw error;
  }
  commitChangeSet(db, owner, PLACER, (set) => deleteBlock(db, set, block, TAKEN_SINCE));
}

/** Answers the calendars that hold any of the Todo's time from before it was closed. */
export function settleKept(db: DatabaseType, reopened: Reopened, placing: Placing): string[] {
  const { todoId, closedAt } = reopened;
  const owners = db.prepare(KEPT_ON_SQL).pluck().all(todoId, closedAt) as string[];
  for (const owner of owners) {
    listBlocks(db, owner)
      .filter((block) => block.todoId === todoId && block.doneMin === 0 && block.start >= closedAt && Date.parse(block.end) > placing.now)
      .forEach((block) => giveWay(db, block, reopened, placing));
  }
  return owners;
}
