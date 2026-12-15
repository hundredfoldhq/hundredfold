import type { Database as DatabaseType } from "better-sqlite3";
import { actorSession } from "../../work-items/origin.js";
import { appendWorkItemEvent, getWorkItem } from "../../work-items/store.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { deleteBlock, insertBlock, listBlocks, readBlock, updateBlock, type WorkBlock } from "../placement-store.js";
import type { BlockSource } from "../placer/types.js";
import { readScheduleFields, writeScheduleFields, type EstimateKind } from "../todo-schedule.js";
import { withItsRun, type AppliedChange, type CalendarRun, type EstimateImage } from "./store.js";
import type { BlockImage } from "./submit.js";

/**
 * Take a run's change set back in one step (FR-057): each change whose block or estimate is still as the run left it.
 * What has changed since is left as it is and listed.
 */

export interface Restored { op: AppliedChange["op"]; todoId: string; blockId: string | null }
export interface NotRestored extends Restored { reason: string }
export interface Undone { restored: Restored[]; notRestored: NotRestored[] }

interface Undo {
  db: DatabaseType;
  set: ChangeSet;
  /** Set when only asking what would happen: nothing is said to a Todo's history, whose followers act as they hear. */
  preview?: boolean;
}

const UNDONE = "Run undone";
const CHANGED = "It changed since the run";
const TAKEN = "Something that stays put is there now";

const sameBlock = (block: WorkBlock | undefined, image: BlockImage): block is WorkBlock =>
  !!block && block.start === image.start && block.end === image.end && block.pinned === image.pinned && block.doneMin === 0;

/** A block the placer may move again: repair put it there, or a run did. */
const movable = (block: WorkBlock): boolean => !block.pinned && block.doneMin === 0 && (block.source === "placer" || block.source === "run");

/** Make room where a block goes back: what may move is let go, for repair to place again. False if something may not. */
function clear({ db, set }: Undo, image: BlockImage, keep: ReadonlySet<string>): boolean {
  const over = listBlocks(db, set.owner).filter((block) => !keep.has(block.id) && block.start < image.end && block.end > image.start);
  if (!over.every(movable)) return false;
  for (const block of over) deleteBlock(db, set, block, "Made room to undo a run");
  return true;
}

function unplace({ db, set }: Undo, change: AppliedChange): string | null {
  const block = readBlock(db, change.blockId!);
  if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
  deleteBlock(db, set, block, UNDONE);
  return null;
}

function putBack(undo: Undo, change: AppliedChange, keep: ReadonlySet<string>): string | null {
  const before = withItsRun(undo.db, change.before as BlockImage, UNDONE);
  const open = getWorkItem(change.todoId)?.status;
  if (!open || open === "done" || open === "cancelled") return "The Todo is closed";
  if (change.op === "move") {
    const block = readBlock(undo.db, change.blockId!);
    if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
    if (!clear(undo, before, keep)) return TAKEN;
    updateBlock(undo.db, undo.set, block, { ...block, ...before, source: before.source as BlockSource }, UNDONE);
    return null;
  }
  if (!clear(undo, before, keep)) return TAKEN;
  insertBlock(undo.db, undo.set, {
    ...before, source: before.source as BlockSource, todoId: change.todoId, doneMin: 0,
  });
  return null;
}

function restoreEstimate({ db, set, preview }: Undo, change: AppliedChange): string | null {
  const after = change.after as EstimateImage;
  const before = change.before as EstimateImage;
  const current = readScheduleFields(db, change.todoId);
  if (current.estimateMin !== after.estimateMin || current.estimateKind !== after.estimateKind) return CHANGED;
  if (preview) return null;
  writeScheduleFields(db, change.todoId, { ...current, estimateMin: before.estimateMin, estimateKind: before.estimateKind as EstimateKind | null }, set.at);
  set.record("todo_schedule", change.todoId, after, before, UNDONE);
  appendWorkItemEvent({
    workItemId: change.todoId, kind: "metadata_edited", actor: set.actor,
    detail: { updatedFields: ["estimateMin", "estimateKind"], ...actorSession(set.sessionId), reason: UNDONE }, versionEffect: "state",
  });
  return null;
}

/** Blocks repair added after the run for work the run left unplaced: they go, and repair places afresh. */
function clearAftermath({ db, set }: Undo, run: CalendarRun): void {
  const todos = new Set(run.changes.map((change) => change.todoId));
  // By the log's own order, after the run's set: times alone cannot tell a repair just before it from one just after.
  const added = new Set(db.prepare(
    `SELECT entity_id FROM calendar_changes
      WHERE owner = ? AND entity = 'block' AND actor = 'placer' AND before IS NULL
        AND rowid > (SELECT MAX(rowid) FROM calendar_changes WHERE owner = ? AND actor = ?)`,
  ).pluck().all(run.owner, run.owner, `run:${run.id}`) as string[]);
  for (const block of listBlocks(db, run.owner)) {
    if (todos.has(block.todoId) && added.has(block.id) && movable(block) && block.start > set.at) deleteBlock(db, set, block, UNDONE);
  }
}

function takeBack(undo: Undo, run: CalendarRun): Undone {
  const done: Undone = { restored: [], notRestored: [] };
  clearAftermath(undo, run);
  // The run's own blocks that are being put back are not in each other's way.
  const own = new Set(run.changes.flatMap((change) => (change.op === "move" ? [change.blockId!] : [])));
  const note = (change: AppliedChange, reason: string | null) => {
    const entry = { op: change.op, todoId: change.todoId, blockId: change.blockId };
    if (reason) done.notRestored.push({ ...entry, reason });
    else done.restored.push(entry);
  };
  // What the run added goes first, so what it moved or removed finds its place free.
  for (const change of run.changes.filter((item) => item.op === "place")) note(change, unplace(undo, change));
  for (const change of run.changes.filter((item) => item.op === "move" || item.op === "remove")) note(change, putBack(undo, change, own));
  for (const change of run.changes.filter((item) => item.op === "estimate")) note(change, restoreEstimate(undo, change));
  return done;
}

export function undoRun(db: DatabaseType, run: CalendarRun, author: ChangeAuthor): Undone {
  return commitChangeSet(db, run.owner, author, (set) => takeBack({ db, set }, run));
}

/** Carries the answer out of a transaction that is rolled back. */
class Previewed extends Error {
  constructor(readonly undone: Undone) {
    super("previewed");
  }
}

/**
 * What `undoRun` would do now. One change's fate turns on the ones before it (a block finds its place taken, or
 * freed), so it is found by doing it and rolling back: no row stays written, and nobody is told.
 */
export function previewUndo(db: DatabaseType, run: CalendarRun): Undone {
  const set: ChangeSet = { owner: run.owner, actor: run.owner, at: new Date().toISOString(), record: () => 0 };
  try {
    db.transaction(() => { throw new Previewed(takeBack({ db, set, preview: true }, run)); }).immediate();
  } catch (error) {
    if (error instanceof Previewed) return error.undone;
    throw error;
  }
  throw new Error("an undo preview did not roll back");
}
