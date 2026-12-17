import type { Database as DatabaseType } from "better-sqlite3";
import {
  armDispatchSchedule, armedDispatchOf, disarmDispatchSchedule, notifyDispatchScheduleChanged,
} from "../work-items/dispatch-schedule.js";
import { writeWorkItemStartAt } from "../work-items/start-date.js";
import { appendWorkItemEvent, getWorkItem, listWorkItemEvents, updateWorkItem } from "../work-items/store.js";
import { readDateOnly, writeDateOnly } from "./precision.js";
import type { Series, SeriesTemplate } from "./series.js";
import { zonedInstant } from "./time.js";

/**
 * A repeating Todo that starts its employee (call C89). Each Todo it makes is armed with the dispatch-for-later that
 * exists, so there is no second timer: the series says only when each one is due and who armed it.
 *
 * The arm names the series (`series:<id>`), which is how a dispatch somebody set by hand on one occurrence stays theirs: a
 * change to the series re-arms only the arms that are its own, and a start someone cancelled by hand is not brought back.
 */

const ARM = /^series:(.+)$/;

/** What the arm of a series' dispatch is called, as `armed_by` keeps it. */
export const seriesArmer = (seriesId: string): string => `series:${seriesId}`;

/** The series an arm names, or undefined for an arm somebody set by hand. */
export const seriesOfArm = (armedBy: string): string | undefined => ARM.exec(armedBy)?.[1];

/** Whether a template asks for its employee to be started: the switch is on and there is somebody to start. */
export const startsEmployee = (template: Pick<SeriesTemplate, "autoStart" | "assignee">): boolean =>
  template.autoStart === true && !!template.assignee;

/** A whole day as a Todo's dates keep it (precision.ts). */
const wholeDay = (date: string): string => `${date}T00:00:00.000Z`;

export interface OccurrenceStart {
  startAt: string | null;
  /** `startAt` names a whole day, which begins at 00:00 in the calendar's zone (call C43). */
  dateOnly: boolean;
}

/**
 * The start date an occurrence of this series is made with for the period that begins on `date`: its set time, or the whole
 * day. A repeat that starts nobody keeps no start date at a set time, which is a block's own time and not a start.
 */
export function occurrenceStart(series: Pick<Series, "fixedTime" | "template">, zone: string, date: string): OccurrenceStart {
  if (series.fixedTime === null) return { startAt: wholeDay(date), dateOnly: true };
  if (!startsEmployee(series.template)) return { startAt: null, dateOnly: false };
  return { startAt: new Date(zonedInstant(date, series.fixedTime, zone)).toISOString(), dateOnly: false };
}

const sameStart = (one: OccurrenceStart, other: OccurrenceStart): boolean => one.startAt === other.startAt && one.dateOnly === other.dateOnly;

/** Arm a Todo the series has just made. Its start date is already what the series says (`occurrenceStart`). */
export function armOccurrence(db: DatabaseType, seriesId: string, todoId: string, at: string, now: number): void {
  const armer = seriesArmer(seriesId);
  armDispatchSchedule(db, todoId, armer, null, new Date(now));
  appendWorkItemEvent({
    workItemId: todoId, kind: "dispatch_scheduled", actor: armer, detail: { at, by: armer }, versionEffect: "companion",
  });
  notifyDispatchScheduleChanged();
}

/** Whether something other than the series has said what happens to this Todo's start: a hand-set dispatch, a hand-cancelled one, or a start that was tried. */
function startIsDecided(todoId: string, armer: string): boolean {
  return listWorkItemEvents(todoId).some((event) =>
    event.kind === "dispatch_schedule_fired" || event.kind === "dispatch_schedule_failed" || event.kind === "dispatch_schedule_skipped"
    || (event.kind === "dispatch_schedule_cancelled" && event.actor !== armer));
}

function disarm(db: DatabaseType, todoId: string, armer: string, reason: string): void {
  const armed = armedDispatchOf(db, todoId);
  if (!armed || !disarmDispatchSchedule(db, todoId)) return;
  appendWorkItemEvent({
    workItemId: todoId, kind: "dispatch_schedule_cancelled", actor: armer, detail: { at: armed.named, by: armed.armedBy, reason }, versionEffect: "companion",
  });
}

export interface Rearmed {
  armed: number;
  disarmed: number;
}

/**
 * A series was changed (its time, its employee, the switch, pausing it): the Todos it has made that have not been started
 * follow it, and one that was started is left as it is. Three things stay with the people who set them: an arm set by hand, a
 * start somebody cancelled, and a start date or employee on a Todo that is no longer what the series gave it.
 *
 * `occurrences` are the series' open Todos with their periods, `zone` is the calendar's, asked only when a start date is worked out.
 */
export function rearmOccurrences(
  db: DatabaseType, before: Series, after: Series, zone: () => string, occurrences: ReadonlyArray<{ todoId: string; periodStart: string }>, now: number,
): Rearmed {
  const armer = seriesArmer(after.id);
  const wanted = startsEmployee(after.template) && !after.paused && after.endedAt === null;
  const result: Rearmed = { armed: 0, disarmed: 0 };
  for (const { todoId, periodStart } of occurrences) {
    const item = getWorkItem(todoId);
    if (!item || item.status !== "backlog") continue;
    const armed = armedDispatchOf(db, todoId);
    if (armed && armed.armedBy !== armer) continue;
    if (startIsDecided(todoId, armer)) continue;
    if (!wanted) {
      if (armed) { disarm(db, todoId, armer, "the repeating Todo no longer starts it"); result.disarmed++; }
      continue;
    }
    const was = occurrenceStart(before, zone(), periodStart);
    const next = occurrenceStart(after, zone(), periodStart);
    const current: OccurrenceStart = { startAt: item.startAt ?? null, dateOnly: readDateOnly(db, todoId).start };
    let changed = armed === undefined;
    // Only a start date the series itself gave moves with it.
    if (sameStart(current, was) && !sameStart(current, next)) {
      writeWorkItemStartAt(db, todoId, next.startAt);
      writeDateOnly(db, todoId, "start", next.dateOnly);
      changed = true;
    }
    // Nor does an employee somebody changed by hand.
    if ((item.assignee ?? null) === (before.template.assignee ?? null) && item.assignee !== after.template.assignee) {
      updateWorkItem(todoId, { assignee: after.template.assignee ?? null }, armer);
      changed = true;
    }
    const at = getWorkItem(todoId)?.startAt;
    if (!changed || !at) continue;
    armOccurrence(db, after.id, todoId, at, now);
    result.armed++;
  }
  if (result.disarmed > 0) notifyDispatchScheduleChanged();
  return result;
}
