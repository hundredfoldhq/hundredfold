import type { Database as DatabaseType } from "better-sqlite3";
import { actorSession } from "../work-items/origin.js";
import { appendWorkItemEvent } from "../work-items/store.js";
import type { ChangeSet } from "./changes.js";
import { readScheduleFields, writeScheduleFields } from "./todo-schedule.js";

/**
 * Minutes marked done on a block are the Todo's progress (FR-014, story 5): recorded on the Todo, so what remains
 * to be placed goes down with them. Call inside the block's change set; `actor` is the Todo's event actor.
 */
export function addProgress(db: DatabaseType, set: ChangeSet, todoId: string, delta: number, actor: string): void {
  if (delta === 0) return;
  const fields = readScheduleFields(db, todoId);
  const progressMin = Math.max(0, fields.progressMin + delta);
  if (progressMin === fields.progressMin) return;
  writeScheduleFields(db, todoId, { ...fields, progressMin }, set.at);
  appendWorkItemEvent({ workItemId: todoId, kind: "metadata_edited", actor, detail: { updatedFields: ["progressMin"], ...actorSession(set.sessionId) }, versionEffect: "state" });
  set.record("todo_schedule", todoId, { progressMin: fields.progressMin }, { progressMin });
}
