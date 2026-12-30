import type { Database as DatabaseType } from "better-sqlite3";
import type { PlacerDate, PlacerOrder } from "../placer/types.js";
import { periodEnd } from "../series.js";
import type { CalendarConfigSource } from "../store.js";
import { matchedDay, repeatDays, type RepeatDays } from "./pairs.js";
import { ownerReadsEndOf, type ReadsEnd } from "./readers.js";
import { isSeriesId, memoById, type Edge } from "./rows.js";
import { orderWorld, type World } from "./states.js";
import type { OrderTodo } from "./todos.js";

/**
 * The rows, links, sub-Todos and matched days of one calendar, as the facts the placer is given. What a person may not
 * read, and whose calendar is whose, is settled here: the placer gets only orders that count.
 */

/** A day of a repeat that the caller plans and that has no Todo yet, under the id the placer knows it by. */
export interface ComingDay {
  id: string;
  seriesId: string;
  date: string;
  /** The time reserved for it, for a repeat with a fixed time. */
  start?: string;
  end?: string;
}

export interface OrdersQuery {
  db: DatabaseType;
  config: CalendarConfigSource;
  /** The calendar, as `scheduleOwnerOf` names it. */
  owner: string;
  now: number;
  coming?: readonly ComingDay[];
}

export interface CalendarOrders {
  orders: PlacerOrder[];
  /** Coming days that are not to be shown: the earlier Todo each must come after was skipped or cancelled. */
  dropped: string[];
}

/** One later one of the calendar: a Todo, or a coming day. */
interface Subject {
  id: string;
  todoId?: string;
  date?: string;
  start?: string;
}

interface Run extends OrdersQuery {
  world: World;
  reads: ReadsEnd;
  days(seriesId: string): RepeatDays;
  subjects(later: string): readonly Subject[];
  work(earlier: string): readonly OrderTodo[];
}

type Facts = PlacerOrder | "dropped" | undefined;
type Base = Pick<PlacerOrder, "later" | "earlier" | "must"> & Partial<Pick<PlacerOrder, "pair" | "laterStart">>;

const isOpen = ({ status }: OrderTodo): boolean => status !== "done" && status !== "cancelled";

const OCCURRENCES_SQL = "SELECT todo_id AS todoId, period_start AS date FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL ORDER BY period_start";

/** The open Todos of this calendar an order's later end stands for, and its coming days. */
function subjectsOf({ db, owner, coming }: OrdersQuery, world: World, later: string): Subject[] {
  const here = (todoId: string): boolean => {
    const todo = world.todos.get(todoId);
    return todo !== undefined && isOpen(todo) && todo.calendar === owner;
  };
  if (!isSeriesId(later)) return here(later) ? [{ id: later, todoId: later }] : [];
  const rows = db.prepare(OCCURRENCES_SQL).all(later) as Array<{ todoId: string; date: string }>;
  world.todos.load(rows.map((row) => row.todoId));
  const made = rows.filter(({ todoId }) => here(todoId)).map(({ todoId, date }) => ({ id: todoId, todoId, date }));
  const toCome = (coming ?? []).filter((day) => day.seriesId === later).map(({ id, date, start }) => ({ id, date, start }));
  return [...made, ...toCome];
}

/** The Todos whose work is the earlier one's: it cannot be done before its open sub-Todos (FR-019). */
function workOf(world: World, earlier: string): OrderTodo[] {
  const item = world.todos.get(earlier)!;
  const ids = world.places.openBelow(earlier);
  world.todos.load(ids);
  const below = ids.flatMap((id) => world.todos.get(id) ?? []);
  const onlyBelow = !item.hasWork && below.some((sub) => sub.hasWork);
  return onlyBelow ? below : [item, ...below];
}

/** What is read once, however many sets of coming days are asked about. */
type Shared = Pick<Run, "world" | "reads" | "days" | "work">;

function sharedBy(query: Omit<OrdersQuery, "coming">, world: World): Shared {
  return {
    world,
    reads: memoById(ownerReadsEndOf(query.db, query.owner)),
    days: memoById((seriesId) => repeatDays(query, world.end(seriesId)!.series!)),
    work: memoById((earlier) => workOf(world, earlier)),
  };
}

/** The later one gets no time: under "Must come after" it says so, under "Comes after" there is no order at all. */
const held = (base: Base): Facts => (base.must ? { ...base, members: [], hold: true } : undefined);

/** Whether the planned time of the earlier one, which is here, has ended (FR-021, research R5). */
function hadTurn({ db, owner, now }: Run, earlier: string, members: readonly string[]): boolean {
  if (members.length === 0) return false;
  if (db.prepare("SELECT 1 FROM calendar_turns WHERE todo_id = ?").get(earlier)) return true;
  const ends = db.prepare(`SELECT "end" FROM calendar_work_blocks WHERE owner = ? AND todo_id IN (SELECT value FROM json_each(?))`)
    .pluck().all(owner, JSON.stringify(members)) as string[];
  return ends.length > 0 && ends.every((end) => Date.parse(end) <= now);
}

function dueOf({ dueAt, dueDateOnly }: OrderTodo): { due?: PlacerDate } {
  if (!dueAt) return {};
  return { due: dueDateOnly ? { date: dueAt.slice(0, 10) } : { at: dueAt } };
}

/** The facts of an earlier Todo, for a later one of this calendar. */
function todoFacts(run: Run, item: OrderTodo, base: Base): Facts {
  if (!run.reads(item.id)) return held(base);
  const work = run.work(item.id);
  const members = work.filter((one) => run.reads(one.id) && one.calendar === run.owner).map((one) => one.id);
  if (base.pair && !base.must && hadTurn(run, item.id, members)) return undefined;
  return { ...base, members, ...(members.length < work.length ? { partial: true } : {}), ...dueOf(item) };
}

/** A matched day with no Todo yet: the day the caller plans for it, or else one that is open with no time (research R4). */
function comingFacts(run: Run, date: string, base: Base): Facts {
  const { series, zone } = run.days(base.earlier);
  const found = run.coming?.find((day) => day.seriesId === series.id && day.date === date);
  const due = { date: periodEnd(series, zone, date).lastDay };
  if (!found) return { ...base, members: [], partial: true, due };
  if (found.end) return { ...base, earlier: found.id, members: [], plannedUntil: found.end, due };
  return { ...base, earlier: found.id, members: [found.id], due };
}

/** The facts of the earlier repeat's day matched with one day of the later repeat. */
function pairFacts(run: Run, edge: Edge, subject: Subject, base: Base): Facts {
  if (!run.reads(edge.earlier)) return held(base);
  const earlier = run.days(edge.earlier);
  const date = matchedDay(run.days(edge.later), earlier, subject.date!);
  if (date === undefined) return undefined;
  const todoId = earlier.todoOn(date);
  if (todoId === undefined) return comingFacts(run, date, base);
  const item = run.world.todos.get(todoId);
  if (!item || item.status === "done") return undefined;
  // A day that must come after a cancelled one goes with it: one with a Todo is skipped by the sweep, one to come is not shown.
  if (item.status === "cancelled") return base.must && !subject.todoId ? "dropped" : undefined;
  return todoFacts(run, item, { ...base, earlier: todoId });
}

function factsFor(run: Run, edge: Edge, subject: Subject): Facts {
  const state = run.world.stateOf(edge, subject.todoId);
  const pair = isSeriesId(edge.later) && isSeriesId(edge.earlier);
  const base: Base = {
    later: subject.id, earlier: edge.earlier, must: edge.kind !== "after",
    ...(pair ? { pair: true } : {}), ...(subject.start ? { laterStart: subject.start } : {}),
  };
  if (state === "held") return { ...base, members: [], hold: true };
  if (state !== "counts") return undefined;
  return pair ? pairFacts(run, edge, subject, base) : todoFacts(run, run.world.todos.get(edge.earlier)!, base);
}

/** Where either gives no time there is none; else both say the same of the earlier one. */
function both(one: PlacerOrder, other: PlacerOrder): PlacerOrder {
  const must = one.must || other.must;
  // A missed pair gives no time where it must (FR-016), which a link between the same two does not ask of it.
  const pair = must ? (one.must && one.pair) || (other.must && other.pair) : one.pair || other.pair;
  const { pair: _, ...facts } = other.hold ? other : one;
  return { ...facts, must, ...(pair ? { pair } : {}) };
}

/** One entry for each later one and earlier one, whatever stands between them (data-model.md). */
function onePerPair(entries: readonly PlacerOrder[]): PlacerOrder[] {
  const found = new Map<string, PlacerOrder>();
  for (const entry of entries) {
    const key = `${entry.later}\n${entry.earlier}`;
    const known = found.get(key);
    found.set(key, known ? both(known, entry) : entry);
  }
  return [...found.values()];
}

/** A day to come that must come after one that is not shown is not shown either, and nothing is ordered against one that is not. */
function withoutDropped({ orders, dropped }: CalendarOrders, coming: ReadonlySet<string>): CalendarOrders {
  const gone = new Set(dropped);
  if (gone.size === 0) return { orders, dropped };
  for (;;) {
    const next = orders.filter((order) => order.must && gone.has(order.earlier) && coming.has(order.later) && !gone.has(order.later));
    if (next.length === 0) break;
    next.forEach((order) => gone.add(order.later));
  }
  return { orders: orders.filter((order) => !gone.has(order.later) && !gone.has(order.earlier)), dropped: [...gone] };
}

function ordersFor(run: Run): CalendarOrders {
  const result: CalendarOrders = { orders: [], dropped: [] };
  for (const edge of run.world.edges) {
    for (const subject of run.subjects(edge.later)) {
      const facts = factsFor(run, edge, subject);
      if (facts === "dropped") result.dropped.push(subject.id);
      else if (facts) result.orders.push(facts);
    }
  }
  const coming = new Set((run.coming ?? []).map((day) => day.id));
  return withoutDropped({ ...result, orders: onePerPair(result.orders) }, coming);
}

/**
 * The orders that count on one calendar, for whichever days to come the caller plans: what is read of the Todos is read
 * once for all of them. Nothing at all is read for a company with no order and no link.
 */
export function orderReader(query: Omit<OrdersQuery, "coming">): (coming?: readonly ComingDay[]) => CalendarOrders {
  const world = orderWorld(query.db, query.now);
  if (world.edges.length === 0) return () => ({ orders: [], dropped: [] });
  const shared = sharedBy(query, world);
  return (coming) => {
    const asked = { ...query, coming };
    return ordersFor({ ...asked, ...shared, subjects: memoById((later) => subjectsOf(asked, world, later)) });
  };
}

export const calendarOrders = (query: OrdersQuery): CalendarOrders => orderReader(query)(query.coming);
