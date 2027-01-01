import type { Database as DatabaseType } from "better-sqlite3";
import type { WorkItem } from "../work-items/store.js";
import { entryTimeZone, resolveCalendarOwner, type CalendarCaller } from "./caller.js";
import { hearerOf, sessionOf } from "./request.js";
import { readsEndOf } from "./orders/readers.js";
import type { Visibility } from "./privacy/readable.js";
import type { Refusal, ScheduleWriteContext } from "./schedule-patch.js";
import type { CalendarConfigSource } from "./store.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/**
 * Changing when a Todo is worked on changes the calendar it is on, so a session needs that calendar open to it, or to
 * be at work on that one Todo (plan call C36). A Todo nobody gave a calendar to is on no one's in particular.
 */
function refuseOnCalendar(db: DatabaseType, caller: CalendarCaller, item: WorkItem): Refusal | undefined {
  const fields = readScheduleFields(db, item.id);
  if (caller.kind === "person" || (!fields.owner && !item.humanAssignee)) return undefined;
  if (caller.calendars.opensTodo(item, scheduleOwnerOf(fields, item))) return undefined;
  return { ok: false, status: 403, code: "calendar_owner_forbidden", error: "That Todo is on a calendar you may not use" };
}

/** How a caller of the calendar's own routes may write a Todo's scheduling fields. */
export function scheduleWriteFor(
  db: DatabaseType, config: CalendarConfigSource, caller: CalendarCaller, expectedVersion: number, visibility: Visibility,
): ScheduleWriteContext {
  return {
    expectedVersion,
    actor: caller.actor,
    sessionId: sessionOf(caller),
    hearer: hearerOf(caller),
    person: caller.kind === "person",
    zone: (owner) => entryTimeZone(db, config, caller, owner),
    // The operator can put a Todo on anyone's calendar, as they can already name its person.
    mayChooseOwner: (owner) => (caller.kind === "person" && caller.operator) || resolveCalendarOwner(caller, owner).ok,
    self: caller.kind === "person" ? caller.slot : undefined,
    refuse: (item) => refuseOnCalendar(db, caller, item),
    readsEnd: readsEndOf(db, caller, visibility),
  };
}
