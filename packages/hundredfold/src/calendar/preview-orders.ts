import { plannedSpans, trialBlocks } from "./placer/place.js";
import type { PlaceMode, PlacerOrder, PlacerSnapshot, PlacerStanding, PlacerTodo } from "./placer/types.js";

/**
 * Where the days of repeats to come go beside the orders (specs/024-calendar-order, research R3). They are planned before the
 * calendar itself and their time reserved, so a Todo one of them waits for that has no block yet is missing there: it is placed
 * first, without the days that wait for it, and its blocks then stand while they are planned and while the calendar is.
 */

export type Spans = ReadonlyMap<string, ReadonlyArray<{ start: string; end: string }>>;

export interface DaysPlacement {
  /** The calendar as the placer reads it, with its own orders. */
  base: PlacerSnapshot;
  /** What of the calendar the days are planned among. */
  held: { blocks: PlacerSnapshot["blocks"]; todos: readonly PlacerTodo[] };
  /** The days to come, and the made Todos planned as they are. */
  days: readonly PlacerTodo[];
  made: readonly PlacerTodo[];
  /** The orders among all of these. */
  orders: readonly PlacerOrder[];
  at: string;
  /** Set for the run that places work; a reader is shown the days as the blocks stand. */
  trial?: PlaceMode;
}

export interface PlacedDays {
  spans: Spans;
  standing: readonly PlacerStanding[];
}

const byLater = (orders: readonly PlacerOrder[]): Map<string, PlacerOrder[]> => {
  const found = new Map<string, PlacerOrder[]>();
  for (const order of orders) found.set(order.later, [...(found.get(order.later) ?? []), order]);
  return found;
};

interface Extra {
  days: readonly PlacerTodo[];
  made: readonly PlacerTodo[];
  todos?: readonly PlacerTodo[];
  standing?: readonly PlacerStanding[];
}

function spansOf({ base, held, orders, at }: DaysPlacement, { days, made, todos = [], standing = [] }: Extra): Spans {
  const { orders: _calendar, ...rest } = base;
  const ids = new Set([...days, ...made].map((todo) => todo.id));
  return plannedSpans({
    ...rest, blocks: held.blocks, todos: [...held.todos, ...todos, ...days, ...made],
    ...(orders.length > 0 ? { orders } : {}), ...(standing.length > 0 ? { standing } : {}),
  }, at, ids);
}

/** The Todos the days wait for, directly or through others, that have nothing in the days' placement to wait behind. */
function missing({ base, held, days, made, orders }: DaysPlacement): PlacerTodo[] {
  const here = new Set([...held.todos, ...made].map((todo) => todo.id));
  const todos = new Map(base.todos.map((todo) => [todo.id, todo]));
  const behind = byLater(orders);
  const found = new Map<string, PlacerTodo>();
  const from = new Set([...days, ...made].map((todo) => todo.id));
  // Grows while it is walked, so what a Todo waits for is followed too.
  for (const id of from) {
    for (const member of (behind.get(id) ?? []).flatMap((order) => order.members)) {
      from.add(member);
      const todo = todos.get(member);
      if (todo && !here.has(member) && todo.autoSchedule && !todo.closed && !todo.fixed && todo.sprintWait === undefined) found.set(member, todo);
    }
  }
  return [...found.values()];
}

/** The ids that wait for one of `ids`, directly or through others, those included. */
function waitingFor(ids: Iterable<string>, orders: readonly PlacerOrder[]): Set<string> {
  const found = new Set(ids);
  for (let grown = true; grown;) {
    grown = false;
    for (const order of orders) {
      if (found.has(order.later) || !order.members.some((member) => found.has(member))) continue;
      found.add(order.later);
      grown = true;
    }
  }
  return found;
}

/** The blocks the calendar gives these Todos when the days that wait for them are not there. */
function standingFor(placement: DaysPlacement, wanted: readonly PlacerTodo[], mode: PlaceMode): PlacerStanding[] {
  const { base, days, made, orders, at } = placement;
  const waiting = waitingFor(wanted.map((todo) => todo.id), orders);
  const free = { days: days.filter((day) => !waiting.has(day.id)), made: made.filter((todo) => !waiting.has(todo.id)) };
  const spans = spansOf(placement, free);
  const reserved = [...(base.reserved ?? []), ...free.days.flatMap((day) => spans.get(day.id) ?? [])];
  const todos = base.todos.map((todo) => (spans.has(todo.id) ? { ...todo, keeps: spans.get(todo.id) } : todo));
  const ids = new Set(wanted.map((todo) => todo.id));
  return trialBlocks({ ...base, todos, ...(reserved.length > 0 ? { reserved } : {}) }, at, mode).filter((block) => ids.has(block.todoId));
}

export function placeDays(placement: DaysPlacement): PlacedDays {
  const { days, made, trial } = placement;
  const wanted = trial ? missing(placement) : [];
  const standing = wanted.length > 0 ? standingFor(placement, wanted, trial!) : [];
  return { spans: spansOf(placement, { days, made, todos: wanted, standing }), standing };
}
