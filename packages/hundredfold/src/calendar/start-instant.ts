import type { Database as DatabaseType } from "better-sqlite3";
import type { WorkItem } from "../work-items/store.js";
import { readDateOnly } from "./precision.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { startOfDay } from "./time.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/**
 * When a Todo's start date begins (call C43). A time begins at its instant. A whole day begins at 00:00 of that day
 * in the zone of the calendar the Todo is on, as the placer reads it, whatever instant the day is stored at. The hold
 * on starting a Todo and the dispatch armed on it both ask here, so they agree. It is worked out, never stored: a new
 * day, zone or calendar moves it.
 */

/** The host's zone until the repair service, which holds the live config, hands the instance's over. */
let config = (): CalendarConfigSource => ({});

export function readZoneConfig(read: () => CalendarConfigSource): void {
  config = read;
}

/** The config the zone is read from, for a caller with no config of its own. */
export const zoneConfig = (): CalendarConfigSource => config();

/** When a start date begins, from its parts. `owner` is whose calendar the Todo is on. */
export function startInstant(db: DatabaseType, start: { startAt: string; dateOnly: boolean; owner: string }): string {
  if (!start.dateOnly) return start.startAt;
  return new Date(startOfDay(start.startAt.slice(0, 10), ownerTimeZone(db, start.owner, config()))).toISOString();
}

/** A start date as a reader is told it: its instant, or for a whole day the day, which is the same in every zone. */
export const startName = (start: { startAt: string; dateOnly: boolean }): string => (start.dateOnly ? start.startAt.slice(0, 10) : start.startAt);

type CalendarTodo = Pick<WorkItem, "id"> & { humanAssignee?: string | null };

/** When `startAt`, as a whole day, begins for this Todo. */
export function wholeDayStart(db: DatabaseType, item: CalendarTodo, startAt: string): string {
  const owner = scheduleOwnerOf(readScheduleFields(db, item.id), { humanAssignee: item.humanAssignee ?? null });
  return startInstant(db, { startAt, dateOnly: true, owner });
}

/** When the Todo's own start date begins, and whether it is a whole day; undefined without one. */
export function todoStart(db: DatabaseType, item: CalendarTodo & Pick<WorkItem, "startAt">): { at: string; dateOnly: boolean } | undefined {
  if (!item.startAt) return undefined;
  const dateOnly = readDateOnly(db, item.id).start;
  return { at: dateOnly ? wholeDayStart(db, item, item.startAt) : item.startAt, dateOnly };
}
