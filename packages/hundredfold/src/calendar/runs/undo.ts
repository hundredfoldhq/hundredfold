import type { Database as DatabaseType } from "better-sqlite3";
import { actorSession } from "../../work-items/origin.js";
import { appendWorkItemEvent, getWorkItem } from "../../work-items/store.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { holdingBlocks } from "../done-ahead.js";
import { deleteBlock, insertBlock, readBlock, updateBlock, type WorkBlock } from "../placement-store.js";
import { makeRoom, mayGo, PASSED, standing, unsettled, type Placing } from "../put-back.js";
import type { BlockSource } from "../placer/types.js";
import { readScheduleFields, writeScheduleFields, type EstimateKind } from "../todo-schedule.js";
import { withItsRun, type AppliedChange, type CalendarRun, type EstimateImage } from "./store.js";
import type { BlockImage } from "./submit.js";

/**
 * Take a run's change set back in one step (FR-057): each change whose block or estimate is still as the run left it.
 * What has changed since is left as it is and listed, as is a block that could not stay where it was (call C50).
 */

export interface Restored { op: AppliedChange["op"]; todoId: string; blockId: string | null }
export interface NotRestored extends Restored { reason: string }
export interface Undone { restored: Restored[]; notRestored: NotRestored[] }

interface Undo {
  db: DatabaseType;
  set: ChangeSet;
  placing: Placing;
  /** The log's last row of the run itself. */
  since: number;
  /** Changes whose block could not stay where it was, with why. */
  refused: ReadonlyMap<AppliedChange, string>;
  /** Each block put back, with its change. */
  back: Map<string, AppliedChange>;
  /** Set when only asking what would happen: nothing is said to a Todo's history, whose followers act as they hear. */
  preview?: boolean;
}

const UNDONE = "Run undone";
const CHANGED = "It changed since the run";
const CLOSED = "The Todo is closed";

const isOpen = (todoId: string): boolean => {
  const status = getWorkItem(todoId)?.status;
  return status !== undefined && status !== "done" && status !== "cancelled";
};

const sameBlock = (block: WorkBlock | undefined, image: BlockImage): block is WorkBlock =>
  !!block && block.start === image.start && block.end === image.end && block.pinned === image.pinned && block.doneMin === 0;

function unplace({ db, set }: Undo, change: AppliedChange): string | null {
  const block = readBlock(db, change.blockId!);
  if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
  // What is left of a done Todo is the record of it.
  if (!isOpen(change.todoId)) return CLOSED;
  deleteBlock(db, set, block, UNDONE);
  return null;
}

/** Make `image`'s place free again, or say why it can't be. Only a block the run took away has others standing in for it. */
function refusedAt(undo: Undo, change: AppliedChange, image: BlockImage, keep: ReadonlySet<string>): string | undefined {
  const { db, set, placing, since } = undo;
  if (Date.parse(image.end) <= placing.now) return PASSED;
  const room = { ...placing, keep, why: "Made room to undo a run" };
  return makeRoom(db, set, { ...image, todoId: change.todoId, doneMin: 0 }, change.op === "move" ? undefined : since, room);
}

function moveBack(undo: Undo, change: AppliedChange, before: BlockImage, keep: ReadonlySet<string>): string | null {
  const block = readBlock(undo.db, change.blockId!);
  if (!sameBlock(block, change.after as BlockImage)) return CHANGED;
  const why = refusedAt(undo, change, before, keep);
  if (why) return why;
  updateBlock(undo.db, undo.set, block, { ...block, ...before, source: before.source as BlockSource }, UNDONE);
  undo.back.set(block.id, change);
  return null;
}

function addBack(undo: Undo, change: AppliedChange, before: BlockImage, keep: ReadonlySet<string>): string | null {
  const why = refusedAt(undo, change, before, keep);
  if (why) return why;
  const added = insertBlock(undo.db, undo.set, {
    ...before, source: before.source as BlockSource, todoId: change.todoId, doneMin: 0,
  });
  undo.back.set(added.id, change);
  return null;
}

function putBack(undo: Undo, change: AppliedChange, keep: ReadonlySet<string>): string | null {
  const before = withItsRun(undo.db, change.before as BlockImage, UNDONE);
  if (!isOpen(change.todoId)) return CLOSED;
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

const todosOf = (run: CalendarRun): Set<string> => new Set(run.changes.map((change) => change.todoId));

/** By the log's own order: times alone cannot tell a repair just before the run's set from one just after. */
const lastRowOf = (db: DatabaseType, run: CalendarRun): number =>
  (db.prepare("SELECT MAX(rowid) FROM calendar_changes WHERE owner = ? AND actor = ?").pluck().get(run.owner, `run:${run.id}`) as number | null) ?? 0;

/** Blocks repair added after the run for work the run left unplaced: they go, and repair places afresh. */
function clearAftermath({ db, set, placing, since }: Undo, run: CalendarRun): void {
  const todos = todosOf(run);
  const added = new Set(db.prepare(
    "SELECT entity_id FROM calendar_changes WHERE owner = ? AND entity = 'block' AND actor = 'placer' AND before IS NULL AND rowid > ?",
  ).pluck().all(run.owner, since) as string[]);
  for (const block of holdingBlocks(db, run.owner, placing.now)) {
    if (todos.has(block.todoId) && added.has(block.id) && mayGo(db, block, placing.now)) deleteBlock(db, set, block, UNDONE);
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
  // What the run added goes first, so what it moved or removed finds its place free, and an estimate before the blocks
  // it is the measure of.
  for (const change of run.changes.filter((item) => item.op === "place")) note(change, unplace(undo, change));
  for (const change of run.changes.filter((item) => item.op === "estimate")) note(change, restoreEstimate(undo, change));
  for (const change of run.changes.filter((item) => item.op === "move" || item.op === "remove")) {
    note(change, undo.refused.get(change) ?? putBack(undo, change, own));
  }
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
const trial = (db: DatabaseType, run: CalendarRun, placing: Placing, refused: ReadonlyMap<AppliedChange, string>): Undo => ({
  db, set: { owner: run.owner, actor: run.owner, at: new Date(placing.now).toISOString(), record: () => 0 },
  placing, since: lastRowOf(db, run), refused, back: new Map(), preview: true,
});

/** The changes whose block repair would not leave where it was, or for which it would drop one put back before. */
function lostChanges(undo: Undo, owner: string, others: readonly WorkBlock[]): Array<readonly [AppliedChange, string]> {
  const { db, back, placing } = undo;
  const now = [...back.keys(), ...others.map(({ id }) => id)].flatMap((id) => readBlock(db, id) ?? []);
  const why = unsettled(db, owner, now, placing);
  const displaced = new Map(others.flatMap(({ id, todoId }) => (why.has(id) && !back.has(id) ? [[todoId, why.get(id)!] as const] : [])));
  return [...back].flatMap(([id, change]) => {
    const reason = why.get(id) ?? displaced.get(change.todoId);
    return reason ? [[change, reason] as const] : [];
  });
}

/**
 * The changes whose block would not be left where it was. One's fate turns on the others, so all are put back together
 * and the placer is asked; those it would move are left out and the rest tried again, until it would move none.
 */
function refusedBlocks(db: DatabaseType, run: CalendarRun, placing: Placing): Map<AppliedChange, string> {
  const refused = new Map<AppliedChange, string>();
  const others = standing(db, run.owner, todosOf(run), placing);
  for (;;) {
    const lost = tried(db, () => {
      const undo = trial(db, run, placing, refused);
      takeBack(undo, run);
      return lostChanges(undo, run.owner, others);
    });
    if (lost.length === 0) return refused;
    for (const [change, reason] of lost) refused.set(change, reason);
  }
}

export function undoRun(db: DatabaseType, run: CalendarRun, author: ChangeAuthor, placing: Placing): Undone {
  const refused = refusedBlocks(db, run, placing);
  const since = lastRowOf(db, run);
  return commitChangeSet(db, run.owner, author, (set) => takeBack({ db, set, placing, since, refused, back: new Map() }, run));
}

/** What `undoRun` would do now, found by doing it and rolling back: no row stays written, and nobody is told. */
export function previewUndo(db: DatabaseType, run: CalendarRun, placing: Placing): Undone {
  const refused = refusedBlocks(db, run, placing);
  return tried(db, () => takeBack(trial(db, run, placing, refused), run));
}
