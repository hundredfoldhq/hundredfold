import type { Database as DatabaseType } from "better-sqlite3";
import { readDateOnly } from "../calendar/precision.js";
import { startName, todoStart } from "../calendar/start-instant.js";
import { localDate } from "../calendar/time.js";
import { initDb } from "../shared/db.js";
import { disarmDispatchSchedule } from "./dispatch-schedule.js";
import { notifyDispatchScheduleChanged } from "./dispatch-schedule-changes.js";
import type { WorkItem } from "./store.js";

/** A Todo's start date: the moment before which nothing starts it.
 *
 *  It sits beside the due date as a plain field (`startAt`, an ISO instant),
 *  but it is not a column on `work_items`: the exact-shape verifier refuses
 *  any drift in an existing table, so an additive table is the only extension
 *  a deployed database survives, and an older build simply ignores it. A row
 *  exists only while a start date is set; clearing one deletes the row.
 *
 *  It gates a first start, not status. The Todo Dispatcher refuses a backlog
 *  Todo whose start date is still ahead (so the Dispatch button and the board
 *  walk hold it), and the board walk shows the date and refuses the start with
 *  the date named. Nothing moves the Todo: it waits in its column, and becomes
 *  startable the moment the date passes. Work already under way is restarted
 *  whatever its start date says (startDateHold). */
export const WORK_ITEM_START_DATES_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS work_item_start_dates (
  work_item_id TEXT PRIMARY KEY REFERENCES work_items(id) ON DELETE CASCADE,
  start_at     TEXT NOT NULL
)`;

export const WORK_ITEM_START_DATES_DDL = `
${WORK_ITEM_START_DATES_TABLE_DDL};
`;

/** The `start_at` select-list term every Todo read carries, so `startAt` is on
 *  the row like `dueAt` rather than a second lookup per Todo. */
export const START_AT_COLUMN_SQL =
  "(SELECT sd.start_at FROM work_item_start_dates sd WHERE sd.work_item_id = work_items.id) AS start_at";

/** Set (an ISO instant) or clear (null) a Todo's start date. */
export function writeWorkItemStartAt(db: DatabaseType, workItemId: string, startAt: string | null): void {
  if (startAt === null) {
    db.prepare("DELETE FROM work_item_start_dates WHERE work_item_id = ?").run(workItemId);
    return;
  }
  db.prepare(
    `INSERT INTO work_item_start_dates (work_item_id, start_at) VALUES (?, ?)
     ON CONFLICT(work_item_id) DO UPDATE SET start_at = excluded.start_at`,
  ).run(workItemId, startAt);
  // A moved date may now be due, so the ticker looks at once.
  notifyDispatchScheduleChanged();
}

/** Boot verification: every row belongs to a live Todo and holds a date. */
export function startDateRowsAreSound(db: DatabaseType, isLiveTodo: (id: string) => boolean): boolean {
  const rows = db.prepare("SELECT work_item_id, start_at FROM work_item_start_dates").all() as Array<{
    work_item_id: string;
    start_at: string;
  }>;
  return rows.every((row) => isLiveTodo(row.work_item_id) && Number.isFinite(Date.parse(row.start_at)));
}

/** A start date after the due date: a Todo that may not start until after it
 *  is due is a contradiction, so the write is refused rather than stored. */
export class TodoDateOrderError extends Error {
  constructor(startAt: string, dueAt: string) {
    super(`startAt (${startAt}) must not be after dueAt (${dueAt})`);
    this.name = "TodoDateOrderError";
  }
}

/** A start date as the store keeps it: an ISO instant, or none. Every writer
 *  comes through here, plugins included, so a value that does not parse is
 *  refused at the write rather than stored for the boot verifier to refuse. */
export function startAtInstant<T extends string | null | undefined>(value: T): T | string {
  if (typeof value !== "string") return value;
  const at = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}/.test(value) || !Number.isFinite(at)) throw new Error("startAt must be an ISO 8601 timestamp or null");
  return new Date(at).toISOString();
}

/** A Todo's two dates as the order rule reads them: the instants, and which of them name a whole day. */
export interface TodoDates {
  startAt: string | null | undefined;
  dueAt: string | null | undefined;
  startDateOnly?: boolean;
  dueDateOnly?: boolean;
}

/** Whether the start falls after the due date. Two times are compared as instants. Where either is a whole day
 *  the two are compared as days, so both may name the same one: a whole day's is the UTC date of its instant, a
 *  time's is the date `zone` reads it as, which is the zone of whoever is writing. */
export function startsAfterDue({ startAt, dueAt, startDateOnly, dueDateOnly }: TodoDates, zone = "UTC"): boolean {
  if (!startAt || !dueAt) return false;
  if (!startDateOnly && !dueDateOnly) return Date.parse(startAt) > Date.parse(dueAt);
  const day = (at: string, dateOnly: boolean | undefined) => localDate(Date.parse(at), dateOnly ? "UTC" : zone);
  return day(startAt, startDateOnly) > day(dueAt, dueDateOnly);
}

export function assertTodoDateOrder(dates: TodoDates, zone?: string): void {
  if (startsAfterDue(dates, zone)) throw new TodoDateOrderError(dates.startAt!, dates.dueAt!);
}

/** The dates an edit leaves: a date it names takes the edit's flag, the other keeps its stored one. */
function editedDates(
  db: DatabaseType,
  current: { id: string; startAt: string | null; dueAt: string | null },
  input: TodoDateEdit,
  startAt: string | null | undefined,
): TodoDates {
  const stored = readDateOnly(db, current.id);
  return {
    startAt: startAt !== undefined ? startAt : current.startAt,
    startDateOnly: startAt !== undefined ? input.startDateOnly : stored.start,
    dueAt: input.dueAt !== undefined ? input.dueAt : current.dueAt,
    dueDateOnly: input.dueAt !== undefined ? input.dueDateOnly : stored.due,
  };
}

type TodoDateEdit = { startAt?: string | null; dueAt?: string | null; startDateOnly?: boolean; dueDateOnly?: boolean };

/** What the metadata pen's start-date half did, for its event and its `updatedFields`. */
export interface StartAtEditResult {
  /** The edit named a start date (a date or null) and it was written. */
  edited: boolean;
  /** The date, as it is named, when clearing it took an armed dispatch with it (the start date is the dispatch's time, so
   *  none is left to fire). */
  disarmed?: string;
}

/** The metadata pen's half for the start date, inside its transaction: refuse
 *  a result whose start is after its due date, then write the start date if the
 *  edit names one. Clearing it disarms a scheduled dispatch in the same
 *  transaction; moving it needs nothing, since the dispatch fires at the date. */
export function applyStartAtEdit(
  db: DatabaseType,
  current: { id: string; startAt: string | null; dueAt: string | null },
  input: TodoDateEdit,
  zone?: () => string,
): StartAtEditResult {
  if (input.startAt === undefined && input.dueAt === undefined) return { edited: false };
  const startAt = startAtInstant(input.startAt);
  assertTodoDateOrder(editedDates(db, current, input, startAt), zone?.());
  if (startAt === undefined) return { edited: false };
  writeWorkItemStartAt(db, current.id, startAt);
  const named = startDateName(current);
  const disarmed = startAt === null && named !== null && disarmDispatchSchedule(db, current.id);
  return { edited: true, ...(disarmed ? { disarmed: named } : {}) };
}

/** A Todo's start date as the hold and the board walk name it, or null without one. */
export function startDateName(item: Pick<WorkItem, "id" | "startAt">): string | null {
  return item.startAt && startName({ startAt: item.startAt, dateOnly: readDateOnly(initDb(), item.id).start });
}

/** Why a Todo may not be started yet, or undefined once its start date has
 *  begun (or it has none): a whole day begins at its midnight on the Todo's
 *  calendar (`todoStart`). Only a first start is held: a Todo out of
 *  `backlog` is already under way (a delegation or a wake may have begun it
 *  before the date was set), and refusing its restart after a rate limit would
 *  strand it `executing` with nothing running once the resume sweep gives up. */
export function startDateHold(item: Pick<WorkItem, "id" | "startAt"> & { status: string; humanAssignee?: string | null }, now: number): string | undefined {
  if (!item.startAt || item.status !== "backlog") return undefined;
  const start = todoStart(initDb(), item);
  const at = start ? Date.parse(start.at) : Number.NaN;
  if (!Number.isFinite(at) || at <= now) return undefined;
  return `Todo ${item.id} has a start date of ${startDateName(item)} and is not started before it; clear or move the start date to start it sooner`;
}
