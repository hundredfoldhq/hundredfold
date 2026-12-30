import type { Database as DatabaseType } from "better-sqlite3";
import { startsEmployee } from "../series-start.js";
import { readSeries, type Series } from "../series.js";
import { readPlaces, type Places, type WaitGraph } from "./graph.js";
import { isSeriesId, memoById, readEdges, type Edge } from "./rows.js";
import { ordersSince } from "./schema.js";
import { todoReader, type OrderTodo, type Todos } from "./todos.js";

/**
 * Whether an order counts, worked out each time and never stored (data-model.md, "Whether an order counts"). The states
 * are tried in the order of that table and the first that holds is the order's.
 */

export type OrderState =
  | "gone" | "set_aside" | "takes_no_time" | "above_or_below" | "done" | "before_orders" | "not_planned" | "held" | "cancelled"
  | "loop" | "counts";

/** One end of an order: a Todo or a repeat, as it is now. */
export interface End {
  id: string;
  todo?: OrderTodo;
  series?: Series;
}

interface Asked { edge: Edge; later: End; earlier: End }

export interface World {
  db: DatabaseType;
  edges: readonly Edge[];
  places: Places;
  end(id: string): End | undefined;
  /** For reading many Todos at once before asking for each. */
  todos: Todos;
  /** `day` is one day's Todo of a later repeat, where the order is asked of that day. */
  stateOf(edge: Edge, day?: string): OrderState;
  /** Who waits for whom now, held and unplanned ones included: what a new order may not close into a loop. */
  waits(): WaitGraph;
}

interface Facts {
  places: Places;
  since: string;
  /** The later ends that have an order set by hand. */
  ordered: ReadonlySet<string>;
}

/** Whether a link's later Todo takes part in the calendar at all (FR-038). */
function takesPart({ ordered, places }: Facts, { id, todo }: End): boolean {
  return todo?.takesPart === true || ordered.has(id) || ordered.has(places.node(id));
}

const startsAnAgent = (end: End): boolean => end.series !== undefined && startsEmployee(end.series.template);
const isCancelled = (end: End): boolean => end.todo?.status === "cancelled";

type Test = (facts: Facts, asked: Asked) => boolean;

const RULES: ReadonlyArray<readonly [OrderState, Test]> = [
  ["gone", (_, { earlier }) => earlier.series !== undefined && earlier.series.endedAt !== null],
  ["set_aside", (_, { edge }) => edge.setAside],
  ["takes_no_time", (_, { later, earlier }) => startsAnAgent(later) || startsAnAgent(earlier)],
  ["above_or_below", ({ places }, { later, earlier }) => places.above(later.id, earlier.id)],
  ["done", (_, { earlier }) => earlier.todo?.status === "done"],
  ["before_orders", ({ since }, { edge, earlier }) => edge.kind === "blocked_by" && isCancelled(earlier) && (earlier.todo!.closedAt ?? "") < since],
  ["not_planned", (facts, { edge, later }) => edge.kind === "blocked_by" && !takesPart(facts, later)],
  ["held", (_, { edge, earlier }) => isCancelled(earlier) && edge.kind !== "after"],
  ["cancelled", (_, { earlier }) => isCancelled(earlier)],
];

/** The states that leave one waiting, or would the moment it is planned: what a new loop is judged against. */
const WAITS: ReadonlySet<OrderState> = new Set(["counts", "held", "not_planned"]);

const readEnd = (db: DatabaseType, todos: Todos) => (id: string): End | undefined => {
  if (isSeriesId(id)) {
    const series = readSeries(db, id);
    return series && { id, series };
  }
  const todo = todos.get(id);
  return todo && { id, todo };
};

/** A closed Todo waits for nothing. */
export const isOpen = (end: End): boolean => end.todo === undefined || (end.todo.status !== "done" && end.todo.status !== "cancelled");

/** An edge's two ends as the nodes of the graph. */
type Joined = (edge: Edge) => readonly [later: string, earlier: string];

/** Taking orders oldest first, the ones that close a loop: a newer one gives way, and counts again once the loop is gone. */
function closing(graph: WaitGraph, edges: readonly Edge[], joined: Joined): Set<Edge> {
  const found = new Set<Edge>();
  for (const edge of edges) {
    const [later, earlier] = joined(edge);
    if (graph.path(earlier, later)) found.add(edge);
    else graph.add(later, earlier);
  }
  return found;
}

/** The state by every rule but the loop's; `day` stands for the later one where it is one day of a repeat that is asked of. */
function judging(facts: Facts, end: (id: string) => End | undefined): (edge: Edge, day?: string) => OrderState {
  const judge = (edge: Edge, day?: string): OrderState => {
    const later = end(day ?? edge.later);
    const earlier = end(edge.earlier);
    if (!later || !earlier) return "gone";
    return RULES.find(([, holds]) => holds(facts, { edge, later, earlier }))?.[0] ?? "counts";
  };
  const judged = new Map<Edge, OrderState>();
  return (edge, day) => {
    if (day !== undefined) return judge(edge, day);
    let state = judged.get(edge);
    if (state === undefined) judged.set(edge, state = judge(edge));
    return state;
  };
}

/** `about` is a Todo whose links are wanted whatever its state. */
export function orderWorld(db: DatabaseType, now: number, about?: string): World {
  const edges = readEdges(db, about);
  const todos = todoReader(db, now);
  todos.load(edges.flatMap((edge) => [edge.later, edge.earlier]).filter((id) => !isSeriesId(id)));
  const ordered = new Set(edges.filter((edge) => edge.kind !== "blocked_by").map((edge) => edge.later));
  const facts: Facts = { places: readPlaces(db), since: ordersSince(db), ordered };
  const end = memoById(readEnd(db, todos));
  const apart = judging(facts, end);
  /** Each edge that waits for something, under its own nodes. */
  const waiting = (states: ReadonlySet<OrderState>) => edges.filter((edge) => states.has(apart(edge)) && isOpen(end(edge.later)!));
  const joined = (edge: Edge) => [facts.places.node(edge.later), facts.places.node(edge.earlier)] as const;

  let loops: Set<Edge> | undefined;
  const stateOf = (edge: Edge, day?: string): OrderState => {
    const state = apart(edge, day);
    if (state !== "counts") return state;
    loops ??= closing(facts.places.tree(), waiting(new Set(["counts"])), joined);
    return loops.has(edge) ? "loop" : "counts";
  };
  return {
    db,
    edges,
    places: facts.places,
    end,
    todos,
    stateOf,
    waits() {
      const graph = facts.places.tree();
      for (const edge of waiting(WAITS)) {
        if (stateOf(edge) !== "loop") graph.add(...joined(edge));
      }
      return graph;
    },
  };
}
