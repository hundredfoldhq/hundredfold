import type { Database as DatabaseType } from "better-sqlite3";
import { boardOfTodo } from "../../work-items/board-of.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { appendWorkItemEvent, getWorkItem } from "../../work-items/store.js";
import { commitChangeSet, type ChangeSet } from "../changes.js";
import { deleteBlock, insertBlock, readBlock, updateBlock } from "../placement-store.js";
import { boardsOfSession } from "../privacy/marks.js";
import { toInstant, toMin } from "../time.js";
import { readScheduleFields, writeScheduleFields } from "../todo-schedule.js";
import { readRun, type AppliedChange, type EstimateImage, type ProposedChange } from "./store.js";

/**
 * Write the accepted changes of a run as one change set (FR-056), so one commit carries all of it, and say what each
 * did. Which changes these are is `validate.ts`'s answer; nothing is judged here.
 */

/** A block's place as the run record keeps it: enough to put it back. */
export interface BlockImage {
  start: string;
  end: string;
  source: string;
  pinned: boolean;
  reason: string;
  /** The run whose words `reason` is, which decides who may read it. */
  runId: string | null;
}

const imageOf = ({ start, end, source, pinned, reason, runId }: BlockImage): BlockImage =>
  ({ start, end, source, pinned, reason, runId });

const instant = (value: string): string => toInstant(toMin(value));

interface Write {
  db: DatabaseType;
  set: ChangeSet;
  runId: string;
}

const NEUTRAL_ESTIMATE_REASON = "Estimate changed by the scheduler";

/**
 * What the Todo's history says of an estimate. Everyone on its board reads it, so the run's own reason goes there only
 * when everything private the run was shown is on that board (FR-078), and never from a run on a member's calendar,
 * whose words are theirs alone (call C38). The run's record keeps the reason in full.
 */
function historyReason(db: DatabaseType, owner: string, runId: string, change: ProposedChange): string {
  if (owner !== OPERATOR_ASSIGNEE) return NEUTRAL_ESTIMATE_REASON;
  const sessionId = readRun(db, runId)?.sessionId;
  const marks = sessionId ? boardsOfSession(db, sessionId) : [];
  if (marks.length === 0) return change.why;
  const item = getWorkItem(change.todoId);
  const board = item ? boardOfTodo(item) : null;
  return marks.every((mark) => mark === board) ? change.why : NEUTRAL_ESTIMATE_REASON;
}

function estimate({ db, set, runId }: Write, change: ProposedChange): AppliedChange {
  const current = readScheduleFields(db, change.todoId);
  const before: EstimateImage = { estimateMin: current.estimateMin, estimateKind: current.estimateKind };
  const after: EstimateImage = { estimateMin: change.estimateMin!, estimateKind: "suggested" };
  writeScheduleFields(db, change.todoId, { ...current, estimateMin: change.estimateMin!, estimateKind: "suggested" }, set.at);
  set.record("todo_schedule", change.todoId, before, after, change.why);
  appendWorkItemEvent({
    workItemId: change.todoId, kind: "metadata_edited", actor: `run:${runId}`,
    detail: { updatedFields: ["estimateMin", "estimateKind"], reason: historyReason(db, set.owner, runId, change) }, versionEffect: "state",
  });
  return { op: "estimate", todoId: change.todoId, blockId: null, before, after, why: change.why };
}

function place({ db, set, runId }: Write, change: ProposedChange): AppliedChange {
  const block = insertBlock(db, set, {
    todoId: change.todoId, start: instant(change.start!), end: instant(change.end!), source: "run", pinned: false,
    doneMin: 0, runId, reason: change.why,
  });
  return { op: "place", todoId: change.todoId, blockId: block.id, before: null, after: imageOf(block), why: change.why };
}

function move({ db, set, runId }: Write, change: ProposedChange): AppliedChange {
  const block = readBlock(db, change.blockId!)!;
  const after = updateBlock(db, set, block,
    { ...block, start: instant(change.start!), end: instant(change.end!), source: "run", runId, reason: change.why }, change.why);
  return { op: "move", todoId: change.todoId, blockId: block.id, before: imageOf(block), after: imageOf(after), why: change.why };
}

function remove({ db, set }: Write, change: ProposedChange): AppliedChange {
  const block = readBlock(db, change.blockId!)!;
  deleteBlock(db, set, block, change.why);
  return { op: "remove", todoId: change.todoId, blockId: block.id, before: imageOf(block), after: null, why: change.why };
}

const WRITES = { estimate, remove, move, place };
/** Estimates first, then what frees time, then what takes it. */
const ORDER: ReadonlyArray<ProposedChange["op"]> = ["estimate", "remove", "move", "place"];

export function applyRunChanges(db: DatabaseType, owner: string, runId: string, accepted: readonly ProposedChange[]): AppliedChange[] {
  const ordered = [...accepted].sort((a, b) => ORDER.indexOf(a.op) - ORDER.indexOf(b.op));
  return commitChangeSet(db, owner, { actor: `run:${runId}`, source: "run" }, (set) =>
    ordered.map((change) => WRITES[change.op]({ db, set, runId }, change)));
}
