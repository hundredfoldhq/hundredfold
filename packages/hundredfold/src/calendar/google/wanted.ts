import type { Database as DatabaseType } from "better-sqlite3";
import { memberIdOf } from "../../work-items/member-identity.js";
import { doneAhead } from "../done-ahead.js";
import { personSlots, Visibility } from "../privacy/readable.js";
import { addDays, DAY_MS, MINUTE_MS } from "../time.js";
import { CALENDAR_OF_TODO_SQL } from "../todo-schedule.js";
import type { SyncKind } from "./events-store.js";
import type { EventShape } from "./shape.js";

/**
 * What Hundredfold's own calendar in Google should hold for one owner: work blocks, fixed-time Todos and deadlines
 * of open Todos (FR-061), without the blocks done before they began, which hold no time. Everything here is read from the tables, so the same answer is given until one of them
 * changes. A fixed-time Todo linked to an external event is already in the user's calendar and is not written again.
 */

export const HIDDEN_TITLE = "Busy (Hundredfold)";
/** How far back events are written, and read. Older ones are left as they are. */
export const LOOK_BACK_MS = 7 * DAY_MS;
const DEADLINE_MIN = 15;

export type OwnKind = Exclude<SyncKind, "link">;

export interface Wanted {
  kind: OwnKind;
  ref: string;
  todoId: string;
  shape: EventShape;
  /** A deadline blocks nobody's booking (FR-062). */
  busy: boolean;
  version: number;
}

export const wantedKey = (kind: SyncKind, ref: string): string => `${kind}\n${ref}`;

export interface WantedQuery {
  db: DatabaseType;
  owner: string;
  hideTitles: boolean;
  now: number;
}

/** A Todo's title as the event shows it. One its calendar's owner may not read is hidden like all of them (FR-073). */
function titler({ db, owner, hideTitles }: WantedQuery): (todoId: string, title: string) => string {
  const visibility = new Visibility(db, () => ({ kind: "person", slots: personSlots(db, memberIdOf(owner)) }));
  return (todoId, title) => (hideTitles || !visibility.canReadTodo(todoId) ? HIDDEN_TITLE : title);
}

const BLOCKS_SQL = `
  SELECT b.id AS ref, b.todo_id AS todoId, b."start" AS start, b."end" AS "end", b.version AS version, w.title AS title
    FROM calendar_work_blocks b JOIN work_items w ON w.id = b.todo_id
   WHERE b.owner = @owner AND b.source <> 'fixed' AND b."end" >= @since AND w.status NOT IN ('done', 'cancelled')`;

const FIXED_SQL = `
  SELECT work_items.id AS todoId, work_items.title AS title, work_items.version AS version,
         ts.fixed_start AS start, ts.fixed_duration_min AS durationMin
    FROM work_items JOIN todo_schedule ts ON ts.todo_id = work_items.id
   WHERE work_items.status NOT IN ('done', 'cancelled') AND ${CALENDAR_OF_TODO_SQL} = @owner
     AND ts.fixed_start IS NOT NULL
     AND work_items.id NOT IN (SELECT todo_id FROM calendar_google_events
                                WHERE kind = 'link' AND dismissed = 0 AND todo_id IS NOT NULL)`;

const DEADLINES_SQL = `
  SELECT work_items.id AS todoId, work_items.title AS title, work_items.version AS version, work_items.due_at AS dueAt,
         EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = work_items.id AND p.field = 'due') AS dateOnly
    FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
   WHERE work_items.status NOT IN ('done', 'cancelled') AND ${CALENDAR_OF_TODO_SQL} = @owner
     AND work_items.due_at >= @since`;

interface Row { todoId: string; title: string; version: number }

function blocks(query: WantedQuery, since: string): Wanted[] {
  const title = titler(query);
  const rows = query.db.prepare(BLOCKS_SQL).all({ owner: query.owner, since }) as Array<Row & { ref: string; start: string; end: string }>;
  const free = new Set(doneAhead(query.db, query.owner, query.now).map(({ id }) => id));
  return rows.filter((row) => !free.has(row.ref)).map((row) => ({
    kind: "block", ref: row.ref, todoId: row.todoId, busy: true, version: row.version,
    shape: { title: title(row.todoId, row.title), start: row.start, end: row.end, allDay: false },
  }));
}

function fixed(query: WantedQuery, since: string): Wanted[] {
  const title = titler(query);
  const rows = query.db.prepare(FIXED_SQL).all({ owner: query.owner }) as Array<Row & { start: string; durationMin: number }>;
  return rows.flatMap((row) => {
    const end = new Date(Date.parse(row.start) + row.durationMin * MINUTE_MS).toISOString();
    if (end < since) return [];
    const shape = { title: title(row.todoId, row.title), start: row.start, end, allDay: false };
    return [{ kind: "fixed" as const, ref: row.todoId, todoId: row.todoId, busy: true, version: row.version, shape }];
  });
}

/** A whole day's deadline is an all-day event; a timed one starts at the deadline. */
function deadlineTimes(dueAt: string, dateOnly: boolean): Omit<EventShape, "title"> {
  if (dateOnly) {
    const day = dueAt.slice(0, 10);
    return { start: day, end: addDays(day, 1), allDay: true };
  }
  return { start: dueAt, end: new Date(Date.parse(dueAt) + DEADLINE_MIN * MINUTE_MS).toISOString(), allDay: false };
}

function deadlines(query: WantedQuery, since: string): Wanted[] {
  const title = titler(query);
  const rows = query.db.prepare(DEADLINES_SQL).all({ owner: query.owner, since }) as Array<Row & { dueAt: string; dateOnly: number }>;
  return rows.map((row) => {
    const shown = title(row.todoId, row.title);
    const times = deadlineTimes(row.dueAt, row.dateOnly === 1);
    const shape = { title: shown === HIDDEN_TITLE ? shown : `Deadline: ${shown}`, ...times };
    return { kind: "deadline", ref: row.todoId, todoId: row.todoId, busy: false, version: row.version, shape };
  });
}

export function wantedEvents(query: WantedQuery): Map<string, Wanted> {
  const since = new Date(query.now - LOOK_BACK_MS).toISOString();
  const all = [...blocks(query, since), ...fixed(query, since), ...deadlines(query, since)];
  return new Map(all.map((event) => [wantedKey(event.kind, event.ref), event]));
}
