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
 * What the calendar did for a change is the one repair it wrote straight after it. A later one answers something else, which may have
 * left no row of its own: an event Google took away, a Todo closed, time passing. It goes back all together or not at all: with one of
 * the blocks begun, moved or marked since, the old plan no longer holds, and the plan stays as it now is. Whether the time the undo then
 * gives up is filled is the undo's to say (`Undone.fills`).
 */

type Image = Omit<WorkBlock, "id" | "owner" | "version">;

interface Step { id: string; before: Image | null; after: Image | null }

/** Where in the log a change ended, and when it was made. */
export interface Since { row: number; at: string }

/** `back`: the plan is as it was. `none`: nothing had moved. `moved_on`: something had, and it can't go back whole; nothing was written. */
export type PlanBack = "back" | "none" | "moved_on";

/** A repair starts within REPAIR_MAX_WAIT_MS of the change it answers; the rest is for a gateway that is busy. */
const ANSWERED_WITHIN_MS = 5_000;

/**
 * The repair that answered a change, as one step for each block: how it was, and how the placer left it. Undefined where somebody
 * else's change came between the two, so that the repair answered both.
 */
function answerTo(db: DatabaseType, owner: string, since: Since): Step[] | undefined {
  const steps = new Map<string, Step>();
  const until = new Date(Date.parse(since.at) + ANSWERED_WITHIN_MS).toISOString();
  let first: CalendarChange | undefined;
  for (const row of db.prepare(`${CHANGE_SELECT} WHERE owner = ? AND rowid > ? AND at <= ? ORDER BY rowid`).iterate(owner, since.row, until)) {
    const change = parseChange(row);
    first ??= change;
    if (first.source !== "placer") return undefined;
    if (change.entity !== "block" || !ofOneSet(change, first)) break;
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

/** A last say on the blocks about to go back, given the ids of those the repair touched: true stops all of them. */
export type Refusal = (going: readonly Image[], repaired: ReadonlySet<string>) => boolean;

/** Put the plan back as it was before the calendar answered a change. */
export function putPlanBack(db: DatabaseType, owner: string, since: Since, now: number, refused?: Refusal): PlanBack {
  const steps = answerTo(db, owner, since)?.filter((step) => !wasOver(step, now));
  if (steps?.length === 0) return "none";
  if (!steps?.every((step) => mayGoBack(db, step, now))) return "moved_on";
  if (refused?.(steps.flatMap(({ before }) => before ?? []), new Set(steps.map(({ id }) => id)))) return "moved_on";
  commitChangeSet(db, owner, PLACER, (set) => {
    for (const { id, before: image } of steps) {
      const block = readBlock(db, id);
      const before = image && withItsRun(db, image, WHY);
      if (!before) deleteBlock(db, set, block!, WHY);
      else if (block) updateBlock(db, set, block, { ...block, ...before }, WHY);
      else insertBlock(db, set, before, id);
    }
  });
  return "back";
}

const ROW_SQL = "SELECT rowid FROM calendar_changes WHERE id = ?";

/** The end of the change set a change is in: what the calendar did about it comes after. */
export function endOfSet(db: DatabaseType, change: CalendarChange): Since {
  let last = change;
  for (let next = changeAfter(db, last); next && ofOneSet(next, change); next = changeAfter(db, last)) last = next;
  return { row: db.prepare(ROW_SQL).pluck().get(last.id) as number, at: change.at };
}

/** The end of the log as it was at `at`: what the calendar did about something outside it, such as a Todo closed then, comes after. */
export const endOfLogAt = (db: DatabaseType, owner: string, at: string): Since => ({
  row: (db.prepare("SELECT MAX(rowid) FROM calendar_changes WHERE owner = ? AND at <= ?").pluck().get(owner, at) as number | null) ?? 0, at,
});
