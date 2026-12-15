import type { Database as DatabaseType } from "better-sqlite3";
import { disarmDispatchSchedule, scheduledDispatchOf } from "../work-items/dispatch-schedule.js";
import { appendWorkItemEvent } from "../work-items/store.js";

/**
 * An occurrence of a repeating Todo that closes, however it does (done, cancelled, skipped or closed with its series),
 * takes the dispatch scheduled on it along, in the transaction that closes it, so opening it again does not bring the old
 * schedule back (call C43). A Todo that does not repeat keeps its own, which starts nothing while it is closed.
 */
export function dropOccurrenceDispatch(db: DatabaseType, todoId: string, actor: string): void {
  const armed = scheduledDispatchOf(db, todoId);
  if (!armed || !db.prepare("SELECT 1 FROM calendar_occurrences WHERE todo_id = ?").get(todoId)) return;
  disarmDispatchSchedule(db, todoId);
  appendWorkItemEvent({
    workItemId: todoId,
    kind: "dispatch_schedule_cancelled",
    actor,
    detail: { ...armed, reason: "the occurrence was closed" },
    versionEffect: "companion",
  });
}
