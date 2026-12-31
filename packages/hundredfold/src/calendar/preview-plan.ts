import type { Database as DatabaseType } from "better-sqlite3";
import { comingDays, previewId } from "./orders/coming.js";
import type { CalendarOrders, ComingDay } from "./orders/resolve.js";
import { handPlaced } from "./placer/pass.js";
import type { PlaceMode, PlacerSnapshot, PlacerStanding, PlacerTodo } from "./placer/types.js";
import { DEFAULT_FLEX_MIN } from "./preferred-time.js";
import { placeDays } from "./preview-orders.js";
import { periodEnd, type Series } from "./series.js";
import { placedTargets, previewKey, type PlannedTimes } from "./series-preview.js";
import type { CalendarConfigSource } from "./store.js";
import { addDays, localDate, zonedInstant } from "./time.js";

/**
 * Where each occurrence of a repeat with no fixed time is shown before its Todo exists, and the time its Todo takes when it
 * is made. The placer is given the occurrence as a Todo of its own (the one its repeat will make), and one pass over the
 * calendar as it is says where its work goes: at its preferred time where it has one, else the earliest free time in its
 * period. Nothing is stored. The pass is the placer's own, so a preview is where a Todo made now would be placed, and moves
 * as that would: when time is taken or freed, and when a re-plan reshuffles the work that is not pinned.
 *
 * The times are held back from other work (`PlacerSnapshot.reserved`) so a Todo placed meanwhile goes around them, and a Todo
 * made from a repeat takes the time its preview had (`PlacerTodo.keeps`) when it is still free. The orders between previews,
 * Todos and days at a fixed time are kept here as they are on the calendar (`preview-orders.ts`).
 */

export interface PreviewPlan {
  /** Each preview's time, by `previewKey`. */
  times: PlannedTimes;
  /** The time each Todo made from a repeat, and not placed yet, takes if it is free. */
  keeps: ReadonlyMap<string, ReadonlyArray<{ start: string; end: string }>>;
  /** The blocks of earlier Todos that the previews were planned behind, which the placement is to have as they are. */
  standing: readonly PlacerStanding[];
}

const NONE: PreviewPlan = { times: new Map(), keeps: new Map(), standing: [] };

export interface PlanInput {
  db: DatabaseType;
  owner: string;
  config: CalendarConfigSource;
  now: number;
  zone: string;
  /** The calendar as the placer reads it, before any preview is reserved. */
  base: PlacerSnapshot;
  mode: PlaceMode;
  /** The orders of the calendar with these days to come (`orders/resolve.ts`). */
  orders: (coming: readonly ComingDay[]) => CalendarOrders;
  /** The days at a fixed time, which hold their time already. */
  fixed: readonly ComingDay[];
  /** When the period of each made Todo of a repeat ends. */
  periodEnds: ReadonlyMap<string, string>;
  /** Set for the run that places work: an earlier Todo with no block is then placed first (research R3). */
  places?: boolean;
}

/** When a preview is "created": the start of its day, so a Todo made from it is ordered as the preview was. */
const createdFor = (date: string, zone: string): string => new Date(zonedInstant(date, "00:00", zone)).toISOString();

const LONG_AGO = "1970-01-01T00:00:00.000Z";
const FAR_OFF = "2200-01-01T00:00:00.000Z";

/** All the time outside a period: an occurrence is shown in its own, and gives no time to a day it is not for. */
function outside(first: string, end: number, zone: string): PlacerTodo["avoid"] {
  return [{ start: LONG_AGO, end: new Date(zonedInstant(first, "00:00", zone)).toISOString() }, { start: new Date(end).toISOString(), end: FAR_OFF }];
}

const preferredFrom = ({ template }: Series): Pick<PlacerTodo, "preferred"> =>
  (template.preferredTime ? { preferred: { time: template.preferredTime, flexMin: template.preferredFlexMin ?? DEFAULT_FLEX_MIN } } : {});

/** The Todo a repeat will make for the period that begins on `date`, as the placer is given it. */
function previewTodo(series: Series, date: string, input: PlanInput): PlacerTodo {
  const { template } = series;
  const { base, zone } = input;
  const schedules = new Set(base.schedules.map((schedule) => schedule.id));
  return {
    id: previewId(series.id, date),
    closed: false,
    autoSchedule: true,
    priority: template.priority ?? 2,
    createdAt: createdFor(date, zone),
    estimateMin: template.estimateMin ?? base.settings.defaultEstimateMin,
    estimateKind: template.estimateMin ? "confirmed" : "default",
    progressMin: 0,
    minChunkMin: template.minChunkMin ?? null,
    noChunks: template.noChunks ?? false,
    dailyCapMin: template.dailyCapMin ?? null,
    scheduleId: template.scheduleId && schedules.has(template.scheduleId) ? template.scheduleId : null,
    deadline: { due: { date: periodEnd(series, zone, date).lastDay }, kind: template.deadlineKind ?? "soft" },
    start: { date },
    fixed: null,
    ...preferredFrom(series),
    periodStart: date,
    periodEnd: new Date(periodEnd(series, zone, date).end).toISOString(),
    avoid: outside(date, periodEnd(series, zone, date).end, zone),
  };
}

/**
 * The Todos made from a repeat that have no block yet: each is placed as its preview would be, within its period. A period that has
 * gone by has no time left in it, and so gives no time to keep; one that is running has what is left of it.
 */
function madeNotPlaced(todos: readonly PlacerTodo[], base: PlacerSnapshot): PlacerTodo[] {
  const placed = new Set(base.blocks.map((block) => block.todoId));
  return todos.filter((todo) =>
    todo.periodStart !== undefined && !todo.closed && todo.autoSchedule && !todo.fixed
    && todo.sprintWait === undefined && !placed.has(todo.id));
}

/** The calendar the previews are placed in: what a re-plan keeps (a person's blocks and fixed times) or, for a repair, every block. */
function heldIn(base: PlacerSnapshot, todos: readonly PlacerTodo[], mode: PlaceMode): { blocks: PlacerSnapshot["blocks"]; todos: PlacerTodo[] } {
  const blocks = mode === "replan" ? base.blocks.filter((block) => handPlaced(block) || block.source === "fixed") : base.blocks;
  const owners = new Set(blocks.map((block) => block.todoId));
  return { blocks, todos: todos.filter((todo) => owners.has(todo.id)) };
}

/** The end of the day a made Todo's deadline falls on, which is the end of its period. */
const dueEnd = (todo: PlacerTodo, zone: string): number =>
  zonedInstant(addDays(todo.deadline && "date" in todo.deadline.due ? todo.deadline.due.date : todo.periodStart!, 1), "00:00", zone);

/**
 * Plan the occurrences to come, from today to the end of the planning horizon, for a calendar whose Todos are `todos`.
 * `base` is the snapshot without them.
 */
export function planPreviews(input: PlanInput, todos: readonly PlacerTodo[]): PreviewPlan {
  const { db, owner, config, now, zone, base, mode } = input;
  const today = localDate(now, zone);
  const targets = placedTargets({ db, owner, config, now, lastDate: addDays(today, base.settings.horizonDays - 1) });
  const made = madeNotPlaced(todos, base);
  if (targets.length === 0 && made.length === 0) return NONE;
  const held = heldIn(base, todos, mode);
  const found = input.orders([...input.fixed, ...comingDays(targets.map(({ series, date }) => ({ seriesId: series.id, date })))]);
  // A day that must come after a Todo that was skipped is not shown, and so is given no time.
  const dropped = new Set(found.dropped);
  const shown = targets.filter(({ series, date }) => !dropped.has(previewId(series.id, date)));
  const previews = shown.map(({ series, date }) => previewTodo(series, date, input));
  // A Todo made from a repeat is ordered as its preview was, so it comes out where its preview did.
  const asPreviews = made.map((todo) => ({
    ...todo, createdAt: createdFor(todo.periodStart!, zone), avoid: outside(todo.periodStart!, dueEnd(todo, zone), zone),
    ...(found.orders.length > 0 ? { periodEnd: input.periodEnds.get(todo.id) } : {}),
  }));
  const { spans, standing } = placeDays({
    base, held, days: previews, made: asPreviews, orders: found.orders, at: new Date(now).toISOString(), ...(input.places ? { trial: mode } : {}),
  });
  // Each is placed within its own period (`outside`), so what is found is where it is shown, and one with no room has none.
  const times = new Map(shown.flatMap(({ series, date }) => {
    const at = spans.get(previewId(series.id, date));
    return at ? [[previewKey(series.id, date), at] as const] : [];
  }));
  const keeps = new Map(made.flatMap((todo) => (spans.has(todo.id) ? [[todo.id, spans.get(todo.id)!] as const] : [])));
  return { times, keeps, standing };
}
