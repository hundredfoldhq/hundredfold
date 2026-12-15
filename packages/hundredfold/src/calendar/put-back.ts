import type { Database as DatabaseType } from "better-sqlite3";
import { isPlaced } from "./apply.js";
import type { CalendarChange, ChangeSet } from "./changes.js";
import { deleteBlock, listBlocks, type WorkBlock } from "./placement-store.js";
import { buildCalendar } from "./placer/free.js";
import { overlapsCommitment } from "./placer/pass.js";
import { place } from "./placer/place.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { toMin } from "./time.js";

/**
 * Putting a block back where it was (plan call C47). By then the calendar has usually placed its work again, and repair
 * would keep the earlier of the two. So what was placed in its stead goes, and whatever may move makes room; then the
 * placer is asked whether it would leave the block there. Where it would not, the block does not go back at all.
 */

export interface Placing { config: CalendarConfigSource; now: number }

type Span = Pick<WorkBlock, "start" | "end">;

const MEETING = "A meeting or busy time is there now";
export const TAKEN = "Another block that can't move is there now";
export const PASSED = "Its time has passed";

/** What the placer says when it would not leave a block where it is, as its owner is told it. */
const WHY: ReadonlyArray<readonly [string, string]> = [
  ["Overlapped a meeting", MEETING],
  ["Overlapped time off", "That time is taken off now"],
  ["Overlapped another block", TAKEN],
  ["Was before the start date", "It is before the Todo's start date now"],
  ["Was outside its schedule", "It is outside the hours the Todo is planned in now"],
  ["Was in a meeting's buffer", "It is too close to a meeting now"],
  ["Was over the daily cap", "The Todo has all the time it may take that day"],
  ["Covered by its fixed time", "The Todo has a fixed time now"],
  ["Nothing left to schedule", "The work it was for is already planned or done"],
  ["Shortened", "Part of the work it was for is already planned or done"],
];

const plain = (reason: string): string => WHY.find(([start]) => reason.startsWith(start))?.[1] ?? "The rest of the Todo's work is planned in a way it no longer fits";

/** A block the placer may move again: repair put it there, or a run did, and it has not started. */
export const movable = (block: WorkBlock, now: number): boolean =>
  !block.pinned && block.doneMin === 0 && (block.source === "placer" || block.source === "run") && Date.parse(block.start) >= now;

const overlaps = (one: Span, other: Span): boolean => one.start < other.end && one.end > other.start;
const minutes = ({ start, end }: Span): number => toMin(end) - toMin(start);

/** Make room at `span`: what may move is let go, for repair to place again. False if something may not. */
export function clearSpan(db: DatabaseType, set: ChangeSet, span: Span, { now, keep, why }: { now: number; keep?: ReadonlySet<string>; why?: string }): boolean {
  const over = listBlocks(db, set.owner).filter((block) => !keep?.has(block.id) && overlaps(block, span));
  if (!over.every((block) => movable(block, now))) return false;
  for (const block of over) deleteBlock(db, set, block, why);
  return true;
}

const ADDED_SINCE_SQL = `
  SELECT entity_id FROM calendar_changes WHERE owner = ? AND entity = 'block' AND before IS NULL
    AND rowid > (SELECT rowid FROM calendar_changes WHERE id = ?)`;

/**
 * Take away what was placed for the same Todo since `removal`, up to the minutes the block held: those in its place
 * first, then the latest. A longer one goes whole, and repair places what is left of it.
 */
export function clearStandIns(db: DatabaseType, set: ChangeSet, removal: CalendarChange, block: Span & Pick<WorkBlock, "todoId" | "doneMin">, now: number): void {
  const added = new Set(db.prepare(ADDED_SINCE_SQL).pluck().all(removal.owner, removal.id) as string[]);
  const standIns = listBlocks(db, set.owner)
    .filter((other) => other.todoId === block.todoId && added.has(other.id) && movable(other, now))
    .sort((a, b) => Number(overlaps(b, block)) - Number(overlaps(a, block)) || b.start.localeCompare(a.start));
  let left = minutes(block) - block.doneMin;
  for (const other of standIns) {
    if (left <= 0) return;
    deleteBlock(db, set, other);
    left -= minutes(other);
  }
}

/** Why each of these blocks, now on the calendar, would not be left where it is; empty when all would. */
export function unsettled(db: DatabaseType, owner: string, blocks: readonly WorkBlock[], { config, now }: Placing): Map<string, string> {
  if (blocks.length === 0 || !isPlaced(db, owner, config)) return new Map();
  const { snapshot } = buildSnapshot(db, owner, config);
  const { moves, removes } = place(snapshot, new Date(now).toISOString(), "repair");
  const lost = new Map([...moves, ...removes].map((change) => [change.blockId, plain(change.reason)]));
  const calendar = buildCalendar(snapshot, Math.ceil(now / 60_000));
  // The placer never moves one that is pinned or partly done, whatever it lies over.
  const over = (block: WorkBlock) => (overlapsCommitment(calendar, { start: toMin(block.start), end: toMin(block.end) }) ? MEETING : undefined);
  return new Map(blocks.flatMap((block) => {
    const why = lost.get(block.id) ?? (movable(block, now) ? undefined : over(block));
    return why ? [[block.id, why] as const] : [];
  }));
}
