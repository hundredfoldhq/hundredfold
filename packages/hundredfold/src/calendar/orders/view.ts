import type { Database as DatabaseType } from "better-sqlite3";
import type { Series } from "../series.js";
import type { CalendarConfigSource } from "../store.js";
import { matchedDay, repeatDays, waitingDay, type RepeatDays } from "./pairs.js";
import { boardsOfEnds, markHeard, type ReadsEnd } from "./readers.js";
import { hiddenLinkId, isSeriesId, linkId, type Edge, type EdgeKind } from "./rows.js";
import { skipsOf } from "./skips.js";
import { isOpen, orderWorld, type OrderState, type World } from "./states.js";

/** What one reader is told of the orders of a Todo or a repeat (contracts/http.md, "Reading"). */

export type EndRef =
  | { type: "todo"; id: string; title: string; status: string }
  | { type: "series"; id: string; title: string };

interface Entry {
  id: string;
  kind: EdgeKind;
  state: OrderState;
  /** On a day's Todo, an order of its repeat: it is changed there. */
  from?: "series";
}

export type AfterEntry = Entry & { earlier: EndRef | null };
export type BeforeEntry = Entry & { later: EndRef };

export interface OrdersReply {
  after: AfterEntry[];
  before: BeforeEntry[];
  /** It is open and waits for one that was cancelled, and a person is to choose. */
  held: boolean;
}

export const NO_ORDERS: OrdersReply = { after: [], before: [], held: false };

export interface ViewQuery {
  db: DatabaseType;
  config: CalendarConfigSource;
  now: number;
  /** What this reader reads of an end. */
  reads: ReadsEnd;
  /** Set for a session, which is marked with the private boards whose titles it is told. */
  sessionId?: string;
}

interface Telling extends ViewQuery {
  world: World;
  days(seriesId: string): RepeatDays;
  /** The end as this reader is told it, or null for one they may not open. */
  ref(id: string): EndRef | null;
}

export function refOf(world: World, id: string): EndRef | null {
  const end = world.end(id);
  if (!end) return null;
  if (end.series) return { type: "series", id, title: end.series.template.title };
  return { type: "todo", id, title: end.todo!.title, status: end.todo!.status };
}

function telling(query: ViewQuery, world: World, told: Set<string>): Telling {
  const days = new Map<string, RepeatDays>();
  return {
    ...query,
    world,
    days(seriesId) {
      let known = days.get(seriesId);
      if (!known) days.set(seriesId, known = repeatDays(query, world.end(seriesId)!.series!));
      return known;
    },
    ref(id) {
      const ref = query.reads(id) ? refOf(world, id) : null;
      if (ref) told.add(id);
      return ref;
    },
  };
}

/** An order's name for this reader. A link's says its earlier Todo, so it gives way where that may not be opened. */
function nameOf(edge: Edge, readable: boolean): string {
  if (edge.kind !== "blocked_by") return edge.id;
  return readable ? linkId(edge.earlier) : hiddenLinkId(edge.createdAt);
}

const entry = (tell: Telling, edge: Edge, state: OrderState): Entry => ({ id: nameOf(edge, tell.reads(edge.earlier)), kind: edge.kind, state });

/** An order as the later one it is set on has it. */
const afterEntry = (tell: Telling, edge: Edge): AfterEntry => ({ ...entry(tell, edge, tell.world.stateOf(edge)), earlier: tell.ref(edge.earlier) });

/** One day of a repeat's Todo. */
interface Day { seriesId: string; date: string; todoId: string }

function dayOf({ db }: ViewQuery, todoId: string): Day | undefined {
  const row = db.prepare("SELECT series_id AS seriesId, period_start AS date FROM calendar_occurrences WHERE todo_id = ?").get(todoId) as
    Omit<Day, "todoId"> | undefined;
  return row && { ...row, todoId };
}

/** The Todo of one day of a repeat that exists, else the repeat itself. */
const dayOrRepeat = (days: RepeatDays, date: string | undefined): string => (date === undefined ? undefined : days.todoOn(date)) ?? days.series.id;

/** Between two repeats it is each pair's earlier Todo that is done or cancelled, not the order. */
function pairState(tell: Telling, state: OrderState, earlier: string): OrderState {
  const status = isSeriesId(earlier) ? undefined : tell.world.end(earlier)?.todo?.status;
  return state === "counts" && (status === "done" || status === "cancelled") ? status : state;
}

/** A repeat's order as one day's Todo has it, naming the day of the earlier repeat that day waits for. */
function dayAfter(tell: Telling, edge: Edge, day: Day): AfterEntry {
  const state = tell.world.stateOf(edge, day.todoId);
  let earlier = edge.earlier;
  if (isSeriesId(earlier) && state !== "gone") {
    const days = tell.days(earlier);
    earlier = dayOrRepeat(days, matchedDay(tell.days(edge.later), days, day.date));
  }
  // A repeat the reader may not open keeps its days with it.
  const shown = tell.reads(edge.earlier) ? tell.ref(earlier) : null;
  // Whether that day's Todo was done is told only with the Todo.
  return { ...entry(tell, edge, shown && isSeriesId(edge.earlier) ? pairState(tell, state, earlier) : state), earlier: shown, from: "series" };
}

interface Waiting { later: string; state: OrderState; from?: "series" }

function beforeEntry(tell: Telling, edge: Edge, { later, state, from }: Waiting): BeforeEntry[] {
  const ref = tell.ref(later);
  return ref ? [{ ...entry(tell, edge, state), later: ref, ...(from ? { from } : {}) }] : [];
}

/** The order as it stands, naming the later one it is set on. */
const asSet = (tell: Telling, edge: Edge): Waiting => ({ later: edge.later, state: tell.world.stateOf(edge) });

/** A repeat that was deleted is not listed as waiting. */
const isEnded = (tell: Telling, id: string): boolean => Boolean(tell.world.end(id)?.series?.endedAt);

/** The orders of a day's repeat where it is the earlier one, naming the later day that waits for this one. */
function dayBefore(tell: Telling, edge: Edge, day: Day): BeforeEntry[] {
  if (!isSeriesId(edge.later) || isEnded(tell, edge.later)) return [];
  const [later, earlier] = [tell.days(edge.later), tell.days(day.seriesId)];
  const date = waitingDay(later, earlier, day.date);
  const waiting = dayOrRepeat(later, date);
  if (!tell.reads(edge.later)) return [];
  // Judged as the later day's Todo has it, so that both sides of a pair say the same.
  const state = tell.world.stateOf(edge, isSeriesId(waiting) ? undefined : waiting);
  return beforeEntry(tell, edge, { later: waiting, state: date === undefined ? state : pairState(tell, state, day.todoId), from: "series" });
}

/** `open` is false of a Todo that is done or cancelled: nothing is left to choose for it. */
const replyOf = (after: AfterEntry[], before: BeforeEntry[], open = true): OrdersReply => (
  { after, before, held: open && after.some((one) => one.state === "held") }
);

function todoReply(tell: Telling, todoId: string): OrdersReply {
  const day = dayOf(tell, todoId);
  const of = (end: (edge: Edge) => string, id: string | undefined) => (id === undefined ? [] : tell.world.edges.filter((edge) => end(edge) === id));
  const after = [
    ...of((edge) => edge.later, todoId).map((edge) => afterEntry(tell, edge)),
    ...of((edge) => edge.later, day?.seriesId).map((edge) => dayAfter(tell, edge, day!)),
  ];
  const before = [
    ...of((edge) => edge.earlier, todoId).flatMap((edge) => (isEnded(tell, edge.later) ? [] : beforeEntry(tell, edge, asSet(tell, edge)))),
    ...of((edge) => edge.earlier, day?.seriesId).flatMap((edge) => dayBefore(tell, edge, day!)),
  ];
  const self = tell.world.end(todoId);
  return replyOf(after, before, self !== undefined && isOpen(self));
}

function seriesReply(tell: Telling, series: Series): OrdersReply {
  const after = tell.world.edges.filter((edge) => edge.later === series.id).map((edge) => afterEntry(tell, edge));
  const before = tell.world.edges.filter((edge) => edge.earlier === series.id && !isEnded(tell, edge.later))
    .flatMap((edge) => beforeEntry(tell, edge, asSet(tell, edge)));
  return replyOf(after, before);
}

export interface OrdersViewer {
  ofTodo(todoId: string): OrdersReply;
  ofSeries(series: Series): OrdersReply;
  /**
   * A repeat's listed days, each that is dropped for an earlier Todo saying which as `skippedFor`, told as `earlier` is:
   * null for one this reader may not open.
   */
  ofDays<T extends { todoId: string; status: string | null }>(days: T[]): Array<T & { skippedFor?: EndRef | null }>;
}

/** The orders as one reader is told them, read once for all the Todos and repeats of one reply. */
export function ordersViewer(query: ViewQuery): OrdersViewer {
  let shared: World | undefined;
  // A repeat has no links, so one reading serves every series of a list.
  const forRepeats = (): World => (shared ??= orderWorld(query.db, query.now));
  const heard = <T>(world: World, read: (tell: Telling) => T): T => {
    const ids = new Set<string>();
    const reply = read(telling(query, world, ids));
    if (query.sessionId) markHeard(query.db, query.sessionId, boardsOfEnds(query.db, [...ids]));
    return reply;
  };
  const told = (world: World, read: (tell: Telling) => OrdersReply): OrdersReply =>
    (world.edges.length === 0 ? NO_ORDERS : heard(world, read));
  return {
    ofTodo: (todoId) => told(orderWorld(query.db, query.now, todoId), (tell) => todoReply(tell, todoId)),
    ofSeries: (series) => told(forRepeats(), (tell) => seriesReply(tell, series)),
    ofDays(days) {
      const cancelled = days.filter((day) => day.status === "cancelled").map((day) => day.todoId);
      const skips = cancelled.length === 0 ? [] : skipsOf(query.db, cancelled);
      if (skips.length === 0) return days;
      // The order may be gone since, so this asks whether or not there is one.
      const world = forRepeats();
      world.todos.load(skips.map((skip) => skip.earlier));
      return heard(world, (tell) => {
        // As for an order: a repeat the reader may not open keeps its days with it.
        const earlier = new Map(skips.map((skip) =>
          [skip.todoId, skip.earlierRepeat === null || tell.reads(skip.earlierRepeat) ? tell.ref(skip.earlier) : null]));
        return days.map((day) => (earlier.has(day.todoId) ? { ...day, skippedFor: earlier.get(day.todoId)! } : day));
      });
    },
  };
}
