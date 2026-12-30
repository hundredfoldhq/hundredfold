import type { Database as DatabaseType } from "better-sqlite3";
import type { CalendarConfigSource } from "./store.js";

/**
 * Bring over (spec 013, call C80): what the plan holds, and what it says to the person before anything moves.
 *
 * A plan is worked out once, from what is stored now, and the move applies exactly that (`bring-over-apply.ts`). The
 * preview is made from the same plan, so the two cannot differ, and its fingerprint is the plan's, so a move that finds a
 * different plan than the one the person saw moves nothing.
 */

export interface BringOverContext {
  db: DatabaseType;
  /** The instance home, where the calendar files and the token files are. */
  home: string;
  config: CalendarConfigSource;
}

/** One busy block going across, with the places and the words it takes. */
export interface BusyStep {
  id: string;
  start: string;
  end: string;
  /** Fields of this block whose plain text becomes a private word: `title`, `note`. */
  words: Array<"title" | "note">;
  /** Words already private on it, which keep their boards and gain the personal board's. */
  held: string[];
}

export interface OverrideStep {
  date: string;
  /** Whether its reason is words, to become a private word. */
  reason: boolean;
  /** Whether it already has private words, which are re-keyed. */
  held: boolean;
}

export interface ScheduleMove { id: string; name: string; as: string; zoned: boolean }
/** A schedule that is not moved: what names it is pointed at the same-named one on `@operator`'s calendar, or at its default if none. */
export interface ScheduleMerge { id: string; name: string }

export type ConnectionStep =
  | { kind: "none" }
  /** Moved with its token file; `@operator` had no Google account connected. */
  | { kind: "move"; account: string; token: boolean; events: number; synced: number }
  /** `@operator` has its own: the other is disconnected in the usual way. */
  | { kind: "drop"; account: string; token: boolean; events: number; synced: number; sameAccount: boolean };

export type FileStep =
  | { kind: "none" }
  /** `calendar/operator.md` is still as shipped: the other's text takes its place. */
  | { kind: "replace"; hash: string }
  /** `calendar/operator.md` was edited: it stays, and the other's text is shown beside it. */
  | { kind: "left"; hash: string }
  /** `calendar/operator.md` already says what the other's does (it was carried, and the old file could not be put aside): only that is left to do. */
  | { kind: "aside"; hash: string };

export interface TargetStep {
  /** `@operator`'s calendar is off or was never turned on: it is turned on. */
  turnOn: boolean;
  /** The zone it takes, when it had none. */
  zone: string | null;
  /** The default schedule it takes, when it had none: a moved one by id, or one not moved by the name of the schedule it is pointed at. */
  defaultSchedule: string | null;
  defaultNamed: string | null;
}

export interface Plan {
  from: string;
  to: string;
  /** The department slug of `@operator`'s personal board, under which the words go. */
  board: string | null;
  zones: { from: string; to: string };
  /** The other calendar is on: so it is closed even when nothing is left to carry. */
  fromOn: boolean;
  target: TargetStep;
  busy: BusyStep[];
  overrides: { moved: OverrideStep[]; left: string[] };
  schedules: { moved: ScheduleMove[]; merged: ScheduleMerge[] };
  blocks: string[];
  series: string[];
  deadlineStates: number;
  causes: { dropped: number; followed: number };
  connection: ConnectionStep;
  file: FileStep;
}

export interface Left { what: string; why: string }

/** What the person is told, which is what will be done. Never a word that was typed. */
export interface Preview {
  fingerprint: string;
  from: string;
  /** What moves, by table. */
  moves: Record<string, number>;
  /** Rows that go, being the calendar's own to write again. */
  deleted: Record<string, number>;
  /** What stays where it is, and why. */
  left: Left[];
  /** What others will be able to read afterwards: the names of working hours, and the calendar file. */
  named: { schedules: string[]; file?: { text: string; replaces: boolean } };
  /** Typed words that become private words, shown to everybody but their owner as "Busy". */
  privateWords: number;
  zones: { from: string; to: string; differ: boolean };
  /** Where the zones differ: what keeps its clock time and so lands on another moment. */
  keepsClockTime: { workHours: string[]; changedDays: number; repeats: number };
  /** `@operator`'s calendar is turned on by this. */
  turnsOnOperator: boolean;
  /** Nothing is carried: the calendar is only closed, and what keeps it on stays where it is. */
  closesOnly: boolean;
  /** Reasons on blocks that move, which a block's one sentence of the calendar's own replaces and does not keep. */
  replacedReasons: number;
  /** The Operator's calendar, if turned on, takes this calendar's zone; false when it keeps one of its own. */
  takesZone: boolean;
}

/** `calendar_*` tables and what Bring over does to each (spec section 2). A test lists the schema and fails for a table that is not here. */
export type TableRule = "moved" | "follows" | "kept" | "deleted" | "never" | "adjusted";

export const TABLE_RULES: Readonly<Record<string, { rule: TableRule; note: string }>> = {
  todo_schedule: { rule: "kept", note: "Not touched: the alias already answers `@operator`, and a `schedule_id` of a merged schedule is pointed at the one it merged into" },
  todo_time_precision: { rule: "kept", note: "Not moved: it is about a Todo, not a calendar" },
  todo_preferred_time: { rule: "kept", note: "Not moved: it is about a Todo, not a calendar" },
  calendar_owners: { rule: "adjusted", note: "`@operator`'s row keeps its zone and defaults, or takes the other's and is turned on if it never was. The other's row ends off, with no zone and no default" },
  calendar_schedules: { rule: "moved", note: "Moved with their ids. One still exactly as turning the calendar on made it is not moved, in any zone, nor is one equal in hours and zone to a same-named one: what names it is pointed at the same-named one on `@operator`, or at its default. Same name, other hours: moved as `<name> (2)`" },
  calendar_day_overrides: { rule: "moved", note: "Moved unless `@operator` has one that day, which stays and the other is left behind" },
  calendar_busy_blocks: { rule: "moved", note: "Moved with their ids; titles and notes become private words; a whole-day one is cut again to the same dates in the new zone" },
  calendar_busy_kinds: { rule: "follows", note: "Follows its busy row, by the same id" },
  calendar_work_blocks: { rule: "moved", note: "Those set by hand and those with work done, with their ids; the reason becomes the calendar's own sentence and the old one stays behind" },
  calendar_deadline_states: { rule: "deleted", note: "Deleted: the next placement writes them" },
  calendar_series: { rule: "moved", note: "Changes owner and keeps its id, so no Todo is made twice" },
  calendar_series_parents: { rule: "follows", note: "Follows its series, by the same id. The new owner may not read the parent Todo, and the repeat then makes none until it has another parent or none" },
  calendar_occurrences: { rule: "follows", note: "Follows its series, which it names by id" },
  calendar_connections: { rule: "moved", note: "With the token file, when `@operator` has none connected; else the other is disconnected" },
  calendar_external_events: { rule: "moved", note: "With the connection" },
  calendar_google_events: { rule: "moved", note: "With the connection" },
  calendar_private_words: { rule: "follows", note: "Live words follow the thing they are about, and gain the personal board's; held words belong to changes, which stay" },
  calendar_orders: { rule: "follows", note: "Names its two ends, Todos and repeating Todos, which keep their ids" },
  calendar_links_set_aside: { rule: "follows", note: "Names the two Todos of its link, which keep their ids" },
  calendar_turns: { rule: "kept", note: "Not moved: it is about a Todo, not a calendar" },
  calendar_made_early: { rule: "kept", note: "Not moved: it is about a Todo, not a calendar" },
  calendar_runs: { rule: "never", note: "Never moved: its owner decides who reads the transcript" },
  calendar_run_todos: { rule: "never", note: "Stays with its run, which is never moved" },
  calendar_run_words: { rule: "never", note: "Stays with its run, which is never moved" },
  calendar_changes: { rule: "kept", note: "Not moved, as it holds words; one `config` row lists what moved. Undoing an earlier change is refused afterwards" },
  calendar_notices: { rule: "kept", note: "A log: not moved" },
  calendar_hook_runs: { rule: "kept", note: "A log: not moved" },
  calendar_causes: { rule: "adjusted", note: "`repair` and `owed` rows are deleted, `series:` rows follow their series, `run:` rows stay" },
  calendar_operator_account: { rule: "adjusted", note: "`own_off_user_id` is set, so ending the choice turns the other calendar back on, empty" },
  calendar_operator_events: { rule: "kept", note: "Not moved: it says who chose the operator's account" },
};
