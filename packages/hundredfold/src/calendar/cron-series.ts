import type { Database as DatabaseType } from "better-sqlite3";
import { armedDispatchOf } from "../work-items/dispatch-schedule.js";
import type { CalendarCaller } from "./caller.js";
import { mayReadCalendar } from "./planned.js";
import { isPrivateBoard } from "./privacy/private-board.js";
import type { Visibility } from "./privacy/readable.js";
import { ownerStanding } from "./series-access.js";
import { nextPeriodStart } from "./series-rule.js";
import { occurrenceStart, seriesOfArm, startsEmployee } from "./series-start.js";
import { listStartingSeries, type Series } from "./series.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { localDate, startOfDay } from "./time.js";

/**
 * The repeating Todos that start an employee, for the Cron page (call C90). Cron jobs and repeating Todos stay two engines;
 * this is only a list of both in one place. It is a new window onto boards that may be private, so what it lists is what its
 * reader may read and nothing more, by every route and tool that returns the cron list:
 *
 *  - the calendar it is on is the reader's to use (a person's own; for an agent's session, the calendars its requester and its
 *    employee open to it), and the board it makes Todos on is the reader's to read, as a Todo's page tells it of the repeat
 *    that made it (`repeat-line.ts`);
 *  - an agent's session is told of no series on a private board at all. Reading one marks the session as having read that
 *    board (call C84), and a list of every job is not a read that should do that.
 */

export interface CronSeriesRow {
  id: string;
  title: string;
  /** The calendar it is on, which opens it. */
  owner: string;
  /** The employee it starts on each Todo. */
  employee: string;
  board: string;
  rule: Series["rule"];
  /** `HH:MM` in the calendar's zone, or null when each starts as its day begins. */
  fixedTime: string | null;
  paused: boolean;
  /** The next start, an instant: an armed Todo's, else the start of the next period. Null while paused or over. */
  nextAt: string | null;
}

/** Whether this reader may be told of the series: of its calendar, and of its board. */
export function mayReadSeries(db: DatabaseType, caller: CalendarCaller, visibility: Visibility, series: Pick<Series, "owner" | "board">): boolean {
  if (!mayReadCalendar(db, caller, series.owner) || !visibility.canReadBoard(series.board)) return false;
  if (caller.kind === "session") return !isPrivateBoard(db, series.board);
  return caller.operator || ownerStanding(db, series.owner, series.board) !== "none";
}

/** The next time the series starts: what is armed for it already, else when its next period begins. */
function nextStart(db: DatabaseType, config: CalendarConfigSource, series: Series, now: number): string | null {
  if (series.paused || series.endedAt !== null) return null;
  const armed = (db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL").pluck().all(series.id) as string[])
    .flatMap((todoId) => {
      const arm = armedDispatchOf(db, todoId);
      return arm && seriesOfArm(arm.armedBy) === series.id ? [arm.at] : [];
    })
    .sort();
  if (armed[0] !== undefined) return armed[0];
  const zone = ownerTimeZone(db, series.owner, config);
  const date = nextPeriodStart(series.rule, series.startsOn, localDate(now, zone));
  if (date === undefined || (series.endsOn !== null && date > series.endsOn)) return null;
  const start = occurrenceStart(series, zone, date);
  return start.startAt === null ? null : start.dateOnly ? new Date(startOfDay(date, zone)).toISOString() : start.startAt;
}

/** The series the reader may read that start their employee, the soonest first. */
export function cronSeries(db: DatabaseType, config: CalendarConfigSource, caller: CalendarCaller, visibility: Visibility, now: number): CronSeriesRow[] {
  return listStartingSeries(db)
    .filter((series) => startsEmployee(series.template) && mayReadSeries(db, caller, visibility, series))
    .map((series): CronSeriesRow => ({
      id: series.id, title: series.template.title, owner: series.owner, employee: series.template.assignee!, board: series.board,
      rule: series.rule, fixedTime: series.fixedTime, paused: series.paused, nextAt: nextStart(db, config, series, now),
    }))
    .sort((one, other) => (one.nextAt ?? "\uffff").localeCompare(other.nextAt ?? "\uffff") || one.id.localeCompare(other.id));
}
