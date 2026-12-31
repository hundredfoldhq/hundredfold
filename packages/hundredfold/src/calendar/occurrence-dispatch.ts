import type { Database as DatabaseType } from "better-sqlite3";
import {
  armDispatchSchedule, armedDispatchOf, disarmDispatchSchedule, dispatchViewOf, notifyDispatchScheduleChanged, readDispatchArm, scheduledDispatchOf,
  type DispatchArm,
} from "../work-items/dispatch-schedule.js";
import { appendWorkItemEvent } from "../work-items/store.js";

/** A dispatch a close dropped, and the event that said so. */
export interface DroppedDispatch extends DispatchArm {
  eventId: string;
}

/**
 * An occurrence of a repeating Todo that closes, however it does (done, cancelled, skipped or closed with its series),
 * takes the dispatch scheduled on it along, in the transaction that closes it, so opening it again does not bring the old
 * schedule back (call C43). A Todo that does not repeat keeps its own, which starts nothing while it is closed. Returns
 * what was dropped, which only undoing that close puts back ({@link restoreOccurrence}).
 */
export function dropOccurrenceDispatch(db: DatabaseType, todoId: string, actor: string): DroppedDispatch | undefined {
  const armed = scheduledDispatchOf(db, todoId);
  const arm = readDispatchArm(db, todoId);
  if (!armed || !arm || !db.prepare("SELECT 1 FROM calendar_occurrences WHERE todo_id = ?").get(todoId)) return undefined;
  disarmDispatchSchedule(db, todoId);
  const event = appendWorkItemEvent({
    workItemId: todoId,
    kind: "dispatch_schedule_cancelled",
    actor,
    detail: { ...armed, reason: "the occurrence was closed" },
    versionEffect: "companion",
  });
  return { ...arm, eventId: event.id };
}

/**
 * The close of a Todo was undone: if a repeating Todo made it, its occurrence is open again as it was, and the start the
 * close dropped is armed again. Nobody opened it again, so `reopened_at` is left alone: the calendar still skips it when
 * its time is over. With `notBefore`, a start that had come by then stays off and the Todo says so, so that nobody is
 * started by the undo itself; a later change to the repeat may still arm it.
 */
export function restoreOccurrence(db: DatabaseType, todoId: string, dropped: DroppedDispatch | undefined, actor: string, notBefore?: string): void {
  db.prepare("UPDATE calendar_occurrences SET closed_at = NULL, outcome = NULL WHERE todo_id = ?").run(todoId);
  if (!dropped || readDispatchArm(db, todoId)) return;
  armDispatchSchedule(db, todoId, dropped.armedBy, dropped.userId, new Date(dropped.createdAt));
  const armed = armedDispatchOf(db, todoId);
  if (armed && notBefore !== undefined && Date.parse(armed.at) <= Date.parse(notBefore)) {
    disarmDispatchSchedule(db, todoId);
    appendWorkItemEvent({
      workItemId: todoId, kind: "dispatch_schedule_skipped", actor: dropped.armedBy, versionEffect: "companion",
      detail: {
        at: armed.named, by: dropped.armedBy, afterChange: true, undoes: dropped.eventId,
        reason: "its start had already come when the Todo was brought back, so nobody is started now; press Dispatch to start it",
      },
    });
  } else if (armed) {
    appendWorkItemEvent({
      workItemId: todoId, kind: "dispatch_scheduled", actor, detail: { ...dispatchViewOf(armed), undoes: dropped.eventId }, versionEffect: "companion",
    });
  }
  notifyDispatchScheduleChanged();
}
