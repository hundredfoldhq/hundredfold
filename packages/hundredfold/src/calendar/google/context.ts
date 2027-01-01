import type { Database as DatabaseType } from "better-sqlite3";
import { NOBODY_WRITERS } from "../../notes/human/authors.js";
import { logger } from "../../shared/logger.js";
import { appendWorkItemEvent, getWorkItem, updateWorkItem, type WorkItem } from "../../work-items/store.js";
import { addComment } from "../../work-items/comments.js";
import { notifyTodoChanged } from "../../work-items/live-events.js";
import { onBehalfOf } from "../../work-items/origin.js";
import { writeSchedule, type ScheduleWriteContext } from "../schedule-patch.js";
import { ownerTimeZone, type CalendarConfigSource } from "../store.js";
import { MINUTE_MS } from "../time.js";
import { readScheduleFields } from "../todo-schedule.js";
import type { GoogleCalendarClient } from "./client.js";
import type { EventShape } from "./shape.js";

/** One sync of one owner's calendar, and the writes on Hundredfold's side that Google's changes call for. */

/** The actor a change from Google is recorded as (data-model.md, `calendar_changes.actor`). */
export const GOOGLE_ACTOR = "google";

export interface SyncContext {
  db: DatabaseType;
  owner: string;
  now: number;
  config: CalendarConfigSource;
  client: GoogleCalendarClient;
  hideTitles: boolean;
  /** Run `write` in a transaction, unless the account was disconnected or swapped while Google was answering. */
  ifStillConnected(write: (db: DatabaseType) => void): void;
  /** The owner's personal board, made on first need: where an event's Todo goes when no board is named. */
  personalBoard(): string;
  /** Tell the owner something in their own channel. */
  tell(message: string): void;
}

export interface TimeSpan { start: string; end: string }

/** A Todo's title and fixed time as an event would hold them; null while it has no fixed time. */
export function todoShape(db: DatabaseType, item: WorkItem): EventShape | null {
  const { fixedStart, fixedDurationMin } = readScheduleFields(db, item.id);
  if (!fixedStart || !fixedDurationMin) return null;
  const end = new Date(Date.parse(fixedStart) + fixedDurationMin * MINUTE_MS).toISOString();
  return { title: item.title, start: fixedStart, end, allDay: false };
}

/** How a change that came from Google is written. */
export const asGoogle = ({ db, owner, config }: SyncContext) => (expectedVersion: number): ScheduleWriteContext => ({
  expectedVersion, actor: GOOGLE_ACTOR, person: true, source: "sync", onBehalfOf: owner,
  zone: () => ownerTimeZone(db, owner, config), mayChooseOwner: () => false, self: undefined,
  // A change from Google sets a time and never an order.
  readsEnd: () => false,
});

/** Set a Todo's fixed time, or clear it: as a change that came from Google, unless `as` says who is making it. */
export function applyTodoTime(
  context: SyncContext, todoId: string, span: TimeSpan | null, reason: string | undefined, as: (expectedVersion: number) => ScheduleWriteContext = asGoogle(context),
): void {
  const item = getWorkItem(todoId);
  if (!item) return;
  const patch = {
    fixedStart: span?.start ?? null,
    fixedDurationMin: span ? (Date.parse(span.end) - Date.parse(span.start)) / MINUTE_MS : null,
    reason,
  };
  const written = writeSchedule(context.db, todoId, patch, as(item.version));
  if (!written.ok) logger.warn(`[calendar] could not apply a Google change to ${todoId}: ${written.error}`);
  else if (written.updatedFields.length > 0) notifyTodoChanged(written.item, "metadata-updated");
}

export function applyTodoTitle({ owner }: SyncContext, todoId: string, title: string): void {
  const item = title.trim() ? updateWorkItem(todoId, { title: title.trim() }, GOOGLE_ACTOR, owner) : undefined;
  if (item) notifyTodoChanged(item, "metadata-updated");
}

const CHANGED_AT_SQL = `
  SELECT MAX(e.created_at) FROM work_item_events e, json_each(e.detail, '$.updatedFields') f
   WHERE e.work_item_id = ? AND e.actor IS NOT '${GOOGLE_ACTOR}'
     AND f.value IN ('title', 'fixedStart', 'fixedDurationMin')`;

/** When somebody here last changed the Todo's title or fixed time; 0 when nobody has. */
export function todoChangedAt(db: DatabaseType, todoId: string): number {
  const at = db.prepare(CHANGED_AT_SQL).pluck().get(todoId) as string | null;
  return at ? Date.parse(at) : 0;
}

export interface Conflict {
  field: "title" | "time";
  /** Which side's change stands: the later one. */
  kept: "google" | "hundredfold";
  google: unknown;
  hundredfold: unknown;
}

/** Both sides changed: the Todo's history keeps the one that lost (FR-064). */
export function recordConflict({ owner }: SyncContext, todoId: string, conflict: Conflict): void {
  if (!getWorkItem(todoId)) return;
  appendWorkItemEvent({ workItemId: todoId, kind: "note", actor: GOOGLE_ACTOR, detail: { calendarConflict: conflict, ...onBehalfOf(owner) } });
}

/** A Todo that lost its fixed time because of Google is left for its owner to decide about. */
export function flagTodo(context: SyncContext, todoId: string, what: string): void {
  if (!getWorkItem(todoId)) return;
  const body = `${what}, so this Todo's fixed time was removed. Decide what should happen to it.`;
  addComment({ workItemId: todoId, author: "google-calendar", authorKind: "system", body, onBehalfOf: context.owner, writers: NOBODY_WRITERS });
  // The id alone: a title may be one the channel's reader must not see.
  context.tell(`${todoId}: ${body}`);
}
