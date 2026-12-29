import type { Database as DatabaseType } from "better-sqlite3";
import { startOfDay } from "../time.js";
import type { ExternalEvent } from "../snapshot.js";
import { isEditable, type GoogleLiveEvent } from "./client.js";
import { externalId, linkRef, shapeOf, type EventShape } from "./shape.js";

/** Reads and writes of `calendar_external_events` and `calendar_google_events`. */

/* ── Events read from the owner's calendars ─────────────────────────────────── */

export interface StoredEvent extends EventShape {
  owner: string;
  calendarId: string;
  eventId: string;
  busy: boolean;
  editable: boolean;
  linkedTodoId: string | null;
  ignored: boolean;
  etag: string;
  updated: string;
}

const EVENT_SELECT = `SELECT owner, calendar_id AS calendarId, event_id AS eventId, title, "start" AS start, "end" AS "end",
  all_day AS allDay, busy, editable, linked_todo_id AS linkedTodoId, ignored, etag, updated FROM calendar_external_events`;

type EventRow = Omit<StoredEvent, "allDay" | "busy" | "editable" | "ignored"> &
  { allDay: number; busy: number; editable: number; ignored: number };

const eventOf = (row: EventRow): StoredEvent => ({
  ...row, allDay: row.allDay === 1, busy: row.busy === 1, editable: row.editable === 1, ignored: row.ignored === 1,
});

export function listEvents(db: DatabaseType, owner: string): StoredEvent[] {
  return (db.prepare(`${EVENT_SELECT} WHERE owner = ? ORDER BY "start", calendar_id, event_id`).all(owner) as EventRow[]).map(eventOf);
}

export function readEvent(db: DatabaseType, owner: string, calendarId: string, eventId: string): StoredEvent | undefined {
  const row = db.prepare(`${EVENT_SELECT} WHERE owner = ? AND calendar_id = ? AND event_id = ?`).get(owner, calendarId, eventId) as
    EventRow | undefined;
  return row && eventOf(row);
}

/** Store what Google holds now. What Hundredfold added to an event (its link, ignore and buffers) stays. */
export function saveEvent(
  db: DatabaseType, owner: string, calendar: { id: string; owned: boolean }, event: GoogleLiveEvent,
): void {
  const shape = shapeOf(event);
  db.prepare(
    `INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy,
       organizer_self, attendee_count, editable, etag, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (owner, calendar_id, event_id) DO UPDATE SET title = excluded.title, "start" = excluded."start",
       "end" = excluded."end", all_day = excluded.all_day, busy = excluded.busy, organizer_self = excluded.organizer_self,
       attendee_count = excluded.attendee_count, editable = excluded.editable, etag = excluded.etag,
       updated = excluded.updated`,
  ).run(owner, calendar.id, event.id, shape.title, shape.start, shape.end, Number(shape.allDay), Number(event.busy),
    Number(event.organizerSelf), event.attendeeCount, Number(isEditable(event, calendar)), event.etag, event.updated);
}

export function deleteEventRow(db: DatabaseType, owner: string, calendarId: string, eventId: string): void {
  db.prepare("DELETE FROM calendar_external_events WHERE owner = ? AND calendar_id = ? AND event_id = ?")
    .run(owner, calendarId, eventId);
}

export function setLinkedTodo(db: DatabaseType, owner: string, calendarId: string, eventId: string, todoId: string | null): void {
  db.prepare("UPDATE calendar_external_events SET linked_todo_id = ? WHERE owner = ? AND calendar_id = ? AND event_id = ?")
    .run(todoId, owner, calendarId, eventId);
}

export function setIgnored(db: DatabaseType, owner: string, calendarId: string, eventId: string, ignored: boolean): void {
  db.prepare("UPDATE calendar_external_events SET ignored = ? WHERE owner = ? AND calendar_id = ? AND event_id = ?")
    .run(ignored ? 1 : 0, owner, calendarId, eventId);
}

/** The calendars the owner ignores for scheduling (FR-069). */
export function ignoredCalendars(db: DatabaseType, owner: string): Set<string> {
  const text = db.prepare("SELECT read_calendars FROM calendar_connections WHERE owner = ?").pluck().get(owner) as string | undefined;
  const calendars = text ? (JSON.parse(text) as Array<{ id: string; ignore?: boolean }>) : [];
  return new Set(calendars.filter((calendar) => calendar.ignore).map((calendar) => calendar.id));
}

/** The events as the placer and the calendar read them: an all-day one covers its days in the owner's zone. */
export function readExternalEvents(db: DatabaseType, owner: string, zone: string): ExternalEvent[] {
  const ignored = ignoredCalendars(db, owner);
  const instant = (value: string, allDay: boolean) => (allDay ? new Date(startOfDay(value, zone)).toISOString() : value);
  return listEvents(db, owner).map((event) => ({
    id: externalId(event.calendarId, event.eventId),
    start: instant(event.start, event.allDay),
    end: instant(event.end, event.allDay),
    allDay: event.allDay,
    busy: event.busy,
    ignored: event.ignored || ignored.has(event.calendarId),
    bufferBeforeMin: null,
    bufferAfterMin: null,
    linkedTodoId: event.linkedTodoId,
  }));
}

/* ── What the two sides last agreed on ──────────────────────────────────────── */

export type SyncKind = "block" | "fixed" | "deadline" | "link";

export interface SyncRow {
  owner: string;
  kind: SyncKind;
  ref: string;
  calendarId: string;
  eventId: string;
  todoId: string | null;
  wanted: EventShape;
  seen: EventShape;
  dismissed: boolean;
}

const SYNC_SELECT = `SELECT owner, kind, ref, calendar_id AS calendarId, event_id AS eventId, todo_id AS todoId, wanted, seen,
  dismissed FROM calendar_google_events`;

type RawSync = Omit<SyncRow, "wanted" | "seen" | "dismissed"> & { wanted: string; seen: string; dismissed: number };

const syncOf = (row: RawSync): SyncRow => ({
  ...row, wanted: JSON.parse(row.wanted) as EventShape, seen: JSON.parse(row.seen) as EventShape, dismissed: row.dismissed === 1,
});

export function listSyncRows(db: DatabaseType, owner: string): SyncRow[] {
  return (db.prepare(`${SYNC_SELECT} WHERE owner = ? ORDER BY kind, ref`).all(owner) as RawSync[]).map(syncOf);
}

export function readSyncRow(db: DatabaseType, owner: string, kind: SyncKind, ref: string): SyncRow | undefined {
  const row = db.prepare(`${SYNC_SELECT} WHERE owner = ? AND kind = ? AND ref = ?`).get(owner, kind, ref) as RawSync | undefined;
  return row && syncOf(row);
}

/** The row of one of Hundredfold's own events. */
export function ownRowByEvent(db: DatabaseType, owner: string, calendarId: string, eventId: string): SyncRow | undefined {
  const row = db.prepare(`${SYNC_SELECT} WHERE owner = ? AND calendar_id = ? AND event_id = ? AND kind <> 'link'`)
    .get(owner, calendarId, eventId) as RawSync | undefined;
  return row && syncOf(row);
}

export function saveSyncRow(db: DatabaseType, row: SyncRow): void {
  db.prepare(
    `INSERT INTO calendar_google_events (owner, kind, ref, calendar_id, event_id, todo_id, wanted, seen, dismissed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (owner, kind, ref) DO UPDATE SET calendar_id = excluded.calendar_id, event_id = excluded.event_id,
       todo_id = excluded.todo_id, wanted = excluded.wanted, seen = excluded.seen, dismissed = excluded.dismissed`,
  ).run(row.owner, row.kind, row.ref, row.calendarId, row.eventId, row.todoId, JSON.stringify(row.wanted),
    JSON.stringify(row.seen), Number(row.dismissed));
}

export function deleteSyncRow(db: DatabaseType, row: Pick<SyncRow, "owner" | "kind" | "ref">): void {
  db.prepare("DELETE FROM calendar_google_events WHERE owner = ? AND kind = ? AND ref = ?").run(row.owner, row.kind, row.ref);
}

export const linkRowOf = (db: DatabaseType, owner: string, calendarId: string, eventId: string): SyncRow | undefined =>
  readSyncRow(db, owner, "link", linkRef(calendarId, eventId));

/** Where a Todo's time was taken off its calendar in Google, per Todo, so no block is put back there (FR-064). */
export function removedSlots(db: DatabaseType, owner: string): Map<string, Array<{ start: string; end: string }>> {
  const slots = new Map<string, Array<{ start: string; end: string }>>();
  const rows = db.prepare(`${SYNC_SELECT} WHERE owner = ? AND kind = 'block' AND dismissed = 1`).all(owner) as RawSync[];
  for (const { todoId, seen } of rows.map(syncOf)) {
    if (todoId) slots.set(todoId, [...(slots.get(todoId) ?? []), { start: seen.start, end: seen.end }]);
  }
  return slots;
}

/** Whether this Todo's time is one that only Google may move: a linked event the owner may not change (FR-064). */
export function followsGoogle(db: DatabaseType, todoId: string): boolean {
  return db.prepare(
    `SELECT 1 FROM calendar_google_events l JOIN calendar_external_events e
        ON e.owner = l.owner AND e.linked_todo_id = l.todo_id AND e.editable = 0
      WHERE l.kind = 'link' AND l.dismissed = 0 AND l.todo_id = ?`,
  ).get(todoId) !== undefined;
}
