import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { PLACER } from "./apply.js";
import { arrivedSince, type Since } from "./arrived.js";
import { movedAwaySince, MOVED_AWAY } from "./bring-over-record.js";
import { changeAfter, changeBefore, CHANGE_SELECT, laterFor, ofOneSet } from "./change-log.js";
import { blockChangesSince, commitChangeSet, parseChange, type CalendarChange, type ChangeAuthor, type ChangeSet } from "./changes.js";
import { eventMayReturn, eventState, restoreEvent } from "./google/event-changes.js";
import {
  deleteBlock, deleteBusy, deleteOverride, deleteScheduleRow, insertBlock, listBlocks, readBlock, readBusy, readOverride,
  readScheduleRow, updateBlock, writeBusy, writeOverride, writeScheduleRow,
  type BusyBlock, type BusyKind, type DayOverride, type ScheduleRow, type WorkBlock,
} from "./placement-store.js";
import { markedAhead } from "./done-ahead.js";
import { endOfLogAt, endOfSet, putPlanBack } from "./plan-back.js";
import { addProgress } from "./progress.js";
import { dropHeld, heldWords, liveWords, patchTo, PRIVATE_FIELDS, sameWords, type WordPatch, type WordSet } from "./privacy/words.js";
import { makeRoom, PASSED, standing, TAKEN_SINCE, timeTaken, unsettled, type Placing } from "./put-back.js";
import { TODO_CLOSED, TODO_FINISHED } from "./placer/pass.js";
import { holdAgain } from "./reopen-kept.js";
import { CalendarError } from "./request.js";
import { withItsRun } from "./runs/store.js";
import { writeSchedule, type SchedulePatch, type ScheduleWrite, type ScheduleWriteContext } from "./schedule-patch.js";
import { refuseTakenName, refuseUsedSchedule } from "./schedule-rules.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/**
 * Taking one recorded change back (FR-072): what it changed is put as it was before, while it is still as the change
 * left it, and once. Who undid it is a change of its own. A run's changes go back together (runs/undo.ts), and what the
 * placer or Google did is theirs to work out again.
 */

type Image = Record<string, unknown>;

interface Undo {
  db: DatabaseType;
  set: ChangeSet;
  change: CalendarChange;
  /** The Todo's event actor. */
  actor: string;
  placing: Placing;
}

const todoOf = (image: Image | null): string | undefined => (typeof image?.todoId === "string" ? image.todoId : undefined);

/** The Todo a repeating one's change names: one it made, skipped, or closed as it was deleted. */
const occurrenceIn = (image: Image | null): unknown => image?.todoId ?? image?.skipped ?? image?.closedWithSeries;

/** The Todo a change is about; undefined for one about the calendar itself, or about a repeating Todo rather than one of
 *  its Todos, or an external event that has none. */
export function todoOfChange({ entity, entityId, before, after }: CalendarChange): string | undefined {
  if (entity === "todo_schedule") return entityId;
  const image = after ?? before;
  if (entity === "block") return String(image?.todoId);
  if (entity === "event") return todoOf(after) ?? todoOf(before);
  const todoId = entity === "series" ? occurrenceIn(image) : undefined;
  return todoId === undefined ? undefined : String(todoId);
}

const UNDONE = "Undone";
const BY_HAND: ReadonlySet<string> = new Set(["web", "tool", "api"]);

/** What to do instead about a repeating Todo's change, which is never taken back from the list (plan call C40). */
function seriesWayBack(after: CalendarChange["after"]): string {
  if (after?.skipped !== undefined) return "A skip is not undone from here: open the skipped Todo again instead, and the repeating Todo leaves it open";
  if (after?.closedWithSeries !== undefined) return "A Todo closed with its repeating Todo is not brought back from here: make the repeating Todo again instead";
  if (after?.ended === true) return "Deleting a repeating Todo is not undone from here: make it again instead";
  return "A change to a repeating Todo is not undone from here: edit the repeating Todo instead";
}

/** Why a change cannot be taken back now, or at all. */
function refusal({ source, entity, after }: CalendarChange): CalendarError {
  const never = (why: string) => new CalendarError(409, "calendar_change_not_undoable", why);
  if (after?.order !== undefined) return never("An order is not undone from here: change it where it was set, on the Todo or repeating Todo that comes after");
  if (entity === "series") return never(seriesWayBack(after));
  if (!BY_HAND.has(source)) return never("Only a person's or an agent's change is taken back on its own: undo a scheduler run whole");
  if (after?.fromEvent === true) return never("Making a Todo from an event is not undone from here: unlink the event if it still has one, and close the Todo if it is not wanted");
  if (entity === "config") return never("A change to the calendar's file is not undone from here: edit the file instead");
  return new CalendarError(409, "calendar_change_superseded", "What it changed has moved on since, so there is nothing to put back");
}

/**
 * What an undo does to a thing's private words: back to those the change held before it (C57.3), whoever undoes it. A
 * field named in `leave` is left as it is, as the note on a busy block is by an ordinary undo.
 */
function wordsBefore(db: DatabaseType, change: CalendarChange, leave: readonly string[] = []): WordPatch {
  const patch = patchTo(change.entity, heldWords(db, change.id, "before"));
  for (const field of leave) patch.delete(field);
  return patch;
}

/** A thing's reason is a note on it, which `isStill` does not look at either, so it does not make a change superseded. */
const withoutNotes = (set: WordSet): WordSet => new Map([...set].filter(([field]) => field !== "reason"));

/** Whether the private words are as the change left them. A change with none, on a thing with none, is as it left them. */
const wordsAsLeft = (db: DatabaseType, change: CalendarChange): boolean =>
  !PRIVATE_FIELDS[change.entity]
  || sameWords(withoutNotes(liveWords(db, change.entity, change.entityId)), withoutNotes(heldWords(db, change.id, "after")));

/** Whether what is stored is still what the image says; a block's reason, and whose words it is, are only a note on it. */
const isStill = (stored: object | undefined, image: Image | null): boolean =>
  (image === null
    ? stored === undefined
    : stored !== undefined && Object.entries(image).every(([key, value]) =>
      key === "reason" || (key === "runId" && (stored as Image).runId === null) || JSON.stringify((stored as Image)[key] ?? null) === JSON.stringify(value ?? null)));

interface Entity {
  read(db: DatabaseType, change: CalendarChange): object | undefined;
  restore(undo: Undo): void;
}

const overrideDate = (change: CalendarChange): string => change.entityId.slice(change.owner.length + 1);

/** Whether the undo is the change the other way round. It may have put back more, such as an estimate's mark. */
const reverses = (undo: CalendarChange, { before, after }: CalendarChange): boolean =>
  (undo.after === null) === (before === null) && isStill(undo.after ?? undefined, before)
  && (undo.before === null) === (after === null) && isStill(undo.before ?? undefined, after);

/** Put back once already: what was stored may look like the change's again since, but that is somebody's later doing. */
const wasUndone = (db: DatabaseType, change: CalendarChange): boolean =>
  laterFor(db, change, UNDONE).some((undo) => reverses(undo, change));

const minutes = (image: Image | null, key: string): number => Number(image?.[key] ?? 0);

/**
 * Minutes marked done on a block are two changes in one set, the block's and right after it its Todo's progress
 * (progress.ts). They are one thing to take back, whichever of them is named.
 */
function progressOfBlock(block: CalendarChange | undefined, progress: CalendarChange | undefined): boolean {
  if (block?.entity !== "block" || progress?.entity !== "todo_schedule" || todoOfChange(block) !== progress.entityId) return false;
  // A block marked done before it began is taken off the calendar with its time counted (block-routes.ts).
  const marked = block.after === null || minutes(block.before, "doneMin") !== minutes(block.after, "doneMin");
  return ofOneSet(block, progress) && marked && Object.keys(progress.after ?? {}).join() === "progressMin";
}

/** The change that takes this one back: the block's, for progress that came of marking one done. */
export function leadOf(db: DatabaseType, change: CalendarChange): CalendarChange {
  const block = change.entity === "todo_schedule" ? changeBefore(db, change) : undefined;
  return block && progressOfBlock(block, change) ? block : change;
}

/** What marking the block done took the Todo's progress by, which stops at none. */
function progressOf(db: DatabaseType, block: CalendarChange): number {
  const progress = changeAfter(db, block);
  return progress && progressOfBlock(block, progress) ? minutes(progress.after, "progressMin") - minutes(progress.before, "progressMin") : 0;
}

/** Whether taking the change back also takes time off the Todo's progress. */
export const countsProgress = (db: DatabaseType, change: CalendarChange): boolean => change.entity === "block" && progressOf(db, change) !== 0;

/** A block goes back only while its Todo is open and on this calendar. */
function blockMayReturn(db: DatabaseType, change: CalendarChange): boolean {
  const item = getWorkItem(todoOfChange(change)!);
  if (!item || item.status === "done" || item.status === "cancelled") return false;
  return scheduleOwnerOf(readScheduleFields(db, item.id), item) === change.owner;
}

/** What else must hold for a thing to go back, where that takes more than it being as the change left it. */
const MAY_RETURN: Partial<Record<CalendarChange["entity"], (db: DatabaseType, change: CalendarChange) => boolean>> = {
  block: blockMayReturn, event: eventMayReturn,
};

const noRoom = (why: string): CalendarError => new CalendarError(409, "calendar_block_no_room", why);

const ROW_SQL = "SELECT rowid FROM calendar_changes WHERE id = ?";

type BlockImage = Omit<WorkBlock, "id" | "owner" | "version">;

/** Put a removed block back where it was, or throw why it can't be there. */
function returnBlock({ db, set, change, placing }: Undo, before: BlockImage): void {
  const over = Date.parse(before.end);
  // One already over when it was removed is a record of what was, and nothing was placed in its stead.
  if (over <= Date.parse(change.at)) return void insertBlock(db, set, before, change.entityId);
  if (over <= placing.now) throw noRoom(PASSED);
  const others = standing(db, set.owner, new Set([before.todoId]), placing);
  const full = makeRoom(db, set, before, db.prepare(ROW_SQL).pluck().get(change.id) as number, placing);
  if (full) throw noRoom(full);
  const block = insertBlock(db, set, before, change.entityId);
  const [why] = unsettled(db, set.owner, [block, ...others], placing).values();
  if (why) throw noRoom(why);
}

/** Whether the close took this block away, or ended it early, and it may be as it was again now that its Todo is open. */
function lostToClose(db: DatabaseType, change: CalendarChange, todoId: string): boolean {
  if (change.source !== "placer" || todoOfChange(change) !== todoId || !change.before) return false;
  if (change.reason !== (change.after ? TODO_FINISHED : TODO_CLOSED)) return false;
  return isStill(readBlock(db, change.entityId), change.after) && blockMayReturn(db, change);
}

/**
 * Put back one block as it was before the close, or leave it where its time has passed or been taken since. What it already
 * lay over then is no obstacle, and work the calendar has put there since makes way. Answers whether it went back.
 */
function returnLost(db: DatabaseType, owner: string, change: CalendarChange, since: Since, placing: Placing): boolean {
  const before = withItsRun(db, change.before as BlockImage, UNDONE);
  if (Date.parse(before.end) <= placing.now) return false;
  const arrived = arrivedSince(db, owner, since);
  const keep = new Set([change.entityId, ...listBlocks(db, owner).filter((block) => !arrived.block(block)).map(({ id }) => id)]);
  try {
    commitChangeSet(db, owner, { ...PLACER, reason: "Todo's close undone" }, (set) => {
      const block = readBlock(db, change.entityId);
      const full = makeRoom(db, set, before, block ? undefined : (db.prepare(ROW_SQL).pluck().get(change.id) as number), { ...placing, keep });
      if (full) throw noRoom(full);
      if (timeTaken(db, owner, [before], { arrived, besides: keep }, placing)) throw noRoom(TAKEN_SINCE);
      if (block) updateBlock(db, set, block, { ...block, ...before });
      else insertBlock(db, set, before, change.entityId);
    });
    return true;
  } catch (error) {
    if (!(error instanceof CalendarError)) throw error;
    return false;
  }
}

/**
 * The close of a Todo, made at `closedAt`, was undone: the blocks it lost for being closed go back where they were, those
 * a person placed included, which nothing would place again, and one it ended early gets its end back. One already as it
 * was is left alone. Answers the calendar that got any back.
 */
export function returnBlocksOfReopened(db: DatabaseType, todoId: string, closedAt: string, placing: Placing): string | undefined {
  const item = getWorkItem(todoId);
  if (!item) return undefined;
  const owner = scheduleOwnerOf(readScheduleFields(db, todoId), item);
  const since = endOfLogAt(db, owner, closedAt);
  let returned = false;
  for (const change of blockChangesSince(db, owner, closedAt).filter((one) => lostToClose(db, one, todoId))) {
    returned = returnLost(db, owner, change, since, placing) || returned;
  }
  return returned ? owner : undefined;
}

type Span = Pick<WorkBlock, "start" | "end">;
const sameTime = (one: Span, other: Span): boolean => one.start === other.start && one.end === other.end;

/**
 * Make room for a block to move back to the time it left, or throw why it can't be there: that time has been taken
 * since, and the calendar would only move the block again. Without this the undo would answer that it was done, and the
 * block would be somewhere else. Answers what to ask once the block and its Todo's progress are written, or nothing
 * for one that was over when it was moved, which is a record of what was.
 */
function roomForMove({ db, set, change, placing }: Undo, block: WorkBlock, back: WorkBlock): ((moved: WorkBlock) => void) | undefined {
  const over = Date.parse(back.end);
  if (over <= Date.parse(change.at)) return undefined;
  if (over <= placing.now) throw noRoom(PASSED);
  const others = standing(db, set.owner, new Set([block.todoId]), placing).filter((other) => other.id !== block.id);
  const full = makeRoom(db, set, back, undefined, { ...placing, keep: new Set([block.id]) });
  if (full) throw noRoom(full);
  return (moved) => {
    const [why] = unsettled(db, set.owner, [moved, ...others], placing).values();
    if (why) throw noRoom(why);
  };
}

class Tried extends Error {}

/** Whether a block marked done before it began has room to go back, found by putting it back and rolling that away. */
function hasRoom(undo: Undo, before: BlockImage): boolean {
  try {
    undo.db.transaction(() => {
      returnBlock({ ...undo, set: { ...undo.set, record: () => 0 } }, before);
      throw new Tried();
    })();
  } catch (error) {
    if (error instanceof Tried) return true;
    if (isNoRoom(error)) return false;
    throw error;
  }
  return true;
}

/**
 * Take back a Mark done that also gave up the rest of the block's time. What was counted always goes back. The block's time does
 * where it still can; where it has passed or been taken, the block stays as it is and the calendar places the work again.
 */
function restoreDoneEarly(undo: Undo, block: WorkBlock | undefined, before: BlockImage): void {
  const { db, set, change, actor, placing } = undo;
  // First: with the time still counted there would be no work for the block to hold.
  addProgress(db, set, todoOfChange(change)!, -progressOf(db, change), actor);
  if (!block) return void (hasRoom(undo, before) && returnBlock(undo, before));
  const back = { ...block, ...before };
  const ahead = Date.parse(back.end) > placing.now;
  const full = ahead ? makeRoom(db, set, back, undefined, { ...placing, keep: new Set([block.id]) }) : PASSED;
  updateBlock(db, set, block, full ? { ...back, start: block.start, end: block.end } : back, UNDONE);
}

/** Whether what a change took away or moved was a block already over, which held no time of the plan's. */
const wasRecord = ({ entity, before, at }: CalendarChange): boolean =>
  entity === "block" && before !== null && Date.parse(String(before.end)) <= Date.parse(at);

/** Whether a change marked a block done and gave up what was left of its time (block-routes.ts). */
const gaveUpTime = (db: DatabaseType, change: CalendarChange): boolean =>
  progressOf(db, change) > 0 && (change.after === null || change.after.end !== change.before?.end);

function restoreBlock(undo: Undo): void {
  const { db, set, change, actor, placing } = undo;
  const block = readBlock(db, change.entityId);
  if (!change.before) return deleteBlock(db, set, block!, UNDONE);
  const before = withItsRun(db, change.before as BlockImage, UNDONE);
  if (gaveUpTime(db, change)) return restoreDoneEarly(undo, block, before);
  if (!block) return returnBlock(undo, before);
  const back = { ...block, ...before };
  const verify = sameTime(block, back) ? undefined : roomForMove(undo, block, back);
  const moved = updateBlock(db, set, block, back, UNDONE);
  addProgress(db, set, block.todoId, -progressOf(db, change), actor);
  // After the progress: with it still marked done the calendar would cut the block short.
  verify?.(moved);
  // All of it was marked done ahead of its time, which it gave up then and holds again now.
  if (markedAhead(block, placing.now) && !markedAhead(moved, placing.now)) holdAgain(db, set, moved, endOfSet(db, change), { ...placing, makesWay: true });
}

/**
 * The busy block as the change's before-image had it. `kind` and `note` are in an image written since kinds were made;
 * one from before has neither, and puts back an Unavailable with no note, or leaves a note a row has as it is (C68).
 */
function busyBefore(stored: BusyBlock | undefined, change: CalendarChange, actor: string): BusyBlock {
  const before = change.before as Image;
  const fresh: BusyBlock = {
    id: change.entityId, owner: change.owner, createdBy: actor, title: null, start: "", end: "", allDay: false,
    repeat: null, bufferBeforeMin: null, bufferAfterMin: null, kind: "unavailable", noted: false, note: null,
  };
  const block = { ...(stored ?? fresh), ...before } as BusyBlock;
  block.kind = (stored?.kind ?? before.kind ?? "unavailable") as BusyKind;
  return { ...block, ...noteBefore(stored, before, block.kind) };
}

/** A note the row already shows as the image says is not rewritten, so an old reason in the same column is not lost. */
function noteBefore(stored: BusyBlock | undefined, before: Image, kind: BusyKind): Pick<BusyBlock, "noted" | "note"> {
  const changed = "note" in before && (!stored || before.note !== stored.note);
  return {
    noted: changed || stored?.noted === true || kind !== "unavailable",
    note: changed ? (before.note as string | null) : (stored?.note ?? null),
  };
}

const ENTITIES: Partial<Record<CalendarChange["entity"], Entity>> = {
  block: { read: (db, change) => readBlock(db, change.entityId), restore: restoreBlock },
  busy: {
    read: (db, change) => readBusy(db, change.entityId),
    restore: ({ db, set, change }) => {
      const stored = readBusy(db, change.entityId);
      if (!change.before) return void deleteBusy(db, set, stored!);
      writeBusy(db, set, busyBefore(stored, change, set.actor), wordsBefore(db, change, "note" in change.before ? [] : ["note"]));
    },
  },
  override: {
    read: (db, change) => readOverride(db, change.owner, overrideDate(change)),
    restore: ({ db, set, change }) => {
      const stored = readOverride(db, change.owner, overrideDate(change));
      if (!change.before) return void deleteOverride(db, set, stored!);
      const words = wordsBefore(db, change);
      // The row says "Undone" whatever the day had, so a reader off the board cannot tell it had private words (C57.4).
      writeOverride(db, set, { owner: change.owner, reason: UNDONE, createdBy: set.actor, ...change.before } as DayOverride, words);
    },
  },
  event: { read: eventState, restore: ({ db, set, change }) => restoreEvent(db, set, change) },
  schedule: {
    read: (db, change) => readScheduleRow(db, change.entityId),
    restore: ({ db, set, change }) => {
      const stored = readScheduleRow(db, change.entityId);
      if (!change.before) {
        refuseUsedSchedule(db, stored!);
        return void deleteScheduleRow(db, set, stored!);
      }
      const schedule = { id: change.entityId, owner: change.owner, ...change.before } as ScheduleRow;
      refuseTakenName(db, schedule);
      writeScheduleRow(db, set, schedule);
    },
  },
};

/** A Todo's scheduling fields as they were; its repeating series is not one a person sets. */
function schedulePatch(db: DatabaseType, change: CalendarChange): SchedulePatch | undefined {
  if (!change.before || "seriesId" in change.before) return undefined;
  // Given back with its mark, or the estimate would take a new one from whoever undoes.
  const kind = "estimateMin" in change.before ? { estimateKind: readScheduleFields(db, change.entityId).estimateKind } : {};
  return { ...kind, ...change.before, reason: UNDONE } as SchedulePatch;
}

/** Whether a person's or an employee's change can be taken back now. */
export function isUndoable(db: DatabaseType, named: CalendarChange): boolean {
  if (!BY_HAND.has(named.source) || named.after?.order !== undefined) return false;
  const change = leadOf(db, named);
  return isAsLeft(db, change) && !wasUndone(db, change);
}

function isAsLeft(db: DatabaseType, change: CalendarChange): boolean {
  if (movedAwaySince(db, change.owner, change.at)) return false;
  if (change.entity === "todo_schedule") {
    const item = getWorkItem(change.entityId);
    return !!item && schedulePatch(db, change) !== undefined && isStill(readScheduleFields(db, item.id), change.after);
  }
  const entity = ENTITIES[change.entity];
  return !!entity && isStill(entity.read(db, change), change.after) && wordsAsLeft(db, change) && (MAY_RETURN[change.entity]?.(db, change) ?? true);
}

export interface UndoContext {
  /** Who is undoing it, as the calendar records them and as the Todo's events do. */
  author: ChangeAuthor;
  actor: string;
  placing: Placing;
  /** How they may write a Todo's scheduling fields, given its version. */
  schedule(expectedVersion: number): ScheduleWriteContext;
}

export interface Undone {
  /** The Todo whose own fields the undo changed. */
  item: WorkItem | undefined;
  /**
   * Whether the work after it moves up into the time the undo gives up, as it does when an event is deleted: for one whose plan has
   * moved on, so that nothing else closes the gap. Not for a block put back, which would itself move into its stand-in's time.
   */
  fills: boolean;
}

/** Put it back with what the calendar moved on account of it, or throw why not. */
export function undoChange(db: DatabaseType, named: CalendarChange, context: UndoContext): Undone {
  return db.transaction(() => {
    if (!isUndoable(db, named)) throw movedAwaySince(db, named.owner, named.at) ? new CalendarError(409, "calendar_change_superseded", MOVED_AWAY) : refusal(named);
    const change = leadOf(db, named);
    // First, so that what the change itself held finds its place free again. Nothing moved on account of a block that was over.
    const movedOn = !wasRecord(change) && putPlanBack(db, change.owner, endOfSet(db, change), context.placing.now) === "moved_on";
    if (change.entity !== "todo_schedule") return { item: restoreThing(db, change, context), fills: movedOn && change.entity !== "block" };
    const item = restoreFields(db, change, context.schedule(getWorkItem(change.entityId)!.version));
    const returned = returnTaken(db, change, context);
    return { item, fills: movedOn && !returned };
  }).immediate();
}

/** Put back anything but a Todo's own fields. Answers its Todo where that changed too, as its progress does with a block. */
function restoreThing(db: DatabaseType, change: CalendarChange, { author, actor, placing }: UndoContext): WorkItem | undefined {
  const todoId = todoOfChange(change);
  const before = todoId && getWorkItem(todoId);
  commitChangeSet(db, change.owner, { ...author, reason: UNDONE }, (set) => ENTITIES[change.entity]!.restore({ db, set, change, actor, placing }));
  // What it held is the words' way back, and it has been taken (C57.2).
  dropHeld(db, change.id);
  const after = todoId && getWorkItem(todoId);
  return before && after && after.version !== before.version ? after : undefined;
}

function restoreFields(db: DatabaseType, change: CalendarChange, context: ScheduleWriteContext): WorkItem {
  const written: ScheduleWrite = writeSchedule(db, change.entityId, schedulePatch(db, change)!, context);
  if (!written.ok) throw new CalendarError(written.status, written.code, written.error);
  return written.item;
}

/**
 * The blocks a write to a Todo's fields took off the calendar with it (schedule-patch.ts), recorded in its own change set:
 * Auto-schedule turned off, or the Todo taken off the calendar (plan call C63). Taking the one back is taking the other.
 */
function takenWith(db: DatabaseType, change: CalendarChange): CalendarChange[] {
  if (change.before === null || !("autoSchedule" in change.before)) return [];
  // After this change's own row and before the next one that writes this Todo's fields, so that two changes made in the same
  // moment (a clock that does not move) keep their blocks apart.
  return db.prepare(
    `${CHANGE_SELECT} WHERE owner = ? AND at = ? AND actor = ? AND source = ? AND entity = 'block' AND before IS NOT NULL AND after IS NULL
        AND rowid > (SELECT rowid FROM calendar_changes WHERE id = ?)
        AND rowid < COALESCE((SELECT MIN(rowid) FROM calendar_changes WHERE entity = 'todo_schedule' AND entity_id = ?
                                AND rowid > (SELECT rowid FROM calendar_changes WHERE id = ?)), 9223372036854775807)
      ORDER BY rowid`,
  ).all(change.owner, change.at, change.actor, change.source, change.id, change.entityId, change.id).map(parseChange)
    .filter((block) => todoOfChange(block) === change.entityId);
}

/**
 * Put those blocks back, those not over, and not where one has been put back since. One whose time has been taken since
 * is left out when the calendar places it (nothing was set by hand, and the Todo is on Auto-schedule again, so it finds
 * new time); a pinned one was put there by a person, so the undo is refused with the reason, as one of a move is. Answers whether
 * there were any.
 */
function returnTaken(db: DatabaseType, change: CalendarChange, { author, actor, placing }: Pick<UndoContext, "author" | "actor" | "placing">): boolean {
  const taken = takenWith(db, change).filter((block) => !readBlock(db, block.entityId) && Date.parse(String(block.before!.end)) > placing.now);
  const put = (set: ChangeSet, blocks: CalendarChange[]): void => {
    for (const block of blocks) {
      returnBlock({ db, set, change: block, actor, placing }, withItsRun(db, block.before as BlockImage, UNDONE));
    }
  };
  const write = (blocks: CalendarChange[]): void => void commitChangeSet(db, change.owner, { ...author, reason: UNDONE }, (set) => put(set, blocks));
  const pinned = taken.filter((block) => block.before!.pinned === true);
  const loose = taken.filter((block) => block.before!.pinned !== true);
  if (pinned.length > 0) write(pinned);
  if (loose.length === 0) return pinned.length > 0;
  // All of them together; if one has no room, each on its own set, so the ones that have it go back.
  if (!noRoomFor(() => write(loose))) return true;
  for (const block of loose) noRoomFor(() => write([block]));
  return true;
}

const isNoRoom = (error: unknown): boolean => error instanceof CalendarError && error.code === "calendar_block_no_room";

/** Run a write, and say whether it was stopped for want of room. Any other failure is let through. */
function noRoomFor(write: () => void): boolean {
  try {
    write();
    return false;
  } catch (error) {
    if (isNoRoom(error)) return true;
    throw error;
  }
}
