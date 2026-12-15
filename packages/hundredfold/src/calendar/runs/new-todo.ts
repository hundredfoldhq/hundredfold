import type { Database as DatabaseType } from "better-sqlite3";
import { boardOfTodo } from "../../work-items/board-of.js";
import { getWorkItem } from "../../work-items/store.js";
import { isPlaced } from "../apply.js";
import { commitChangeSet } from "../changes.js";
import type { CalendarConfigSource } from "../store.js";
import { readScheduleFields, scheduleOwnerOf, writeScheduleFields, type ScheduleFields } from "../todo-schedule.js";
import { ownerSettings } from "./config.js";

/**
 * A Todo created on a user's personal board starts auto-scheduled, when their config says so (FR-020), with the
 * default estimate marked as such (FR-013). On every other board, and for every other user, nothing changes.
 */
export function scheduleNewPersonalTodo(db: DatabaseType, todoId: string, config: CalendarConfigSource): void {
  if (config.calendar?.enabled !== true) return;
  const item = getWorkItem(todoId);
  const board = item && boardOfTodo(item);
  if (!item || !board) return;
  const owner = db.prepare("SELECT personal_owner FROM board_privacy WHERE department = ?").pluck().get(board) as string | null | undefined;
  if (!owner || !isPlaced(db, owner, config)) return;
  const settings = ownerSettings(owner);
  const current = readScheduleFields(db, item.id);
  if (!settings.autoScheduleNewPersonalTodos || current.autoSchedule || current.fixedStart !== null) return;
  const next: ScheduleFields = {
    ...current,
    // Without this a member's Todo with no person on it would be planned on the operator's calendar.
    owner: scheduleOwnerOf(current, item) === owner ? current.owner : owner,
    autoSchedule: true,
    estimateMin: current.estimateMin ?? settings.defaultEstimateMin,
    estimateKind: current.estimateMin === null ? "default" : current.estimateKind,
  };
  commitChangeSet(db, owner, { actor: owner, source: "web", reason: "New personal Todos are auto-scheduled" }, (set) => {
    writeScheduleFields(db, item.id, next, set.at);
    set.record("todo_schedule", item.id, { autoSchedule: false }, { autoSchedule: true });
  });
}
