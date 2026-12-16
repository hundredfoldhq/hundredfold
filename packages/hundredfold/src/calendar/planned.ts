import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { isPlaced } from "./apply.js";
import { NOT_SCHEDULED_WORDS, OWN_REASONS, whyText, type NotScheduledWhy } from "./not-scheduled.js";
import { listBlocks } from "./placement-store.js";
import { place } from "./placer/place.js";
import { buildSnapshot } from "./snapshot.js";
import { ownerTimeZone, type CalendarConfigSource } from "./store.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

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
  }
  | { state: "not_scheduled"; why: NotScheduledWhy; text: string };

export interface PlannedQuery {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  /** Whether the reader may read the calendar the Todo is on. One who may not is told only what is about the Todo. */
  readsCalendar: boolean;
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
function unplacedOf(query: PlannedQuery, owner: string, todoId: string): { min: number; why: string } | undefined {
  const { snapshot } = buildSnapshot(query.db, owner, query.config, undefined, query.now);
  const found = place(snapshot, new Date(query.now).toISOString(), "repair").unplaced.find((item) => item.todoId === todoId);
  return found && { min: found.min, why: found.why };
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
  const own = (why: NotScheduledWhy): Planned | null => (query.readsCalendar || OWN_REASONS.has(why) ? NOT_SCHEDULED(why) : null);
  const blocks = query.readsCalendar
    ? listBlocks(db, owner).filter((block) => block.todoId === item.id && Date.parse(block.end) > now)
    : [];
  if (blocks.length > 0) {
    const atFixedTime = fields.fixedStart !== null;
    const unplaced = fields.autoSchedule && !atFixedTime && isPlaced(db, owner, query.config) ? unplacedOf(query, owner, item.id) : undefined;
    return {
      state: "planned",
      timeZone: ownerTimeZone(db, owner, query.config),
      blocks: blocks.map(({ id, start, end, pinned, source, doneMin }) => ({ id, start, end, pinned, fixed: source === "fixed", doneMin })),
      atFixedTime,
      removable: blocks.filter((block) => Date.parse(block.start) > now).length,
      ...(unplaced ? { rest: { min: unplaced.min, why: unplaced.why, text: whyText(unplaced.why) } } : {}),
    };
  }
  if (fields.fixedStart !== null) {
    // Its block is made by the next repair, at exactly this time; a time that has passed is no plan, and the Fixed time row says it.
    const end = Date.parse(fields.fixedStart) + (fields.fixedDurationMin ?? 0) * 60_000;
    if (!query.readsCalendar || end <= now) return null;
    const block = { id: "", start: fields.fixedStart, end: new Date(end).toISOString(), pinned: false, fixed: true, doneMin: 0 };
    return { state: "planned", timeZone: ownerTimeZone(db, owner, query.config), blocks: [block], atFixedTime: true, removable: 0 };
  }
  if (!fields.autoSchedule) return own("auto_off");
  if (sprintStatusOf(db, item) === "planned") return own("sprint_not_started");
  if (fields.estimateMin === null) return own("needs_estimate");
  if (!isPlaced(db, owner, query.config)) return own("calendar_off");
  const unplaced = unplacedOf(query, owner, item.id);
  return own(unplaced ? (unplaced.why as NotScheduledWhy) : "waiting");
}

/** Whether a Todo may be taken off the calendar: it holds a block that has not started and has no fixed time. */
export function mayRemoveFromCalendar(db: DatabaseType, todoId: string, now: number): boolean {
  const item = getWorkItem(todoId);
  if (!item || readScheduleFields(db, todoId).fixedStart !== null) return false;
  const owner = scheduleOwnerOf(readScheduleFields(db, todoId), item);
  return listBlocks(db, owner).some((block) => block.todoId === todoId && Date.parse(block.start) > now);
}
