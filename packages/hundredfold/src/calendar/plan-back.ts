import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../work-items/store.js";
import { PLACER } from "./apply.js";
import { CHANGE_SELECT, changeAfter, ofOneSet } from "./change-log.js";
import { commitChangeSet, parseChange, type CalendarChange } from "./changes.js";
import { deleteBlock, insertBlock, readBlock, updateBlock, type WorkBlock } from "./placement-store.js";
import { mayGo } from "./put-back.js";
import { withItsRun } from "./runs/store.js";

/**
 * Putting back what the calendar moved on account of a change that is now undone. Marking work done early slides the rest of the day
 * forward, and an event added pushes work aside: undoing either has to put the plan back, not only the thing itself.
 *
 * What the calendar did for a change is what it wrote straight after it, up to the next thing anybody else did. It goes back all
 * together or not at all: with one of the blocks begun, moved or marked since, the old plan no longer holds, and the calendar plans
 * afresh from what the undo leaves.
 */

type Image = Omit<WorkBlock, "id" | "owner" | "version">;

interface Step { id: string; before: Image | null; after: Image | null }

/** The placer's block changes straight after row `after`, as one step for each block: how it was, and how the placer left it. */
function stepsAfter(db: DatabaseType, owner: string, after: number): Step[] {
  const steps = new Map<string, Step>();
  for (const row of db.prepare(`${CHANGE_SELECT} WHERE owner = ? AND rowid > ? ORDER BY rowid`).iterate(owner, after)) {
    const change = parseChange(row);
    if (change.source !== "placer" || change.entity !== "block") break;
    const { before } = steps.get(change.entityId) ?? { before: change.before as Image | null };
    steps.set(change.entityId, { id: change.entityId, before, after: change.after as Image | null });
  }
  return [...steps.values()].filter((step) => step.before !== null || step.after !== null);
}

const sameAs = (block: WorkBlock | undefined, image: Image | null): boolean =>
  (image === null || block === undefined ? image === null && block === undefined
    : block.start === image.start && block.end === image.end && block.pinned === image.pinned && block.doneMin === image.doneMin);

const isOpen = (todoId: string): boolean => {
  const status = getWorkItem(todoId)?.status;
  return status !== undefined && status !== "done" && status !== "cancelled";
};

/** A block that was over when the calendar let it go is a record it tidied away: it holds no time, and stays away. */
const wasOver = (step: Step, now: number): boolean => step.after === null && Date.parse(step.before!.end) <= now;

/** Whether a block can go back: it is as the calendar left it, its Todo is open, and neither time has begun, unless only its end was cut. */
function mayGoBack(db: DatabaseType, { id, before, after }: Step, now: number): boolean {
  const block = readBlock(db, id);
  if (!sameAs(block, after) || !isOpen((before ?? after)!.todoId)) return false;
  // One the calendar added goes only where the work in it is planned again: Auto-schedule may have been turned off since.
  if (!before && !mayGo(db, block!, now)) return false;
  if (before && after && before.start === after.start) return Date.parse(before.end) > now;
  return [before, after].every((image) => image === null || Date.parse(image.start) >= now);
}

const WHY = "Put back with what was undone";

/** Put the plan back as it was before row `after` was answered. False, with nothing written, where it cannot go back whole. */
export function putPlanBack(db: DatabaseType, owner: string, after: number, now: number): boolean {
  const steps = stepsAfter(db, owner, after).filter((step) => !wasOver(step, now));
  if (steps.length === 0 || !steps.every((step) => mayGoBack(db, step, now))) return false;
  commitChangeSet(db, owner, PLACER, (set) => {
    for (const { id, before: image } of steps) {
      const block = readBlock(db, id);
      const before = image && withItsRun(db, image, WHY);
      if (!before) deleteBlock(db, set, block!, WHY);
      else if (block) updateBlock(db, set, block, { ...block, ...before }, WHY);
      else insertBlock(db, set, before, id);
    }
  });
  return true;
}

const ROW_SQL = "SELECT rowid FROM calendar_changes WHERE id = ?";

/** The log's last row of the change set a change is in: what the calendar did about it comes after. */
export function lastRowOfSet(db: DatabaseType, change: CalendarChange): number {
  let last = change;
  for (let next = changeAfter(db, last); next && ofOneSet(next, change); next = changeAfter(db, last)) last = next;
  return db.prepare(ROW_SQL).pluck().get(last.id) as number;
}

/** The log's last row written by `at`: what the calendar did about something outside it, such as a Todo closed then, comes after. */
export const lastRowBy = (db: DatabaseType, owner: string, at: string): number =>
  (db.prepare("SELECT MAX(rowid) FROM calendar_changes WHERE owner = ? AND at <= ?").pluck().get(owner, at) as number | null) ?? 0;
