import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../../work-items/store.js";
import { commitChangeSet, type CalendarChange, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { readScheduleFields, scheduleOwnerOf } from "../todo-schedule.js";
import { todoShape } from "./context.js";
import { linkRowOf, readEvent, saveSyncRow, setIgnored, setLinkedTodo, type StoredEvent } from "./events-store.js";
import { unlinkEvent } from "./links.js";
import { externalId, sameShape } from "./shape.js";

/**
 * What somebody here did with an external event, on the calendar's record (FR-072): that it is ignored for scheduling,
 * or no longer follows its Todo. Each is taken back by setting it as it was. A Todo made from an event is recorded with
 * its time, as the Todo's own change (schedule-patch.ts). The record names the event and never says what it is called:
 * its title is looked up for a reader who may have it (recent-changes.ts).
 */

/** Two people may read one shared calendar, so an event's record is its calendar owner's own. */
const entityIdOf = ({ owner, calendarId, eventId }: StoredEvent): string => `${owner}:${externalId(calendarId, eventId)}`;

function record(db: DatabaseType, author: ChangeAuthor, event: StoredEvent, [before, after]: readonly [object, object], write: () => void): void {
  const { owner, calendarId, eventId } = event;
  commitChangeSet(db, owner, author, (set) => {
    write();
    set.record("event", entityIdOf(event), { calendarId, eventId, ...before }, { calendarId, eventId, ...after });
  });
}

export function ignoreByHand(db: DatabaseType, author: ChangeAuthor, event: StoredEvent, ignored: boolean): void {
  if (event.ignored === ignored) return;
  record(db, author, event, [{ ignored: event.ignored }, { ignored }], () => setIgnored(db, event.owner, event.calendarId, event.eventId, ignored));
}

/** Cut the tie between an event and its Todo. False when there was none. */
export function unlinkByHand(db: DatabaseType, author: ChangeAuthor, event: StoredEvent): boolean {
  const { owner, calendarId, eventId } = event;
  const link = linkRowOf(db, owner, calendarId, eventId);
  if (!link || link.dismissed) return false;
  record(db, author, event, [{ todoId: link.todoId }, { todoId: null }], () => void unlinkEvent(db, owner, calendarId, eventId));
  return true;
}

/** The event a change is about, while it is still read from Google. */
export function eventOfChange(db: DatabaseType, { owner, before, after }: CalendarChange): StoredEvent | undefined {
  const { calendarId, eventId } = (after ?? before ?? {}) as { calendarId?: unknown; eventId?: unknown };
  return typeof calendarId === "string" && typeof eventId === "string" ? readEvent(db, owner, calendarId, eventId) : undefined;
}

/** The event as a change's images are compared with it. */
export function eventState(db: DatabaseType, change: CalendarChange): object | undefined {
  const event = eventOfChange(db, change);
  return event && { calendarId: event.calendarId, eventId: event.eventId, ignored: event.ignored, todoId: event.linkedTodoId };
}

/**
 * Whether the tie may be put back: its Todo is open, on this calendar, and has the title and time the two last agreed
 * on. One changed here since would have the next sync write that to the event in Google, which no undo should do.
 */
function mayRelink(db: DatabaseType, { owner, calendarId, eventId }: StoredEvent, todoId: unknown): boolean {
  const link = linkRowOf(db, owner, calendarId, eventId);
  const item = link?.dismissed && link.todoId === todoId ? getWorkItem(link.todoId!) : undefined;
  if (!link || !item || item.status === "done" || item.status === "cancelled") return false;
  const shape = todoShape(db, item);
  return scheduleOwnerOf(readScheduleFields(db, item.id), item) === owner && shape !== null && sameShape(shape, link.wanted);
}

/** Whether the event may go back to what it was, given that it is still as the change left it. */
export function eventMayReturn(db: DatabaseType, change: CalendarChange): boolean {
  const event = eventOfChange(db, change);
  const todoId = change.before?.todoId;
  return event !== undefined && (typeof todoId !== "string" || mayRelink(db, event, todoId));
}

/** Put the event back as it was before the change, as part of `set`. */
export function restoreEvent(db: DatabaseType, set: ChangeSet, change: CalendarChange): void {
  const { owner, calendarId, eventId } = eventOfChange(db, change)!;
  const { ignored, todoId } = change.before as { ignored?: boolean; todoId?: string | null };
  if (ignored !== undefined) setIgnored(db, owner, calendarId, eventId, ignored);
  else if (todoId) {
    saveSyncRow(db, { ...linkRowOf(db, owner, calendarId, eventId)!, dismissed: false });
    setLinkedTodo(db, owner, calendarId, eventId, todoId);
  } else unlinkEvent(db, owner, calendarId, eventId);
  set.record("event", change.entityId, change.after, change.before);
}
