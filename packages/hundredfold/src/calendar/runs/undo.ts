import type { Database as DatabaseType } from "better-sqlite3";
import { actorSession } from "../../work-items/origin.js";
import { appendWorkItemEvent, getWorkItem } from "../../work-items/store.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { deleteBlock, insertBlock, listBlocks, readBlock, updateBlock, type WorkBlock } from "../placement-store.js";
import { clearSpan, movable, PASSED, TAKEN, unsettled, type Placing } from "../put-back.js";
import type { BlockSource } from "../placer/types.js";
import { readScheduleFields, writeScheduleFields, type EstimateKind } from "../todo-schedule.js";
import { withItsRun, type AppliedChange, type CalendarRun, type EstimateImage } from "./store.js";
import type { BlockImage } from "./submit.js";

/**
 * Take a run's change set back in one step (FR-057): each change whose block or estimate is still as the run left it.
 * What has changed since is left as it is and listed, as is a block that could not stay where it was (call C47).
 */

export interface Restored { op: AppliedChange["op"]; todoId: string; blockId: string | null }
export interface NotRestored extends Restored { reason: string }
export interface Undone { restored: Restored[]; notRestored: NotRestored[] }

interface Undo {
  db: DatabaseType;
  set: ChangeSet;
  now: number;
  /** Changes whose block could not stay where it was, with why. */
  refused: ReadonlyMap<AppliedChange, string>;
  /** Each block put back, with its change. */
  back: Map<string, AppliedChange>;
  /** Set when only asking what would happen: nothing is said to a Todo's history, whose followers act as they hear. */
  preview?: boolean;
}

const UNDONE = "Run undone";
const CHANGED = "It changed since the run";

const sameBlock = (block: WorkBlock | undefined, image: BlockImage): block is WorkBlock =>
  !!block && block.start === image.start && block.end === image.end && block.pinned === image.pinned && block.doneMin === 0;

const clear = ({ db, set, now }: Undo, image: BlockImage, keep: ReadonlySet<string>): boolean =>
  clearSpan(db, set, image, { now, keep, why: "Made room to undo a run" });

function unplace({ db, set }: Undo, change: AppliedChange): string | null {
  const block = readBlock(db, change.blockId!);
  if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
  deleteBlock(db, set, block, UNDONE);
  return null;
}

/** Whether `image`'s place is free again, or why not. */
function refusedAt(undo: Undo, image: BlockImage, keep: ReadonlySet<string>): string | null {
  if (Date.parse(image.end) <= undo.now) return PASSED;
  return clear(undo, image, keep) ? null : TAKEN;
}

function moveBack(undo: Undo, change: AppliedChange, before: BlockImage, keep: ReadonlySet<string>): string | null {
  const block = readBlock(undo.db, change.blockId!);
  if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
  const why = refusedAt(undo, before, keep);
  if (why) return why;
  updateBlock(undo.db, undo.set, block, { ...block, ...before, source: before.source as BlockSource }, UNDONE);
  undo.back.set(block.id, change);
  return null;
}

function addBack(undo: Undo, change: AppliedChange, before: BlockImage, keep: ReadonlySet<string>): string | null {
  const why = refusedAt(undo, before, keep);
  if (why) return why;
  const added = insertBlock(undo.db, undo.set, {
    ...before, source: before.source as BlockSource, todoId: change.todoId, doneMin: 0,
  });
  undo.back.set(added.id, change);
  return null;
}

function putBack(undo: Undo, change: AppliedChange, keep: ReadonlySet<string>): string | null {
  const before = withItsRun(undo.db, change.before as BlockImage, UNDONE);
  const open = getWorkItem(change.todoId)?.status;
  if (!open || open === "done" || open === "cancelled") return "The Todo is closed";
  return (change.op === "move" ? moveBack : addBack)(undo, change, before, keep);
}

function restoreEstimate({ db, set, preview }: Undo, change: AppliedChange): string | null {
  const after = change.after as EstimateImage;
  const before = change.before as EstimateImage;
  const current = readScheduleFields(db, change.todoId);
  if (current.estimateMin !== after.estimateMin || current.estimateKind !== after.estimateKind) return CHANGED;
  writeScheduleFields(db, change.todoId, { ...current, estimateMin: before.estimateMin, estimateKind: before.estimateKind as EstimateKind | null }, set.at);
  if (preview) return null;
  set.record("todo_schedule", change.todoId, after, before, UNDONE);
  appendWorkItemEvent({
    workItemId: change.todoId, kind: "metadata_edited", actor: set.actor,
    detail: { updatedFields: ["estimateMin", "estimateKind"], ...actorSession(set.sessionId), reason: UNDONE }, versionEffect: "state",
  });
  return null;
}

/** Blocks repair added after the run for work the run left unplaced: they go, and repair places afresh. */
function clearAftermath({ db, set, now }: Undo, run: CalendarRun): void {
  const todos = new Set(run.changes.map((change) => change.todoId));
  // By the log's own order, after the run's set: times alone cannot tell a repair just before it from one just after.
  const added = new Set(db.prepare(
    `SELECT entity_id FROM calendar_changes
      WHERE owner = ? AND entity = 'block' AND actor = 'placer' AND before IS NULL
        AND rowid > (SELECT MAX(rowid) FROM calendar_changes WHERE owner = ? AND actor = ?)`,
  ).pluck().all(run.owner, run.owner, `run:${run.id}`) as string[]);
  for (const block of listBlocks(db, run.owner)) {
    if (todos.has(block.todoId) && added.has(block.id) && movable(block, now)) deleteBlock(db, set, block, UNDONE);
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
  for (const change of run.changes.filter((item) => item.op === "move" || item.op === "remove")) {
    note(change, undo.refused.get(change) ?? putBack(undo, change, own));
  }
  for (const change of run.changes.filter((item) => item.op === "estimate")) note(change, restoreEstimate(undo, change));
  return done;
}

/** Carries the answer out of a transaction that is rolled back. */
class Tried extends Error {
  constructor(readonly value: unknown) {
    super("tried");
  }
}

/** What `work` answers, with nothing it wrote kept. */
function tried<T>(db: DatabaseType, work: () => T): T {
  try {
    db.transaction(() => { throw new Tried(work()); }).immediate();
  } catch (error) {
    if (error instanceof Tried) return error.value as T;
    throw error;
  }
  throw new Error("an undo tried out did not roll back");
}

/** An undo that writes to no record, and tells nobody. */
const trial = (db: DatabaseType, run: CalendarRun, { now }: Placing, refused: ReadonlyMap<AppliedChange, string>): Undo =>
  ({ db, set: { owner: run.owner, actor: run.owner, at: new Date(now).toISOString(), record: () => 0 }, now, refused, back: new Map(), preview: true });

/**
 * The changes whose block would not be left where it was. One's fate turns on the others, so all are put back together
 * and the placer is asked; those it would move are left out and the rest tried again, until it would move none.
 */
function refusedBlocks(db: DatabaseType, run: CalendarRun, placing: Placing): Map<AppliedChange, string> {
  const refused = new Map<AppliedChange, string>();
  for (;;) {
    const lost = tried(db, () => {
      const undo = trial(db, run, placing, refused);
      takeBack(undo, run);
      const why = unsettled(db, run.owner, [...undo.back.keys()].map((id) => readBlock(db, id)!), placing);
      return [...why].map(([id, reason]) => [undo.back.get(id)!, reason] as const);
    });
    if (lost.length === 0) return refused;
    for (const [change, reason] of lost) refused.set(change, reason);
  }
}

export function undoRun(db: DatabaseType, run: CalendarRun, author: ChangeAuthor, placing: Placing): Undone {
  const refused = refusedBlocks(db, run, placing);
  return commitChangeSet(db, run.owner, author, (set) => takeBack({ db, set, now: placing.now, refused, back: new Map() }, run));
}

/** What `undoRun` would do now, found by doing it and rolling back: no row stays written, and nobody is told. */
export function previewUndo(db: DatabaseType, run: CalendarRun, placing: Placing): Undone {
  const refused = refusedBlocks(db, run, placing);
  return tried(db, () => takeBack(trial(db, run, placing, refused), run));
}
