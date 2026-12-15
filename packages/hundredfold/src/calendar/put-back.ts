import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../work-items/store.js";
import { isPlaced } from "./apply.js";
import type { ChangeSet } from "./changes.js";
import { deleteBlock, listBlocks, readBlock, type WorkBlock } from "./placement-store.js";
import { buildCalendar, ceilGrid } from "./placer/free.js";
import { overlapsCommitment } from "./placer/pass.js";
import { place } from "./placer/place.js";
import { ownerSettings } from "./runs/config.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { toMin } from "./time.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/**
 * Putting a block back where it was (plan call C50). By then the calendar has usually placed its work again, and repair
 * would keep the earlier of the two. So what was placed in its stead goes, and whatever may move makes room; then the
 * placer is asked whether it would leave the block there, and any other put back before it. Where it would not, the
 * block does not go back at all.
 */

export interface Placing { config: CalendarConfigSource; now: number }

type Span = Pick<WorkBlock, "start" | "end">;

const MEETING = "A meeting or busy time is there now";
const TAKEN = "Another block is there now, and can't make way";
const PLANNED = "The work it was for is already planned or done";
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
  ["Nothing left to schedule", PLANNED],
  ["Was shorter than the minimum chunk", "It is shorter than the Todo's smallest block, and more of the Todo's work is still to be placed"],
  ["Shortened", "Part of the work it was for is already planned or done"],
];

const plain = (reason: string): string => WHY.find(([start]) => reason.startsWith(start))?.[1] ?? "The rest of the Todo's work is planned in a way it no longer fits";

/** A block the placer may move again: repair put it there, or a run did, and it has not started. */
const movable = (block: WorkBlock, now: number): boolean =>
  !block.pinned && block.doneMin === 0 && (block.source === "placer" || block.source === "run") && Date.parse(block.start) >= now;

/** A change that says when a block is: it was added, or its start or end changed. */
const SETS_TIME = `after IS NOT NULL AND (before IS NULL OR json_extract(before, '$.start') <> json_extract(after, '$.start')
  OR json_extract(before, '$.end') <> json_extract(after, '$.end'))`;

const TIMED_BY_SQL = `SELECT source FROM calendar_changes WHERE entity = 'block' AND entity_id = ? AND ${SETS_TIME} ORDER BY rowid DESC LIMIT 1`;

const CALENDARS_OWN: ReadonlySet<unknown> = new Set(["placer", "run", undefined]);

/** Whether a person or an employee last said when a block is, as whoever undoes a change does of the one put back. */
const setByHand = (db: DatabaseType, { id }: WorkBlock): boolean => !CALENDARS_OWN.has(db.prepare(TIMED_BY_SQL).pluck().get(id));

/** Whether the placer plans a Todo's work again once its block is gone, or takes the block away by itself. */
function plansAgain(db: DatabaseType, owner: string, todoId: string): boolean {
  const item = getWorkItem(todoId);
  if (!item) return false;
  const fields = readScheduleFields(db, todoId);
  const closed = item.status === "done" || item.status === "cancelled" || scheduleOwnerOf(fields, item) !== owner;
  return closed || fields.autoSchedule || fields.fixedStart !== null;
}

/** A block an undo may take away: the calendar chose its time, and plans its work again. */
export const mayGo = (db: DatabaseType, block: WorkBlock, now: number): boolean =>
  movable(block, now) && !setByHand(db, block) && plansAgain(db, block.owner, block.todoId);

const overlaps = (one: Span, other: Span): boolean => one.start < other.end && one.end > other.start;
const minutes = ({ start, end }: Span): number => toMin(end) - toMin(start);

type Returning = Span & Pick<WorkBlock, "todoId" | "doneMin">;

/** How many more minutes the Todo would have planned than it has work, with `block` back. */
function excessWith(db: DatabaseType, owner: string, block: Returning, now: number): number {
  const planned = [...listBlocks(db, owner).filter((other) => other.todoId === block.todoId && Date.parse(other.end) > now), block]
    .reduce((sum, one) => sum + minutes(one) - one.doneMin, 0);
  const { estimateMin, progressMin } = readScheduleFields(db, block.todoId);
  return planned - ceilGrid(Math.max(0, (estimateMin ?? ownerSettings(owner).defaultEstimateMin) - progressMin));
}

/**
 * The blocks the calendar placed for a Todo, or moved, since one of its blocks was first taken away: it may stretch one
 * it has before it adds another. Those added since `since` come first, each in the order it was placed; an earlier one
 * stood in for another block, and may be left over from it.
 */
const PLACED_SINCE_SQL = `
  SELECT entity_id FROM calendar_changes
   WHERE owner = @owner AND entity = 'block' AND source IN ('placer', 'run') AND ${SETS_TIME} AND json_extract(after, '$.todoId') = @todoId
     AND rowid > (SELECT MIN(rowid) FROM calendar_changes WHERE owner = @owner AND entity = 'block' AND after IS NULL
       AND source <> 'placer' AND json_extract(before, '$.todoId') = @todoId)
   ORDER BY before IS NOT NULL, rowid < @since, rowid`;

/**
 * The blocks that stood in for `block` and go now that it is back, or undefined when the work is planned in a way that
 * can't be taken away. One in its place goes, then as many as the Todo has too much planned, up to the minutes of the
 * block. A longer one goes whole, for repair to place what is left of it: where nothing would, it can't go.
 */
function standIns(db: DatabaseType, owner: string, block: Returning, since: number, now: number): WorkBlock[] | undefined {
  const placed = db.prepare(PLACED_SINCE_SQL).pluck().all({ owner, todoId: block.todoId, since }) as string[];
  const candidates = [...new Set(placed)].flatMap((id) => readBlock(db, id) ?? [])
    .filter((other) => other.owner === owner && movable(other, now) && !setByHand(db, other))
    .sort((a, b) => Number(overlaps(b, block)) - Number(overlaps(a, block)));
  const again = plansAgain(db, owner, block.todoId);
  let left = minutes(block) - block.doneMin;
  let excess = excessWith(db, owner, block, now);
  const going: WorkBlock[] = [];
  for (const other of candidates) {
    if (!overlaps(other, block) && (left <= 0 || excess <= 0)) break;
    if (!again && minutes(other) > left) return undefined;
    going.push(other);
    left -= minutes(other);
    excess -= minutes(other);
  }
  return going;
}

export interface Room extends Placing {
  /** Blocks that are no obstacle, being put back with this one. */
  keep?: ReadonlySet<string>;
  why?: string;
}

/**
 * Make room for a block about to go back at its old time, or say why there is none, with nothing taken away. `since` is
 * the log row it was taken away by; a block that was only moved has nothing standing in for it.
 */
export function makeRoom(db: DatabaseType, set: ChangeSet, block: Returning, since: number | undefined, { config, now, keep, why }: Room): string | undefined {
  const going = since === undefined ? [] : standIns(db, set.owner, block, since, now);
  if (!going) return PLANNED;
  // On a calendar that is off, nothing would place again what made room.
  if (isPlaced(db, set.owner, config)) {
    const gone = new Set(going.map(({ id }) => id));
    const over = listBlocks(db, set.owner).filter((other) => !keep?.has(other.id) && !gone.has(other.id) && overlaps(other, block));
    if (!over.every((other) => mayGo(db, other, now))) return TAKEN;
    going.push(...over);
  }
  for (const other of going) deleteBlock(db, set, other, why);
  return undefined;
}

/** What repair would do now to the blocks it would not leave as they are, by block, as their owner is told it. */
function repairs(db: DatabaseType, owner: string, { config, now }: Placing) {
  const { snapshot } = buildSnapshot(db, owner, config);
  const { moves, removes } = place(snapshot, new Date(now).toISOString(), "repair");
  return { snapshot, lost: new Map([...moves, ...removes].map((change) => [change.blockId, plain(change.reason)])) };
}

/** These Todos' blocks whose time was set by hand, or by an undo, and which repair would leave there now. */
export function standing(db: DatabaseType, owner: string, todoIds: ReadonlySet<string>, placing: Placing): WorkBlock[] {
  if (!isPlaced(db, owner, placing.config)) return [];
  const held = listBlocks(db, owner).filter((block) => todoIds.has(block.todoId) && movable(block, placing.now) && setByHand(db, block));
  if (held.length === 0) return [];
  const { lost } = repairs(db, owner, placing);
  return held.filter((block) => !lost.has(block.id));
}

/** Why each of these blocks, now on the calendar, would not be left where it is; empty when all would. */
export function unsettled(db: DatabaseType, owner: string, blocks: readonly WorkBlock[], { config, now }: Placing): Map<string, string> {
  if (blocks.length === 0 || !isPlaced(db, owner, config)) return new Map();
  const { snapshot, lost } = repairs(db, owner, { config, now });
  const calendar = buildCalendar(snapshot, Math.ceil(now / 60_000));
  // The placer never moves one that is pinned or partly done, whatever it lies over.
  const over = (block: WorkBlock) => (overlapsCommitment(calendar, { start: toMin(block.start), end: toMin(block.end) }) ? MEETING : undefined);
  return new Map(blocks.flatMap((block) => {
    const why = lost.get(block.id) ?? (movable(block, now) ? undefined : over(block));
    return why ? [[block.id, why] as const] : [];
  }));
}
