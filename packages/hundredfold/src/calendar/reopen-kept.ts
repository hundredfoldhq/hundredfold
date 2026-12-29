import type { Database as DatabaseType } from "better-sqlite3";
import { PLACER } from "./apply.js";
import { arrivedSince, type Since } from "./arrived.js";
import { commitChangeSet, type ChangeSet } from "./changes.js";
import { markedAhead } from "./done-ahead.js";
import { deleteBlock, listBlocks, type WorkBlock } from "./placement-store.js";
import { endOfLogAt, type Step } from "./plan-back.js";
import { makeRoom, TAKEN_SINCE, timeTaken, type Placing } from "./put-back.js";

/**
 * A block that was done before it began (done-ahead.ts) holds its time once more when its Todo is opened again, or its mark is taken
 * back. One whose time something else has taken since goes, and an auto-scheduled Todo's work is planned afresh.
 */

const KEPT_ON_SQL = `SELECT DISTINCT owner FROM calendar_work_blocks WHERE todo_id = ? AND "start" >= ?`;

export interface Reopened {
  todoId: string;
  closedAt: string;
  /** The close was taken back, rather than the Todo opened again: work the calendar has put in the time since makes way. */
  undone: boolean;
}

/** What has come to lie over the block since. What it already lay over then has taken nothing from it. */
function takenBy(db: DatabaseType, block: WorkBlock, since: Since, placing: Placing): { time: boolean; keep: Set<string>; blocksOnly: boolean } {
  const { owner } = block;
  const arrived = arrivedSince(db, owner, since);
  const all = listBlocks(db, owner);
  const keep = new Set([block.id, ...all.filter((other) => !arrived.block(other)).map(({ id }) => id)]);
  const taken = (besides: ReadonlySet<string>) => timeTaken(db, owner, [block], { arrived, besides }, placing);
  return { time: taken(keep), keep, blocksOnly: !taken(new Set(all.map(({ id }) => id))) };
}

/** Takes the block off where its time was taken since. Work the calendar put there makes way for it if `makesWay`. */
export function holdAgain(db: DatabaseType, set: ChangeSet, block: WorkBlock, since: Since, how: Placing & { makesWay: boolean }): void {
  const { time, keep, blocksOnly } = takenBy(db, block, since, how);
  if (!time) return;
  const full = how.makesWay && blocksOnly ? makeRoom(db, set, block, undefined, { config: how.config, now: how.now, keep }) : TAKEN_SINCE;
  if (full) deleteBlock(db, set, block, TAKEN_SINCE);
}

/** The Todo's blocks that hold their time again now that it is open. One still marked done ahead of its time does not. */
const heldAgain = (db: DatabaseType, owner: string, { todoId, closedAt }: Omit<Reopened, "undone">, now: number): WorkBlock[] =>
  listBlocks(db, owner).filter((block) => block.todoId === todoId && block.start >= closedAt && Date.parse(block.end) > now && !markedAhead(block, now));

/**
 * Answers the calendars that hold any of the Todo's time from before it was closed. A fixed time is left as it is: taken off, it
 * would only be placed there again, without what was marked done on it.
 */
export function settleKept(db: DatabaseType, reopened: Reopened, placing: Placing): string[] {
  const { todoId, closedAt, undone } = reopened;
  const owners = db.prepare(KEPT_ON_SQL).pluck().all(todoId, closedAt) as string[];
  for (const owner of owners) {
    const since = endOfLogAt(db, owner, closedAt);
    for (const block of heldAgain(db, owner, reopened, placing.now)) {
      if (block.source === "fixed" || !takenBy(db, block, since, placing).time) continue;
      commitChangeSet(db, owner, PLACER, (set) => holdAgain(db, set, block, since, { ...placing, makesWay: undone }));
    }
  }
  return owners;
}

type Span = { start: string; end: string };
const overlaps = (one: Span, other: Span): boolean => one.start < other.end && one.end > other.start;

const movedInto = (steps: readonly Step[], blocks: readonly WorkBlock[]): boolean =>
  steps.some(({ before, after }) => after !== null && blocks.some((block) => overlaps(after, block) && !(before && overlaps(before, block))));

/**
 * Whether a repair answered this Todo's close. A close that takes nothing off leaves no row of its own, so the repair is known by
 * what it moved into the time the Todo gave up. It goes back whole, with what it moved into the time of another Todo closed about
 * then: the Todo opened again has its own time, and the repair that follows fills what is free.
 */
export function answeredClose(db: DatabaseType, owner: string, reopened: Omit<Reopened, "undone">, now: number): (steps: readonly Step[]) => boolean {
  const own = heldAgain(db, owner, reopened, now);
  return (steps) => steps.some(({ before }) => before?.todoId === reopened.todoId) || movedInto(steps, own);
}
