import { createHash } from "node:crypto";
import fs from "node:fs";
import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { readConnection } from "./google/connections.js";
import { tokenFilePath } from "./google/token-files.js";
import { fileIsSeeded, hashOfCalendarFile, scheduleIsSeeded, TYPED_BLOCKS_SQL } from "./operator-account.js";
import { listBusy, listOverrides, overrideId, type BusyBlock } from "./placement-store.js";
import { personalBoardFor } from "./privacy/boards.js";
import { liveWordsOf } from "./privacy/words.js";
import { OWN_REASONS } from "./privacy/calendar-words.js";
import { readConfigText } from "./runs/config.js";
import { listSchedules, ownerTimeZone, readCalendarOwner, SEEDED_SCHEDULES, type CalendarSchedule } from "./store.js";
import { localDate, startOfDay, wallTime, WEEKDAYS, zonedInstant } from "./time.js";
import type {
  BringOverContext, BusyStep, ConnectionStep, FileStep, OverrideStep, Plan, ScheduleMerge, ScheduleMove, TargetStep,
} from "./bring-over-types.js";

/**
 * The plan: what Bring over would do, worked out from what is stored now and from nothing else, in an order that does
 * not depend on how rows happen to be returned. Reading it changes nothing.
 */

const isNamed = (value: string | null): value is string => value !== null && value.trim() !== "";
const byId = <T extends { id: string }>(one: T, other: T): number => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0);

/* ── Words ──────────────────────────────────────────────────────────────────── */

/** A reason somebody gave, as opposed to one the calendar wrote itself (calendar-words.ts). */
export const isGivenReason = (reason: string | null): reason is string =>
  isNamed(reason) && !OWN_REASONS.has(reason) && !/^Skipped \d{4}-\d{2}-\d{2}$/.test(reason);

/* ── Zones ──────────────────────────────────────────────────────────────────── */

const clockOf = (instant: string, zone: string): string => {
  const wall = wallTime(Date.parse(instant), zone);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}`;
};

/** The same clock time on the same date, in another zone. */
function sameClock(instant: string, from: string, to: string): string {
  return new Date(zonedInstant(localDate(Date.parse(instant), from), clockOf(instant, from), to)).toISOString();
}

/** A whole-day block is the instants its days began and ended in its zone: cut again to the same dates in the new one. */
function recutDays(block: BusyBlock, from: string, to: string): { start: string; end: string } {
  const first = localDate(Date.parse(block.start), from);
  const after = localDate(Date.parse(block.end), from);
  return { start: new Date(startOfDay(first, to)).toISOString(), end: new Date(startOfDay(after, to)).toISOString() };
}

/** A repeat keeps its clock time and its length: the end is not read again, for it may fall in an hour the clocks skip. */
function sameClockAndLength(block: BusyBlock, zones: Plan["zones"]): { start: string; end: string } {
  const start = sameClock(block.start, zones.from, zones.to);
  return { start, end: new Date(Date.parse(start) + Date.parse(block.end) - Date.parse(block.start)).toISOString() };
}

/** Where it will be: the same instants, unless it repeats or lasts whole days, which keep their dates and clock time. */
function placeOf(block: BusyBlock, zones: Plan["zones"]): { start: string; end: string } {
  if (zones.from === zones.to) return { start: block.start, end: block.end };
  if (block.allDay) return recutDays(block, zones.from, zones.to);
  if (block.repeat) return sameClockAndLength(block, zones);
  return { start: block.start, end: block.end };
}

/* ── Rows ───────────────────────────────────────────────────────────────────── */

function busyStepOf(block: BusyBlock, held: Set<string>, zones: Plan["zones"]): BusyStep {
  const words: BusyStep["words"] = [];
  if (isNamed(block.title) && !held.has("title")) words.push("title");
  if (block.noted && isNamed(block.note) && !held.has("note")) words.push("note");
  return { id: block.id, ...placeOf(block, zones), words, held: [...held].sort() };
}

function busySteps(db: DatabaseType, from: string, zones: Plan["zones"]): BusyStep[] {
  const words = liveWordsOf(db, from, "busy");
  return listBusy(db, from).map((block) => busyStepOf(block, new Set(words.get(block.id)?.keys() ?? []), zones)).sort(byId);
}

function overrideSteps(db: DatabaseType, from: string, to: string): Plan["overrides"] {
  const taken = new Set(listOverrides(db, to).map((override) => override.date));
  const words = liveWordsOf(db, from, "override");
  const moved: OverrideStep[] = [];
  const left: string[] = [];
  for (const override of listOverrides(db, from)) {
    if (taken.has(override.date)) {
      left.push(override.date);
      continue;
    }
    const held = words.get(overrideId(from, override.date))?.has("reason") === true;
    moved.push({ date: override.date, reason: !held && isGivenReason(override.reason), held });
  }
  return { moved, left };
}

const blockIds = (db: DatabaseType, from: string): string[] =>
  (db.prepare(`SELECT id FROM calendar_work_blocks WHERE ${TYPED_BLOCKS_SQL} ORDER BY id`).pluck().all(from) as string[]);

/* ── Schedules ──────────────────────────────────────────────────────────────── */

const canonicalWeekly = (schedule: Pick<CalendarSchedule, "weekly">): string =>
  JSON.stringify(WEEKDAYS.map((day) => schedule.weekly[day] ?? null));

/** Hours that mean the same: the same days and clocks, in the same zone as each calendar reads it. */
function sameHours(schedule: CalendarSchedule, other: Pick<CalendarSchedule, "timeZone" | "weekly">, zones: Plan["zones"]): boolean {
  return canonicalWeekly(schedule) === canonicalWeekly(other)
    && (schedule.timeZone ?? zones.from) === (other.timeZone ?? zones.to);
}

function freeName(name: string, taken: Set<string>): string {
  for (let n = 2; ; n++) {
    const candidate = `${name} (${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** What `@operator`'s calendar has, or will have once turned on: a calendar with none is given the two it starts with. */
function schedulesThere(db: DatabaseType, to: string): Array<Pick<CalendarSchedule, "name" | "timeZone" | "weekly">> {
  const there = listSchedules(db, to);
  return there.length === 0 && !readCalendarOwner(db, to)?.enabled
    ? SEEDED_SCHEDULES.map((seed) => ({ name: seed.name, timeZone: null, weekly: seed.weekly }))
    : there;
}

function scheduleSteps(db: DatabaseType, from: string, to: string, zones: Plan["zones"]): Plan["schedules"] {
  const there = schedulesThere(db, to);
  const own = listSchedules(db, from);
  // Every name that is, or is yet to be, on the Operator's calendar: the other's own included, so that none is given twice.
  const taken = new Set([...there.map((schedule) => schedule.name), ...own.map((schedule) => schedule.name)]);
  const moved: ScheduleMove[] = [];
  const merged: ScheduleMerge[] = [];
  for (const schedule of own) {
    const same = there.find((other) => other.name === schedule.name);
    // What nobody typed is not moved: it is what the calendar had been given, and `@operator`'s has its own.
    if (scheduleIsSeeded(schedule) || (same && sameHours(schedule, same, zones))) {
      merged.push({ id: schedule.id, name: schedule.name });
      continue;
    }
    const as = same ? freeName(schedule.name, taken) : schedule.name;
    taken.add(as);
    moved.push({ id: schedule.id, name: schedule.name, as, zoned: schedule.timeZone !== null });
  }
  return { moved, merged };
}

/* ── The other calendar's owner row, and what `@operator`'s takes ──────────── */

/** The default hours the other calendar had, as `@operator`'s will have them: what moved, or the name of what was not moved. */
function defaultHoursOf(db: DatabaseType, from: string, schedules: Plan["schedules"]): Pick<TargetStep, "defaultSchedule" | "defaultNamed"> {
  const id = readCalendarOwner(db, from)?.defaultScheduleId ?? null;
  const merged = schedules.merged.find((merge) => merge.id === id);
  if (merged) return { defaultSchedule: null, defaultNamed: merged.name };
  return { defaultSchedule: schedules.moved.some((move) => move.id === id) ? id : null, defaultNamed: null };
}

function targetStep(db: DatabaseType, from: string, to: string, schedules: Plan["schedules"], config: BringOverContext["config"]): TargetStep {
  const row = readCalendarOwner(db, to);
  if (row?.enabled) return { turnOn: false, zone: null, defaultSchedule: null, defaultNamed: null };
  return {
    turnOn: true,
    zone: row?.timeZone ? null : ownerTimeZone(db, from, config),
    ...(row?.defaultScheduleId ? { defaultSchedule: null, defaultNamed: null } : defaultHoursOf(db, from, schedules)),
  };
}

/* ── Google ─────────────────────────────────────────────────────────────────── */

const countOf = (db: DatabaseType, table: string, owner: string): number =>
  db.prepare(`SELECT COUNT(*) FROM ${table} WHERE owner = ?`).pluck().get(owner) as number;

function connectionStep(db: DatabaseType, from: string, to: string, home: string): ConnectionStep {
  const mine = readConnection(db, from);
  if (!mine) return { kind: "none" };
  const detail = {
    account: mine.account, token: fs.existsSync(tokenFilePath(home, from)),
    events: countOf(db, "calendar_external_events", from), synced: countOf(db, "calendar_google_events", from),
  };
  const theirs = readConnection(db, to);
  return theirs ? { kind: "drop", ...detail, sameAccount: theirs.account === mine.account } : { kind: "move", ...detail };
}

/* ── The calendar file ──────────────────────────────────────────────────────── */

function fileStep(from: string, home: string): FileStep {
  const text = readConfigText(from, home);
  if (text === undefined || fileIsSeeded(from, home)) return { kind: "none" };
  const hash = hashOfCalendarFile(text);
  const theirs = readConfigText(OPERATOR_ASSIGNEE, home);
  if (theirs !== undefined && hashOfCalendarFile(theirs) === hash) return { kind: "aside", hash };
  return fileIsSeeded(OPERATOR_ASSIGNEE, home) ? { kind: "replace", hash } : { kind: "left", hash };
}

/* ── The plan ───────────────────────────────────────────────────────────────── */

function causesOf(db: DatabaseType, from: string): Plan["causes"] {
  const count = (where: string): number => db.prepare(`SELECT COUNT(*) FROM calendar_causes WHERE owner = ? AND ${where}`).pluck().get(from) as number;
  return { dropped: count("scope IN ('repair', 'owed')"), followed: count("scope LIKE 'series:%'") };
}

export function planBringOver({ db, home, config }: BringOverContext, from: string): Plan {
  const to = OPERATOR_ASSIGNEE;
  const zones = { from: ownerTimeZone(db, from, config), to: ownerTimeZone(db, to, config) };
  const schedules = scheduleSteps(db, from, to, zones);
  const target = targetStep(db, from, to, schedules, config);
  // A calendar that takes the other's zone reads its moved hours in it.
  if (target.zone) zones.to = target.zone;
  return {
    from, to, board: personalBoardFor(db, to) ?? null, zones, fromOn: readCalendarOwner(db, from)?.enabled === true, target,
    busy: busySteps(db, from, zones), overrides: overrideSteps(db, from, to), schedules,
    blocks: blockIds(db, from),
    series: (db.prepare("SELECT id FROM calendar_series WHERE owner = ? ORDER BY id").pluck().all(from) as string[]),
    deadlineStates: countOf(db, "calendar_deadline_states", from),
    causes: causesOf(db, from),
    connection: connectionStep(db, from, to, home),
    file: fileStep(from, home),
  };
}

/** How many typed words the plan turns into private words, or carries as they are. */
export function wordsIn(plan: Plan): { made: number; held: number } {
  const made = plan.busy.reduce((sum, step) => sum + step.words.length, 0) + plan.overrides.moved.filter((step) => step.reason).length;
  const held = plan.busy.reduce((sum, step) => sum + step.held.length, 0) + plan.overrides.moved.filter((step) => step.held).length;
  return { made, held };
}

/** Whether there is anything to move. A schedule that only merges, and rows that are deleted, are not something brought over. */
export function isEmpty(plan: Plan): boolean {
  return plan.busy.length === 0 && plan.overrides.moved.length === 0 && plan.schedules.moved.length === 0
    && plan.blocks.length === 0 && plan.series.length === 0 && plan.connection.kind === "none"
    && plan.file.kind !== "replace" && plan.file.kind !== "aside";
}

/** Nothing to do at all: nothing to carry, and the other calendar is already closed. One that is on is still closed. */
export const nothingToDo = (plan: Plan): boolean => isEmpty(plan) && !plan.fromOn;

/** The plan as one hash: equal plans are the same move. */
export const fingerprintOf = (plan: Plan): string => createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 32);
