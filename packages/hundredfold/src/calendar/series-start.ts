import type { Database as DatabaseType } from "better-sqlite3";
import {
  armDispatchSchedule, armedDispatchOf, disarmDispatchSchedule, notifyDispatchScheduleChanged,
} from "../work-items/dispatch-schedule.js";
import { writeWorkItemStartAt } from "../work-items/start-date.js";
import { appendWorkItemEvent, getWorkItem, listWorkItemEvents, updateWorkItem, type WorkItem } from "../work-items/store.js";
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
  const events = listWorkItemEvents(todoId);
  // A start dropped by a close that was undone was never cancelled.
  const undone = new Set(events.map((event) => event.detail?.undoes));
  return events.some((event) =>
    event.kind === "dispatch_schedule_fired" || event.kind === "dispatch_schedule_failed"
    // What the series itself said when a change left a start out (`leaveOpen`) decides nothing: a later change may still arm it.
    || (event.kind === "dispatch_schedule_skipped" && event.detail?.afterChange !== true)
    || (event.kind === "dispatch_schedule_cancelled" && event.actor !== armer && !undone.has(event.id)));
}

/**
 * A change to a repeat starts nothing at that moment: a Todo whose start has gone by, or whose day has begun, stays open with no
 * start, and says so once on its activity. A person can press Dispatch.
 */
export function leaveOpen(todoId: string, armer: string, at: string): void {
  const said = listWorkItemEvents(todoId).some((event) =>
    event.kind === "dispatch_schedule_skipped" && event.detail?.afterChange === true && event.detail?.at === at);
  if (said) return;
  appendWorkItemEvent({
    workItemId: todoId, kind: "dispatch_schedule_skipped", actor: armer, versionEffect: "companion",
    detail: {
      at, by: armer, afterChange: true,
      reason: "its start had already come when the repeating Todo was changed, so nobody is started now; press Dispatch to start it",
    },
  });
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

export interface SeriesChange {
  before: Series;
  after: Series;
  zone: () => string;
  now: number;
  /**
   * Gives a Todo's time back to its own, or takes it, as the switch turns on or off: its scheduling fields and unpinned blocks follow
   * what the series gives (series.ts). True when it changed any. Only while they are still what the series gave.
   */
  schedule: (item: WorkItem, periodStart: string) => boolean;
}

type Outcome = "armed" | "disarmed" | "left";

/** The start date and the employee of one Todo, which move with the series only while they are still what the series gave it. Whether either moved. */
function followSeries(db: DatabaseType, { before, after, zone }: SeriesChange, item: WorkItem, periodStart: string): boolean {
  let changed = false;
  const was = occurrenceStart(before, zone(), periodStart);
  const next = occurrenceStart(after, zone(), periodStart);
  const current: OccurrenceStart = { startAt: item.startAt ?? null, dateOnly: readDateOnly(db, item.id).start };
  // Only a start date the series itself gave moves with it.
  if (sameStart(current, was) && !sameStart(current, next)) {
    writeWorkItemStartAt(db, item.id, next.startAt);
    writeDateOnly(db, item.id, "start", next.dateOnly);
    changed = true;
  }
  // Nor does an employee somebody changed by hand.
  if ((item.assignee ?? null) === (before.template.assignee ?? null) && item.assignee !== after.template.assignee) {
    updateWorkItem(item.id, { assignee: after.template.assignee ?? null }, seriesArmer(after.id));
    changed = true;
  }
  return changed;
}

/** Whether the series is to leave this Todo alone: it is not open, or somebody else has said what happens to its start. */
function notTheSeriesToChange(item: WorkItem | undefined, armed: ReturnType<typeof armedDispatchOf>, armer: string): boolean {
  if (!item || item.status !== "backlog") return true;
  return armed !== undefined && armed.armedBy !== armer;
}

/** Take back the arm the series set on a Todo, if it set one. */
function takeBack(db: DatabaseType, todoId: string, armer: string, armed: ReturnType<typeof armedDispatchOf>, why: string): Outcome {
  if (!armed) return "left";
  disarm(db, todoId, armer, why);
  return "disarmed";
}

/** A Todo the series is to start: its start date and employee follow the change, and it is armed if its start is still to come. */
function armFollowing(db: DatabaseType, change: SeriesChange, item: WorkItem, armed: ReturnType<typeof armedDispatchOf>, periodStart: string): Outcome {
  const armer = seriesArmer(change.after.id);
  const moved = followSeries(db, change, item, periodStart);
  const at = getWorkItem(item.id)?.startAt;
  if ((!moved && armed !== undefined) || !at) return "left";
  if (Date.parse(at) > change.now) {
    armOccurrence(db, change.after.id, item.id, at, change.now);
    return "armed";
  }
  // Its start has come: nobody is started by a change.
  leaveOpen(item.id, armer, at);
  return takeBack(db, item.id, armer, armed, "its start had already come when the repeating Todo was changed");
}

/** One Todo of the series, followed to the change: armed, taken back, or left as somebody else decided it. */
function rearmOne(db: DatabaseType, change: SeriesChange, wanted: boolean, { todoId, periodStart }: { todoId: string; periodStart: string }): Outcome {
  const armer = seriesArmer(change.after.id);
  const item = getWorkItem(todoId);
  const armed = armedDispatchOf(db, todoId);
  if (!item || notTheSeriesToChange(item, armed, armer)) return "left";
  const decided = startIsDecided(todoId, armer);
  // The switch turning off gives a Todo its time back whatever became of its start; turning on takes it only from one not decided.
  if (startsEmployee(change.before.template) !== startsEmployee(change.after.template) && (!wanted || !decided)) change.schedule(item, periodStart);
  if (decided) return "left";
  return wanted ? armFollowing(db, change, item, armed, periodStart) : takeBack(db, todoId, armer, armed, "the repeating Todo no longer starts it");
}

/**
 * A series was changed (its time, its employee, the switch, pausing it): the Todos it has made that have not been started
 * follow it, and one that was started is left as it is. Three things stay with the people who set them: an arm set by hand, a
 * start somebody cancelled, and a start date or employee on a Todo that is no longer what the series gave it.
 *
 * `occurrences` are the series' open Todos with their periods, `zone` is the calendar's, asked only when a start date is worked out.
 */
export function rearmOccurrences(
  db: DatabaseType, change: SeriesChange, occurrences: ReadonlyArray<{ todoId: string; periodStart: string }>,
): Rearmed {
  const { after } = change;
  const wanted = startsEmployee(after.template) && !after.paused && after.endedAt === null;
  const result: Rearmed = { armed: 0, disarmed: 0 };
  for (const occurrence of occurrences) {
    const outcome = rearmOne(db, change, wanted, occurrence);
    if (outcome === "armed") result.armed++;
    if (outcome === "disarmed") result.disarmed++;
  }
  if (result.disarmed > 0) notifyDispatchScheduleChanged();
  return result;
}
