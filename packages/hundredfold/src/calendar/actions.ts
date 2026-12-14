import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../work-items/store.js";
import type { ChangeSet } from "./changes.js";
import { deleteBlock, insertBlock, listBlocks, readBlock, updateBlock, type WorkBlock } from "./placement-store.js";
import { subtract } from "./placer/intervals.js";
import { place } from "./placer/place.js";
import type { PlacerAdd, PlacerBlock, PlacerResult, PlacerSnapshot, PlacerTodo } from "./placer/types.js";
import { CalendarError } from "./request.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { addDays, GRID_MIN, MINUTE_MS, toInstant, toMin, zoneOf } from "./time.js";
import { readScheduleFields } from "./todo-schedule.js";

/** The two things a person asks the placer to do over: plan again from now (FR-036) and lighten a day (FR-035). */

const lengthOf = (block: { start: string; end: string }): number => toMin(block.end) - toMin(block.start);
const ceilGrid = (min: number): number => Math.ceil(min / GRID_MIN) * GRID_MIN;

/** Open and auto-scheduled, so what is taken from it will be placed again. */
function placedAgain(db: DatabaseType, todoId: string): boolean {
  const status = getWorkItem(todoId)?.status;
  return status !== undefined && status !== "done" && status !== "cancelled" && readScheduleFields(db, todoId).autoSchedule;
}

/**
 * Let go of every unfinished, unpinned block that started before now, keeping the part marked done. The repair that
 * follows places what is left from now on. Returns the blocks let go or shortened.
 */
export function releaseUnfinished(db: DatabaseType, set: ChangeSet, now: number): string[] {
  const late = listBlocks(db, set.owner).filter((block) =>
    !block.pinned && block.source !== "fixed" && Date.parse(block.start) < now && block.doneMin < lengthOf(block)
    && placedAgain(db, block.todoId));
  for (const block of late) {
    if (block.doneMin === 0) deleteBlock(db, set, block, "Re-planned from now");
    else {
      const end = new Date(Date.parse(block.start) + ceilGrid(block.doneMin) * MINUTE_MS).toISOString();
      updateBlock(db, set, block, { ...block, end }, "Re-planned from now: kept the part marked done");
    }
  }
  return late.map((block) => block.id);
}

export interface Span { start: string; end: string }
export interface DeferredMove { blockId: string; todoId: string; from: Span; to: Span }
export interface Deferred { date: string; moved: DeferredMove[]; added: Array<{ blockId: string; todoId: string } & Span> }

interface Day {
  snapshot: PlacerSnapshot;
  result: PlacerResult;
  now: string;
  date: string;
  /** The day, in epoch minutes. */
  start: number;
  end: number;
}

function dayOf(snapshot: PlacerSnapshot, date: string, now: number): Day {
  const at = new Date(now).toISOString();
  const result = place(snapshot, at, "repair");
  if (!result.days.some((day) => day.date === date)) {
    throw new CalendarError(400, "calendar_day_out_of_range", `Only today and the next ${snapshot.settings.horizonDays - 1} days can be lightened`);
  }
  const zone = zoneOf(snapshot.timeZone);
  return { snapshot, result, now: at, date, start: zone.startOfDay(date), end: zone.startOfDay(addDays(date, 1)) };
}

/** Minutes to take off the day for it to stop being full, counting work due by then that has no time at all. */
function excessOf({ snapshot, result, date, end }: Day): number {
  const day = result.days.find((other) => other.date === date)!;
  const due = new Map(result.deadlines.map((status) => [status.todoId, toMin(status.dueAt)]));
  const waiting = result.unplaced.filter((item) => (due.get(item.todoId) ?? Infinity) <= end).reduce((sum, item) => sum + item.min, 0);
  // Below the share of the free time at which a day is marked.
  const room = Math.ceil((day.freeMin * (snapshot.settings.dayLoadWarnPercent - 0.5)) / 100) - 1;
  return day.plannedMin + waiting - Math.max(0, room);
}

const isMovable = (block: PlacerBlock): boolean =>
  !block.pinned && block.doneMin === 0 && (block.source === "placer" || block.source === "run");

function canWait(day: Day, todo: PlacerTodo | undefined): boolean {
  if (!todo || todo.closed || !todo.autoSchedule || todo.fixed) return false;
  const status = day.result.deadlines.find((other) => other.todoId === todo.id);
  return !status || toMin(status.dueAt) > day.end;
}

/** The blocks to move: lowest priority first, then the latest deadline, then the newest, until the day has room. */
function toMove(day: Day, excess: number): PlacerBlock[] {
  const todos = new Map(day.snapshot.todos.map((todo) => [todo.id, todo]));
  const dues = new Map(day.result.deadlines.map((status) => [status.todoId, toMin(status.dueAt)]));
  const from = Math.max(day.start, toMin(day.now));
  const candidates = day.snapshot.blocks.filter((block) =>
    isMovable(block) && toMin(block.start) >= from && toMin(block.start) < day.end && canWait(day, todos.get(block.todoId)));
  const due = (block: PlacerBlock) => dues.get(block.todoId) ?? Number.MAX_SAFE_INTEGER;
  candidates.sort((a, b) =>
    todos.get(a.todoId)!.priority - todos.get(b.todoId)!.priority || due(b) - due(a)
    || todos.get(b.todoId)!.createdAt.localeCompare(todos.get(a.todoId)!.createdAt) || b.start.localeCompare(a.start));
  const taken: PlacerBlock[] = [];
  let left = excess;
  for (const block of candidates) {
    if (left <= 0) break;
    taken.push(block);
    left -= lengthOf(block);
  }
  return taken;
}

/**
 * Where the taken blocks go: the placer's answer with all free time up to the end of the day held, so it looks
 * later. A hold is a block of no Todo, which the placer leaves alone and places nothing over.
 */
function laterPlaces(day: Day, taken: readonly PlacerBlock[]): PlacerAdd[] {
  const gone = new Set(taken.map((block) => block.id));
  const kept = day.snapshot.blocks.filter((block) => !gone.has(block.id));
  const window = { start: ceilGrid(toMin(day.now)), end: day.end };
  const spans = kept.map((block) => ({ start: toMin(block.start), end: toMin(block.end) })).sort((a, b) => a.start - b.start);
  const holds = subtract([window], spans).map((span, index): PlacerBlock => ({
    id: `hold_${index}`, todoId: "", start: toInstant(span.start), end: toInstant(span.end), source: "person", pinned: true, doneMin: 0,
  }));
  return place({ ...day.snapshot, blocks: [...kept, ...holds] }, day.now, "repair").adds.filter((add) => toMin(add.start) >= day.end);
}

/** Move one Todo's taken blocks to its new places; left where they are when the new places do not hold them all. */
function moveTodo(db: DatabaseType, set: ChangeSet, blocks: WorkBlock[], places: PlacerAdd[], done: Deferred): void {
  const needed = blocks.reduce((sum, block) => sum + lengthOf(block), 0);
  if (places.reduce((sum, add) => sum + lengthOf(add), 0) < needed) return;
  const why = "Moved to a later day to lighten this one";
  places.forEach((add, index) => {
    const block = blocks[index];
    if (!block) {
      const row = insertBlock(db, set, { todoId: add.todoId, start: add.start, end: add.end, source: "placer", pinned: false, doneMin: 0, runId: null, reason: why });
      done.added.push({ blockId: row.id, todoId: row.todoId, start: row.start, end: row.end });
      return;
    }
    updateBlock(db, set, block, { ...block, start: add.start, end: add.end, reason: why }, why);
    done.moved.push({ blockId: block.id, todoId: block.todoId, from: { start: block.start, end: block.end }, to: { start: add.start, end: add.end } });
  });
  for (const block of blocks.slice(places.length)) deleteBlock(db, set, block, why);
}

export interface DeferRequest { date: string; config: CalendarConfigSource; now: number }

/** Move the lowest-priority movable work off a full day to later ones. */
export function deferDay(db: DatabaseType, set: ChangeSet, { date, config, now }: DeferRequest): Deferred {
  const day = dayOf(buildSnapshot(db, set.owner, config).snapshot, date, now);
  const done: Deferred = { date, moved: [], added: [] };
  const excess = excessOf(day);
  if (excess <= 0) return done;
  const taken = toMove(day, excess);
  if (taken.length === 0) throw new CalendarError(409, "calendar_nothing_to_defer", "Nothing on that day can be moved to a later one");
  const places = laterPlaces(day, taken);
  for (const todoId of new Set(taken.map((block) => block.todoId))) {
    const blocks = taken.filter((block) => block.todoId === todoId).sort((a, b) => a.start.localeCompare(b.start))
      .map((block) => readBlock(db, block.id)!);
    moveTodo(db, set, blocks, places.filter((add) => add.todoId === todoId), done);
  }
  if (done.moved.length === 0) throw new CalendarError(409, "calendar_nothing_to_defer", "No later time holds the work that could move");
  return done;
}
