import type { Database as DatabaseType } from "better-sqlite3";
import type { HundredfoldConfig } from "../shared/types.js";
import type { WorkItem } from "../work-items/store.js";
import { boardOfTodo } from "./board-hues.js";
import type { CalendarCaller } from "./caller.js";
import { endTeller } from "./orders/ends.js";
import { readsEndOf } from "./orders/readers.js";
import { ordersViewer } from "./orders/view.js";
import { mayReadCalendar, plannedOf } from "./planned.js";
import type { Visibility } from "./privacy/readable.js";
import { projectsNamed } from "./project-names.js";
import { sessionOf } from "./request.js";
import { repeatOf } from "./repeat-line.js";
import { scheduleView } from "./todo-schedule.js";

/**
 * A Todo's scheduling fields as one reader is given them, for the operator's route and a member's alike: with its Planned
 * line, which says no more of the calendar than this reader may read (plan call C62), and the repeat that made it, which
 * the repeat's own readers are told of and nobody else, its id included (C64).
 */
export function scheduleBody(db: DatabaseType, config: HundredfoldConfig, caller: CalendarCaller, visibility: Visibility, item: WorkItem) {
  const view = scheduleView(db, item);
  const repeat = repeatOf(db, caller, visibility, view.seriesId);
  const board = boardOfTodo(db, visibility, item.id);
  const project = board ? projectsNamed(visibility, [item.id]).get(item.id) : undefined;
  const asked = { db, now: Date.now(), reads: readsEndOf(db, caller, visibility), sessionId: sessionOf(caller) };
  const orders = ordersViewer({ ...asked, config }).ofTodo(item.id);
  return {
    ...view,
    seriesId: repeat ? view.seriesId : null,
    planned: plannedOf({ db, config, now: Date.now(), readsCalendar: mayReadCalendar(db, caller, view.owner), tell: endTeller(asked) }, item),
    repeat,
    /** What it comes after and before, as this reader may have it (orders/view.ts). */
    orders,
    // Its colour on the Planned line, for whoever may be told its board.
    board,
    ...(project ? { project } : {}),
  };
}

/**
 * The change Auto-schedule going off made, which one Undo takes back with the blocks that went with it (C63). Only for a
 * caller who may use that calendar: the Undo is theirs to press, and the change is the calendar owner's to see.
 */
export function undoOf(
  db: DatabaseType, todoId: string, updatedFields: readonly string[], mayUse: (owner: string) => boolean,
): { changeId?: string } {
  if (!updatedFields.some((field) => field === "autoSchedule" || field === "blocks")) return {};
  // An order's row is its own and is not undone from the list, so it is never the one offered.
  const change = db.prepare(`SELECT id, owner FROM calendar_changes WHERE entity = 'todo_schedule' AND entity_id = ?
      AND json_extract(after, '$.order') IS NULL ORDER BY rowid DESC LIMIT 1`)
    .get(todoId) as { id: string; owner: string } | undefined;
  return change && mayUse(change.owner) ? { changeId: change.id } : {};
}
