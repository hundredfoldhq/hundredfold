import type { Database as DatabaseType } from "better-sqlite3";
import { mayReadCalendar } from "./planned.js";
import type { CalendarCaller } from "./caller.js";
import type { Visibility } from "./privacy/readable.js";
import { DEFAULT_FLEX_MIN } from "./preferred-time.js";
import { ownerStanding } from "./series-access.js";
import { readSeries, type Series } from "./series.js";

/**
 * The repeating Todo a Todo was made by, for the Todo's page (plan call C64): that it repeats, how, and which repeat. Told
 * only to a reader of the repeat's calendar and of its board, as the calendar's own list of repeats is: anyone else is told
 * nothing, which is also what a Todo that no repeat made is told.
 */

export interface RepeatOf {
  seriesId: string;
  /** What the repeat is called: its Todos' title, which the Todo's title bar names it by. */
  title: string;
  /** The calendar the repeat is on, which opens it. */
  owner: string;
  rule: Series["rule"];
  /** `HH:MM` in the owner's zone, or null for a repeat the calendar places. */
  fixedTime: string | null;
  /** `HH:MM`: each Todo is aimed at it and may move by `preferredFlexMin`. Never with a fixed time. */
  preferredTime: string | null;
  preferredFlexMin: number | null;
  paused: boolean;
  endsOn: string | null;
}

export function repeatOf(db: DatabaseType, caller: CalendarCaller, visibility: Visibility, seriesId: string | null): RepeatOf | null {
  if (seriesId === null) return null;
  const series = readSeries(db, seriesId);
  if (!series || series.endedAt !== null || !mayReadCalendar(db, caller, series.owner)) return null;
  const readsBoard = visibility.canReadBoard(series.board)
    && (visibility.reader.kind !== "person" || ownerStanding(db, series.owner, series.board) !== "none");
  if (!readsBoard) return null;
  return { seriesId: series.id, title: series.template.title, owner: series.owner, rule: series.rule, fixedTime: series.fixedTime, ...preferredOf(series), paused: series.paused, endsOn: series.endsOn };
}

/** The preferred time a repeat gives each Todo, and how far it may move; both null for a repeat with none. */
function preferredOf({ template }: Series): Pick<RepeatOf, "preferredTime" | "preferredFlexMin"> {
  if (!template.preferredTime) return { preferredTime: null, preferredFlexMin: null };
  return { preferredTime: template.preferredTime, preferredFlexMin: template.preferredFlexMin ?? DEFAULT_FLEX_MIN };
}
