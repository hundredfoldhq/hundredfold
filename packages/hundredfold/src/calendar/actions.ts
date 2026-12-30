import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../work-items/store.js";
import type { ChangeSet } from "./changes.js";
import { deleteBlock, insertBlock, listBlocks, readBlock, updateBlock, type WorkBlock } from "./placement-store.js";
import { subtract } from "./placer/intervals.js";
import { place } from "./placer/place.js";
import type { PlacerBlock, PlacerResult, PlacerSnapshot, PlacerTodo } from "./placer/types.js";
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
/** Why a block moved to a later day: what the calendar did on a person's behalf, and not a time they set. */
export const LIGHTENED = "Moved to a later day to lighten this one";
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
function toMove(day: Day, excess: number, stuck: ReadonlySet<string>): PlacerBlock[] {
  const todos = new Map(day.snapshot.todos.map((todo) => [todo.id, todo]));
  const dues = new Map(day.result.deadlines.map((status) => [status.todoId, toMin(status.dueAt)]));
  const from = Math.max(day.start, toMin(day.now));
  const candidates = day.snapshot.blocks.filter((block) =>
    isMovable(block) && !stuck.has(block.todoId) && toMin(block.start) >= from && toMin(block.start) < day.end
    && canWait(day, todos.get(block.todoId)));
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

/** A hard deadline treated as soft stays in its schedule and out of buffers: lightening a day must not fill nights. */
function asSoft(todo: PlacerTodo): PlacerTodo {
  return todo.deadline ? { ...todo, deadline: { ...todo.deadline, kind: "soft" } } : todo;
}

/**
 * The placer's answer without the taken blocks and with all free time up to the end of the day held, so it looks
 * later. A hold is a block of no Todo, which the placer leaves alone and places nothing over.
 */
function trialWithout(day: Day, taken: readonly PlacerBlock[]): PlacerResult {
  const gone = new Set(taken.map((block) => block.id));
  const moving = new Set(taken.map((block) => block.todoId));
  const kept = day.snapshot.blocks.filter((block) => !gone.has(block.id));
  const window = { start: ceilGrid(toMin(day.now)), end: day.end };
  const spans = kept.map((block) => ({ start: toMin(block.start), end: toMin(block.end) })).sort((a, b) => a.start - b.start);
  const holds = subtract([window], spans).map((span, index): PlacerBlock => ({
    id: `hold_${index}`, todoId: "", start: toInstant(span.start), end: toInstant(span.end), source: "person", pinned: true, doneMin: 0,
  }));
  const todos = day.snapshot.todos.map((todo) => (moving.has(todo.id) ? asSoft(todo) : todo));
  return place({ ...day.snapshot, todos, blocks: [...kept, ...holds] }, day.now, "repair");
}

/** One Todo's move: the blocks it gives up, the taken ones first, and the places it gets for them. */
interface Replacement { from: string[]; to: Span[] }

/**
 * What the trial does to one Todo. The placer may also move or drop its blocks on later days, such as a short one
 * whose work now fits with the rest. One that has ended held no time still to come, and is left for repair to clear.
 * Null when the Todo would end with less time, or with any of the new time on the lightened day or past its deadline.
 */
function replacementFor(day: Day, trial: PlacerResult, taken: readonly PlacerBlock[]): Replacement | null {
  const todoId = taken[0]!.todoId;
  const moves = trial.moves.filter((move) => move.todoId === todoId);
  const dropped = trial.removes.filter((remove) => remove.todoId === todoId);
  // The minute the placer counts as now: a block in its last minute is over to it.
  const now = Math.ceil(Date.parse(day.now) / MINUTE_MS);
  const ended = new Set(day.snapshot.blocks.filter((block) => toMin(block.end) <= now).map((block) => block.id));
  const from = [...taken.map((block) => block.id), ...[...moves, ...dropped].map((change) => change.blockId).filter((id) => !ended.has(id))];
  const to = [...trial.adds.filter((add) => add.todoId === todoId), ...moves]
    .map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start));
  const given = new Set(from);
  const before = day.snapshot.blocks.filter((block) => given.has(block.id)).reduce((sum, block) => sum + lengthOf(block), 0);
  const after = to.reduce((sum, span) => sum + lengthOf(span), 0);
  const due = day.result.deadlines.find((status) => status.todoId === todoId)?.dueAt;
  const inTime = to.every((span) => toMin(span.start) >= day.end && (due === undefined || toMin(span.end) <= toMin(due)));
  return after >= before && inTime ? { from, to } : null;
}

function applyReplacement(db: DatabaseType, set: ChangeSet, { from, to }: Replacement, done: Deferred): void {
  const blocks: WorkBlock[] = from.map((id) => readBlock(db, id)!);
  const { todoId } = blocks[0]!;
  const why = LIGHTENED;
  to.forEach(({ start, end }, index) => {
    const block = blocks[index];
    if (!block) {
      const row = insertBlock(db, set, { todoId, start, end, source: "placer", pinned: false, doneMin: 0, runId: null, reason: why });
      done.added.push({ blockId: row.id, todoId, start, end });
      return;
    }
    updateBlock(db, set, block, { ...block, start, end, reason: why, runId: null }, why);
    done.moved.push({ blockId: block.id, todoId, from: { start: block.start, end: block.end }, to: { start, end } });
  });
  for (const block of blocks.slice(to.length)) deleteBlock(db, set, block, why);
}

export interface DeferRequest { date: string; config: CalendarConfigSource; now: number }

/**
 * Move the lowest-priority movable work off a full day to later ones. A Todo that cannot go later and still keep its
 * deadline stays where it is, and the next candidate is tried in its place.
 */
export function deferDay(db: DatabaseType, set: ChangeSet, { date, config, now }: DeferRequest): Deferred {
  const day = dayOf(buildSnapshot(db, set.owner, config, undefined, now).snapshot, date, now);
  const done: Deferred = { date, moved: [], added: [] };
  const excess = excessOf(day);
  if (excess <= 0) return done;
  const stuck = new Set<string>();
  for (let taken = toMove(day, excess, stuck); taken.length > 0; taken = toMove(day, excess, stuck)) {
    const trial = trialWithout(day, taken);
    const plans = [...new Set(taken.map((block) => block.todoId))].map((todoId) => ({
      todoId,
      replacement: replacementFor(day, trial, taken.filter((block) => block.todoId === todoId).sort((a, b) => a.start.localeCompare(b.start))),
    }));
    const failed = plans.filter((plan) => !plan.replacement);
    if (failed.length === 0) {
      for (const plan of plans) applyReplacement(db, set, plan.replacement!, done);
      return done;
    }
    for (const plan of failed) stuck.add(plan.todoId);
  }
  throw new CalendarError(409, "calendar_nothing_to_defer", "Nothing on that day can move to a later one and still make its deadline");
}
