import type { Database as DatabaseType } from "better-sqlite3";
import type { WorkItem } from "../work-items/store.js";
import { isPlaced } from "./apply.js";
import { resolveCalendarOwner, type CalendarCaller } from "./caller.js";
import { holdingBlocks } from "./done-ahead.js";
import { ownerIsActive } from "./owner-active.js";
import { NOT_SCHEDULED_WORDS, OWN_REASONS, whyText, type NotScheduledWhy } from "./not-scheduled.js";
import { waitingText, type TellEnd } from "./orders/ends.js";
import { listBlocks, type WorkBlock } from "./placement-store.js";
import { place } from "./placer/place.js";
import type { Unplaced } from "./placer/types.js";
import { buildSnapshot } from "./snapshot.js";
import { DEFAULT_FLEX_MIN } from "./preferred-time.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { clockMin, formatClock, toMin, weekdayOf, zoneOf } from "./time.js";
import { readScheduleFields, scheduleOwnerOf, type ScheduleFields } from "./todo-schedule.js";

/**
 * Whether and when a Todo is on the calendar (plan call C62): what its page, its card and the agent tool say in the
 * Planned line. It is read from the Todo's own blocks and fields, and tells a reader no more than the calendar would.
 */

export interface PlannedBlock {
  id: string;
  start: string;
  end: string;
  pinned: boolean;
  /** Its Todo's fixed time. */
  fixed: boolean;
  /** Minutes marked done on it. */
  doneMin: number;
}

export interface PlannedRest {
  /** Minutes of the Todo's work the calendar has no time for. */
  min: number;
  why: string;
  text: string;
}

export type Planned =
  | {
    state: "planned";
    /** The calendar owner's zone, which the times are read in. */
    timeZone: string;
    /** The Todo's blocks that have not ended, soonest first: the next one, and the ones after it. */
    blocks: PlannedBlock[];
    /** It is at its fixed time, which is where to change it. */
    atFixedTime: boolean;
    /** How many of the blocks have not started: what Remove from calendar would take away. */
    removable: number;
    rest?: PlannedRest;
    /** A block the placer put outside its preferred time's window, and why: "No room around 12:30 on Wed; placed at 15:00". */
    preferredNote?: string;
  }
  | { state: "not_scheduled"; why: NotScheduledWhy; text: string };

export interface PlannedQuery {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  /** Whether the reader may read the calendar the Todo is on. One who may not is told only what is about the Todo. */
  readsCalendar: boolean;
  /** How an earlier Todo it waits for is named to the reader. */
  tell: TellEnd;
}

/** Whether this caller may read that calendar, as the calendar's own routes decide it (`ownerFor`). */
export function mayReadCalendar(db: DatabaseType, caller: CalendarCaller, owner: string): boolean {
  return resolveCalendarOwner(caller, owner).ok && (caller.kind !== "person" || ownerIsActive(db, owner));
}

const NOT_SCHEDULED = (why: NotScheduledWhy): Planned => ({ state: "not_scheduled", why, text: NOT_SCHEDULED_WORDS[why] });

/** The status of the sprint the Todo is in, which for a sub-Todo is its root's. */
function sprintStatusOf(db: DatabaseType, item: WorkItem): string | null {
  const row = db.prepare(
    "SELECT s.status FROM work_item_sprints ws JOIN sprints s ON s.id = ws.sprint_id WHERE ws.work_item_id = ?",
  ).pluck().get(item.rootId) as string | undefined;
  return row ?? null;
}

/** What the placer could not give the Todo, and why, from the calendar as it would place it now. */
function unplacedOf(query: PlannedQuery, owner: string, todoId: string): Unplaced | undefined {
  const { snapshot } = buildSnapshot(query.db, owner, query.config, undefined, query.now);
  return place(snapshot, new Date(query.now).toISOString(), "repair").unplaced.find((item) => item.todoId === todoId);
}

/** The reason's words, which name what an order keeps it waiting for. */
const wordsOf = (query: PlannedQuery, { why, waitsFor }: Unplaced): string =>
  (why === "waiting_for_order" ? waitingText(query.tell, waitsFor ?? []) : whyText(why));

/**
 * What the Todo says when the placer put a block of it away from its preferred time: the first such block, with the day and
 * where it went. A block somebody placed or pinned is where they chose, and says nothing.
 */
function preferredNoteOf(fields: ScheduleFields, timeZone: string, blocks: readonly WorkBlock[]): string | undefined {
  if (fields.preferredTime === null) return undefined;
  const zone = zoneOf(timeZone);
  const flex = fields.preferredFlexMin ?? DEFAULT_FLEX_MIN;
  for (const block of blocks) {
    if (block.source !== "placer" || block.pinned) continue;
    const start = toMin(block.start);
    const { date, minute } = zone.local(start);
    if (Math.abs(start - zone.at(date, clockMin(fields.preferredTime))) <= flex) continue;
    const day = weekdayOf(date).replace(/^./, (letter) => letter.toUpperCase());
    return `No room around ${fields.preferredTime} on ${day}; placed at ${formatClock(minute)}`;
  }
  return undefined;
}

/** A Todo's blocks that have not ended, on the calendar it is on: what is shown of a Todo that has some. */
function plannedBlocks(query: PlannedQuery, item: WorkItem, fields: ScheduleFields, owner: string, blocks: WorkBlock[]): Planned {
  const { db, now } = query;
  const atFixedTime = fields.fixedStart !== null;
  const unplaced = fields.autoSchedule && !atFixedTime && isPlaced(db, owner, query.config) ? unplacedOf(query, owner, item.id) : undefined;
  const timeZone = ownerTimeZone(db, owner, query.config);
  const preferredNote = preferredNoteOf(fields, timeZone, blocks);
  return {
    state: "planned",
    timeZone,
    blocks: blocks.map(({ id, start, end, pinned, source, doneMin }) => ({ id, start, end, pinned, fixed: source === "fixed", doneMin })),
    atFixedTime,
    removable: blocks.filter((block) => Date.parse(block.start) > now).length,
    ...(unplaced ? { rest: { min: unplaced.min, why: unplaced.why, text: wordsOf(query, unplaced) } } : {}),
    ...(preferredNote ? { preferredNote } : {}),
  };
}

/** A Todo at a fixed time whose block the next repair makes, at exactly that time: it is shown now. */
function plannedFixedTime(query: PlannedQuery, fields: ScheduleFields, owner: string): Planned | null {
  const end = Date.parse(fields.fixedStart!) + (fields.fixedDurationMin ?? 0) * 60_000;
  // A time that has passed is no plan: the Fixed time row says it.
  if (!query.readsCalendar || end <= query.now) return null;
  const block = { id: "", start: fields.fixedStart!, end: new Date(end).toISOString(), pinned: false, fixed: true, doneMin: 0 };
  return { state: "planned", timeZone: ownerTimeZone(query.db, owner, query.config), blocks: [block], atFixedTime: true, removable: 0 };
}

/** The reasons a Todo has no block that are about the Todo itself, which anyone who may read it may be told. */
function ownReason(query: PlannedQuery, item: WorkItem, fields: ScheduleFields): NotScheduledWhy | undefined {
  if (!fields.autoSchedule) return "auto_off";
  if (sprintStatusOf(query.db, item) === "planned") return "sprint_not_started";
  return fields.estimateMin === null ? "needs_estimate" : undefined;
}

/** Why a Todo with no block has none, the first reason that holds: the calendar's own come after the Todo's. */
function whyNone(query: PlannedQuery, item: WorkItem, fields: ScheduleFields, owner: string): Planned {
  const own = ownReason(query, item, fields);
  if (own) return NOT_SCHEDULED(own);
  if (!isPlaced(query.db, owner, query.config)) return NOT_SCHEDULED("calendar_off");
  const unplaced = unplacedOf(query, owner, item.id);
  if (!unplaced) return NOT_SCHEDULED("waiting");
  return { state: "not_scheduled", why: unplaced.why, text: wordsOf(query, unplaced) };
}

/**
 * The Planned line of a Todo, or null where it has none to give: a Todo that is closed, one at a fixed time that has
 * passed, or one whose reason is the calendar's own and the reader may not read that calendar.
 */
export function plannedOf(query: PlannedQuery, item: WorkItem): Planned | null {
  const { db, now } = query;
  if (item.status === "done" || item.status === "cancelled") return null;
  const fields = readScheduleFields(db, item.id);
  const owner = scheduleOwnerOf(fields, item);
  const blocks = query.readsCalendar
    ? listBlocks(db, owner).filter((block) => block.todoId === item.id && Date.parse(block.end) > now)
    : [];
  if (blocks.length > 0) return plannedBlocks(query, item, fields, owner, blocks);
  if (fields.fixedStart !== null) return plannedFixedTime(query, fields, owner);
  // A reader who may not read the calendar is told the Todo's own reasons, and the calendar's are not even worked out.
  if (query.readsCalendar) return whyNone(query, item, fields, owner);
  const why = ownReason(query, item, fields);
  return why && OWN_REASONS.has(why) ? NOT_SCHEDULED(why) : null;
}

/** The next of a Todo's blocks, for its card: when, in whose zone, and how many more follow it. */
export interface NextBlock {
  start: string;
  end: string;
  timeZone: string;
  more: number;
  fixed: boolean;
}

/**
 * The next block of each Todo asked for that the reader may see on a calendar they may read, and no word of the rest: a
 * Todo that is closed, one they may not read, one on a calendar they may not, and one with nothing to come are left out.
 */
export function nextBlocksOf(
  query: Omit<PlannedQuery, "readsCalendar" | "tell"> & { caller: CalendarCaller; mayReadTodo(todoId: string): boolean },
  items: readonly WorkItem[],
): Record<string, NextBlock> {
  const { db, config, now, caller } = query;
  const byOwner = new Map<string, Map<string, WorkBlock[]>>();
  const blocksOn = (owner: string): Map<string, WorkBlock[]> => {
    const known = byOwner.get(owner);
    if (known) return known;
    const grouped = new Map<string, WorkBlock[]>();
    for (const block of holdingBlocks(db, owner, now)) if (Date.parse(block.end) > now) grouped.set(block.todoId, [...(grouped.get(block.todoId) ?? []), block]);
    byOwner.set(owner, grouped);
    return grouped;
  };
  const found: Record<string, NextBlock> = {};
  for (const item of items) {
    if (item.status === "done" || item.status === "cancelled" || !query.mayReadTodo(item.id)) continue;
    const owner = scheduleOwnerOf(readScheduleFields(db, item.id), item);
    if (!mayReadCalendar(db, caller, owner)) continue;
    const [next, ...more] = blocksOn(owner).get(item.id) ?? [];
    if (next) found[item.id] = { start: next.start, end: next.end, timeZone: ownerTimeZone(db, owner, config), more: more.length, fixed: next.source === "fixed" };
  }
  return found;
}
