import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem, type WorkItem } from "../../work-items/store.js";
import type { PlacerDate, PlacerOrder } from "../placer/types.js";
import { readDateOnly } from "../precision.js";
import { periodEnd } from "../series.js";
import type { CalendarConfigSource } from "../store.js";
import { readScheduleFields, scheduleOwnerOf } from "../todo-schedule.js";
import { matchedDay, repeatDays, type RepeatDays } from "./pairs.js";
import { ownerReadsEndOf, type ReadsEnd } from "./readers.js";
import { isSeriesId, type Edge } from "./rows.js";
import { orderWorld, type World } from "./states.js";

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
}

type Facts = PlacerOrder | "dropped" | undefined;
type Base = Pick<PlacerOrder, "later" | "earlier" | "must"> & Partial<Pick<PlacerOrder, "pair" | "laterStart">>;

const isOpen = (item: WorkItem): boolean => item.status !== "done" && item.status !== "cancelled";

function calendarOf(db: DatabaseType, item: WorkItem): string {
  return scheduleOwnerOf(readScheduleFields(db, item.id), item);
}

const OCCURRENCES_SQL = "SELECT todo_id AS todoId, period_start AS date FROM calendar_occurrences WHERE series_id = ? AND closed_at IS NULL ORDER BY period_start";

/** The open Todos of this calendar an order's later end stands for, and its coming days. */
function subjectsOf({ db, owner, coming }: OrdersQuery, later: string): Subject[] {
  const here = (todoId: string): boolean => {
    const item = getWorkItem(todoId);
    return item !== undefined && isOpen(item) && calendarOf(db, item) === owner;
  };
  if (!isSeriesId(later)) return here(later) ? [{ id: later, todoId: later }] : [];
  const made = (db.prepare(OCCURRENCES_SQL).all(later) as Array<{ todoId: string; date: string }>)
    .filter(({ todoId }) => here(todoId)).map(({ todoId, date }) => ({ id: todoId, todoId, date }));
  const toCome = (coming ?? []).filter((day) => day.seriesId === later).map(({ id, date, start }) => ({ id, date, start }));
  return [...made, ...toCome];
}

function runFor(query: OrdersQuery, world: World): Run {
  const days = new Map<string, RepeatDays>();
  const subjects = new Map<string, readonly Subject[]>();
  return {
    ...query,
    world,
    reads: ownerReadsEndOf(query.db, query.owner),
    days(seriesId) {
      let known = days.get(seriesId);
      if (!known) days.set(seriesId, known = repeatDays(query, world.end(seriesId)!.series!));
      return known;
    },
    subjects(later) {
      let known = subjects.get(later);
      if (!known) subjects.set(later, known = subjectsOf(query, later));
      return known;
    },
  };
}

/** The later one gets no time: under "Must come after" it says so, under "Comes after" there is no order at all. */
const held = (base: Base): Facts => (base.must ? { ...base, members: [], hold: true } : undefined);

const SUB_TODOS_SQL = `WITH RECURSIVE below(id, status) AS (
    SELECT id, status FROM work_items WHERE parent_id = @id
    UNION SELECT w.id, w.status FROM work_items w JOIN below b ON w.parent_id = b.id)
  SELECT id FROM below WHERE status NOT IN ('done', 'cancelled') ORDER BY id`;

/** Whether a Todo has time, or work to give time to, of its own. */
function hasWork(db: DatabaseType, todoId: string): boolean {
  const fields = readScheduleFields(db, todoId);
  return fields.autoSchedule || fields.fixedStart !== null || fields.estimateMin !== null
    || db.prepare("SELECT 1 FROM calendar_work_blocks WHERE todo_id = ? LIMIT 1").get(todoId) !== undefined;
}

/** The Todos whose work is the earlier one's: it cannot be done before its open sub-Todos (FR-019). */
function workOf(db: DatabaseType, item: WorkItem): WorkItem[] {
  const below = (db.prepare(SUB_TODOS_SQL).pluck().all({ id: item.id }) as string[]).flatMap((id) => getWorkItem(id) ?? []);
  const onlyBelow = !hasWork(db, item.id) && below.some((sub) => hasWork(db, sub.id));
  return onlyBelow ? below : [item, ...below];
}

/** Whether the planned time of the earlier one, which is here, has ended (FR-021, research R5). */
function hadTurn({ db, owner, now }: Run, earlier: string, members: readonly string[]): boolean {
  if (members.length === 0) return false;
  if (db.prepare("SELECT 1 FROM calendar_turns WHERE todo_id = ?").get(earlier)) return true;
  const ends = db.prepare(`SELECT "end" FROM calendar_work_blocks WHERE owner = ? AND todo_id IN (SELECT value FROM json_each(?))`)
    .pluck().all(owner, JSON.stringify(members)) as string[];
  return ends.length > 0 && ends.every((end) => Date.parse(end) <= now);
}

function dueOf(db: DatabaseType, item: WorkItem): { due?: PlacerDate } {
  if (!item.dueAt) return {};
  return { due: readDateOnly(db, item.id).due ? { date: item.dueAt.slice(0, 10) } : { at: item.dueAt } };
}

/** The facts of an earlier Todo, for a later one of this calendar. */
function todoFacts(run: Run, item: WorkItem, base: Base): Facts {
  if (!run.reads(item.id)) return held(base);
  const work = workOf(run.db, item);
  const members = work.filter((one) => run.reads(one.id) && calendarOf(run.db, one) === run.owner).map((one) => one.id);
  if (base.pair && !base.must && hadTurn(run, item.id, members)) return undefined;
  return { ...base, members, ...(members.length < work.length ? { partial: true } : {}), ...dueOf(run.db, item) };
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
  const item = getWorkItem(todoId);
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
  return pair ? pairFacts(run, edge, subject, base) : todoFacts(run, run.world.end(edge.earlier)!.todo!, base);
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

/** The orders that count on one calendar. Nothing at all is read for a company with no order and no link. */
export function calendarOrders(query: OrdersQuery): CalendarOrders {
  const result: CalendarOrders = { orders: [], dropped: [] };
  const world = orderWorld(query.db);
  if (world.edges.length === 0) return result;
  const run = runFor(query, world);
  for (const edge of world.edges) {
    for (const subject of run.subjects(edge.later)) {
      const facts = factsFor(run, edge, subject);
      if (facts === "dropped") result.dropped.push(subject.id);
      else if (facts) result.orders.push(facts);
    }
  }
  return { ...result, orders: onePerPair(result.orders) };
}
