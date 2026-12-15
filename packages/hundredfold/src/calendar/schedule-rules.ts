import type { Database as DatabaseType } from "better-sqlite3";
import type { ScheduleRow } from "./placement-store.js";
import { CalendarError } from "./request.js";
import { readCalendarOwner } from "./store.js";

/** What holds whenever a calendar's schedule is written or taken away, by a person or by undoing a change. */

export function refuseTakenName(db: DatabaseType, { owner, name, id }: ScheduleRow): void {
  const taken = db.prepare("SELECT 1 FROM calendar_schedules WHERE owner = ? AND name = ? AND id <> ?").get(owner, name, id);
  if (taken) throw new CalendarError(409, "calendar_schedule_name_taken", "That calendar already has a schedule of this name");
}

export function refuseUsedSchedule(db: DatabaseType, schedule: ScheduleRow): void {
  if (readCalendarOwner(db, schedule.owner)?.defaultScheduleId === schedule.id) {
    throw new CalendarError(409, "calendar_schedule_default", "That is the calendar's default schedule: choose another default first");
  }
  const users = db.prepare(
    `SELECT COUNT(*) FROM todo_schedule ts JOIN work_items w ON w.id = ts.todo_id
      WHERE ts.schedule_id = ? AND w.status NOT IN ('done', 'cancelled')`,
  ).pluck().get(schedule.id) as number;
  if (users > 0) throw new CalendarError(409, "calendar_schedule_in_use", `Open Todos use that schedule (${users})`);
}
