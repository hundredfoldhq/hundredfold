import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Whether a reply gives words somebody put on a calendar: a title of busy time, a schedule's name, a reason. Those on a
 * member's calendar may be what a session was told on their personal board (plan call C44). What the calendar writes by
 * itself says nothing of anyone, so it is told apart here, or every session that reads a calendar would be marked.
 */

type Row = Record<string, unknown> | null | undefined;

const isNamed = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** The titles and names the calendar gives. */
const OWN_NAMES: ReadonlySet<string> = new Set(["Busy", "Time off", "Days off", "Work hours", "Any time"]);

/** What a block brought over from the operator's other calendar says of itself: the reason it had there is not carried (call C80). */
export const BROUGHT_OVER_REASON = "Brought over from the other calendar";

/** The reasons it records for what a person or an employee did without giving one. */
export const OWN_REASONS: ReadonlySet<string> = new Set([
  "Placed by hand", "Moved by hand", "Quick fix", "Undone", "Run undone", "Made room to undo a run", "Moved to a later day to lighten this one",
  "Re-planned from now", "Re-planned from now: kept the part marked done", "The repeating Todo was deleted", "New personal Todos are auto-scheduled",
  BROUGHT_OVER_REASON,
]);
const SKIPPED = /^Skipped \d{4}-\d{2}-\d{2}$/;

/** Whoever gives only reasons of the calendar's making: the placer, a sync, and a repeating Todo's own upkeep. */
const OWN_ACTORS: ReadonlySet<unknown> = new Set(["placer", "google", "calendar"]);

const isName = (value: unknown): boolean => isNamed(value) && !OWN_NAMES.has(value);
const isReason = (value: unknown): boolean => isNamed(value) && !OWN_REASONS.has(value) && !SKIPPED.test(value);

/** A list, or the one thing a write answers with. */
const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? value : value && typeof value === "object" ? [value] : []) as Row[];

/** Names somebody gave this calendar's schedules, those changed or deleted since included: an older reason may say one. */
const SCHEDULE_NAMES_SQL = `
  SELECT name FROM calendar_schedules WHERE owner = @owner
  UNION SELECT json_extract(before, '$.name') FROM calendar_changes WHERE owner = @owner AND entity = 'schedule'
  UNION SELECT json_extract(after, '$.name') FROM calendar_changes WHERE owner = @owner AND entity = 'schedule'`;

/** The placer says which schedule it used, so a reason of its own may carry the name somebody gave one. */
function saysASchedule(db: DatabaseType, owner: string, reasons: unknown[]): boolean {
  const said = reasons.filter(isNamed);
  if (said.length === 0) return false;
  const names = (db.prepare(SCHEDULE_NAMES_SQL).pluck().all({ owner }) as unknown[]).filter(isNamed).filter((name) => !OWN_NAMES.has(name));
  return names.some((name) => said.some((reason) => reason.includes(name)));
}

const imagesOf = (change: Row): Row[] => [change?.before as Row, change?.after as Row];

export function givesWords(db: DatabaseType, owner: string, reply: Record<string, unknown>): boolean {
  const [busy, fixes, overrides, schedules, blocks] = [reply.busy, reply.fixes, reply.overrides, reply.schedules, reply.blocks ?? reply.block].map(rowsOf) as [Row[], Row[], Row[], Row[], Row[]];
  const changes = rowsOf(reply.changes);
  const moved = [...changes, ...rowsOf(reply.changedSinceSeen)];
  return [...busy, ...fixes].some((row) => isName(row?.title))
    || [...schedules, ...changes.flatMap(imagesOf)].some((row) => isName(row?.name) || isName(row?.title))
    || [...busy, ...overrides].some((row) => isReason(row?.reason))
    // A note is always somebody's words: there is none the calendar writes by itself.
    || [...busy, ...changes.flatMap(imagesOf)].some((row) => isNamed(row?.note))
    || moved.some((row) => !OWN_ACTORS.has(row?.actor) && isReason(row?.reason))
    || saysASchedule(db, owner, [...moved, ...blocks].map((row) => row?.reason));
}

/** The calendar a reply is about: the busy time a write answers with says so itself. */
export function calendarOfReply(reply: Record<string, unknown>): string | undefined {
  const owner = reply.owner ?? (reply.busy as Row)?.owner;
  return typeof owner === "string" ? owner : undefined;
}
