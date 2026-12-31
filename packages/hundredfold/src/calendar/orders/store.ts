import type { Database as DatabaseType } from "better-sqlite3";
import type { ChangeSet } from "../changes.js";
import { CalendarError } from "../request.js";
import { startsEmployee } from "../series-start.js";
import type { OrderOp } from "./ops.js";
import { boardsOfEnds, type ReadsEnd } from "./readers.js";
import {
  countAgain, deleteOrder, hiddenLinkId, insertOrder, isSeriesId, linksOfLater, orderBetween, orderById, setAsideEdge, updateOrder,
  type Edge, type EdgeKind, type OrderKind, type Who,
} from "./rows.js";
import { orderWorld, type World } from "./states.js";

/**
 * The operations on the orders of one later one, and what is written of each to the change log. All of a body's are done
 * in the caller's transaction, so a refusal of one leaves none done.
 */

/** Why an operation is refused. `boards` are those whose titles its words name, for whoever is told them. */
export class OrderRefusal extends CalendarError {
  constructor(status: number, code: string, message: string, readonly boards: readonly string[] = []) {
    super(status, code, message);
  }
}

export interface OrderWriter {
  /** As the calendar records the actor. */
  actor: string;
  /** What the caller reads of an earlier end. */
  reads: ReadsEnd;
  /** What the owner of the later one's calendar reads of it. */
  ownerReads: ReadsEnd;
  /** The code a bad body is refused with on this route. */
  invalidCode: "calendar_invalid" | "todo_invalid_patch";
}

export interface OrderChange {
  /** The order as the change log names it, which never says the earlier one. */
  order: string;
  kind: EdgeKind;
  op: "set" | "remove" | "set_aside" | "count";
  /** For telling its end that it changed; never written down. */
  earlier: string;
}

interface Writing extends OrderWriter {
  db: DatabaseType;
  later: string;
  who: Who;
}

const invalid = (w: Writing, message: string) => new OrderRefusal(400, w.invalidCode, message);

const changeOf = (edge: Pick<Edge, "id" | "kind" | "createdAt" | "earlier">, op: OrderChange["op"]): OrderChange =>
  ({ order: edge.kind === "blocked_by" ? hiddenLinkId(edge.createdAt) : edge.id, kind: edge.kind, op, earlier: edge.earlier });

/** One the caller, or the calendar's owner, may not read is answered as one that does not exist. */
function requireReadable(w: Writing, earlier: string): void {
  if (earlier === w.later) throw invalid(w, "An order cannot name the same one at both ends");
  if (!w.reads(earlier) || !w.ownerReads(earlier)) throw new OrderRefusal(404, "calendar_not_found", "No such Todo or repeating Todo");
}

/* ── Loops ──────────────────────────────────────────────────────────────────── */

/** An end as a refusal names it: not at all to a caller who may not read it. */
function nameOf(w: Writing, world: World, id: string): string {
  const end = w.reads(id) ? world.end(id) : undefined;
  if (!end) return "a Todo you can't open";
  return end.series ? end.series.template.title : `${id} ${end.todo!.title}`;
}

/** Refuse to make the later one wait for `earlier` when that one already waits for it. */
function refuseLoop(w: Writing, world: World, earlier: string): void {
  const way = world.waits().path(world.places.node(earlier), world.places.node(w.later));
  if (!way) return;
  const ends = [w.later, ...way];
  const named = ends.map((id) => nameOf(w, world, id)).join(" → ");
  throw new OrderRefusal(409, "calendar_order_loop", `That would close a loop, each waiting for the next: ${named}`,
    boardsOfEnds(w.db, ends.filter((id) => w.reads(id))));
}

/* ── Whether one may follow another ─────────────────────────────────────────── */

type Refused = [code: string, message: string];

function startsAnAgent(world: World, id: string): boolean {
  const series = world.end(id)?.series;
  return series !== undefined && startsEmployee(series.template);
}

function hasEnded(world: World, id: string): boolean {
  const end = world.end(id);
  return end?.todo?.status === "cancelled" || (end?.series !== undefined && end.series.endedAt !== null);
}

const FOLLOWING: ReadonlyArray<(world: World, later: string, earlier: string) => Refused | undefined> = [
  (_, later, earlier) => (isSeriesId(earlier) && !isSeriesId(later)
    ? ["calendar_order_needs_day", "A Todo cannot come after a whole repeating Todo: name one day's Todo of it"] : undefined),
  (world, later, earlier) => ([later, earlier].some((id) => startsAnAgent(world, id))
    ? ["calendar_order_takes_no_time", "A repeating Todo that starts an agent takes no time, so it has no order"] : undefined),
  (world, _, earlier) => (hasEnded(world, earlier)
    ? ["calendar_order_ended", "That one is cancelled or deleted: there is nothing to come after"] : undefined),
  (world, later, earlier) => (world.places.above(later, earlier)
    ? ["calendar_order_above_or_below", "One of the two is above the other, so their order is already set"] : undefined),
];

function refuseFollowing(w: Writing, earlier: string): void {
  const world = orderWorld(w.db, Date.parse(w.who.at));
  for (const rule of FOLLOWING) {
    const refused = rule(world, w.later, earlier);
    if (refused) throw new OrderRefusal(409, refused[0], refused[1]);
  }
  refuseLoop(w, world, earlier);
}

/* ── The operations ─────────────────────────────────────────────────────────── */

function set(w: Writing, earlier: string, kind: OrderKind): OrderChange[] {
  requireReadable(w, earlier);
  const current = orderBetween(w.db, w.later, earlier);
  if (current && current.kind === kind && !current.setAside) return [];
  refuseFollowing(w, earlier);
  if (current) updateOrder(w.db, current.id, kind, w.who.at);
  const id = current?.id ?? insertOrder(w.db, { later: w.later, earlier, kind }, w.who);
  return [{ order: id, kind, op: "set", earlier }];
}

/** A link by its ref: by its earlier Todo where the caller reads that, and by the moment it was made where not. */
function linkByRef(w: Writing, ref: string): Edge | undefined {
  const links = linksOfLater(w.db, w.later);
  if (ref.startsWith("link:at:")) {
    const made = links.filter((link) => hiddenLinkId(link.createdAt) === ref && !w.reads(link.earlier));
    if (made.length > 1) throw invalid(w, "Two links were made at that moment, so which one is meant is not clear");
    return made[0];
  }
  return links.find((link) => link.id === ref && w.reads(link.earlier));
}

/** The order or link a ref names among this later one's, or undefined when it names none. */
function findRef(w: Writing, ref: string): Edge | undefined {
  if (ref.startsWith("ord_")) {
    const order = orderById(w.db, ref);
    if (order && order.later !== w.later) throw invalid(w, "That order is not this one's");
    return order;
  }
  if (ref.startsWith("link:")) return linkByRef(w, ref);
  if (!w.reads(ref)) return undefined;
  return orderBetween(w.db, w.later, ref) ?? linksOfLater(w.db, w.later).find((link) => link.earlier === ref);
}

function requireRef(w: Writing, ref: string): Edge {
  const edge = findRef(w, ref);
  if (!edge) throw invalid(w, "That order is not this one's");
  return edge;
}

function remove(w: Writing, ref: string): OrderChange[] {
  const edge = findRef(w, ref);
  // Gone already is what was asked for.
  if (!edge) return [];
  if (edge.kind === "blocked_by") throw invalid(w, "A Blocked by link is removed from the Todo's links");
  deleteOrder(w.db, edge.id);
  return [changeOf(edge, "remove")];
}

function setAside(w: Writing, edge: Edge): OrderChange[] {
  if (edge.setAside) return [];
  setAsideEdge(w.db, edge, w.who);
  return [changeOf(edge, "set_aside")];
}

function count(w: Writing, edge: Edge): OrderChange[] {
  if (!edge.setAside) return [];
  refuseLoop(w, orderWorld(w.db, Date.parse(w.who.at)), edge.earlier);
  countAgain(w.db, edge, w.who.at);
  return [changeOf(edge, "count")];
}

/** "Wait for another Todo": set the one aside and add one of the same kind, or "Must come after" for a link. */
function replace(w: Writing, ref: string, earlier: string): OrderChange[] {
  const edge = requireRef(w, ref);
  requireReadable(w, earlier);
  if (earlier === edge.earlier) throw invalid(w, "replace names another one to wait for");
  const kind = edge.kind === "blocked_by" ? "must_after" : edge.kind;
  const current = orderBetween(w.db, w.later, earlier);
  if (edge.setAside && current?.kind === kind && !current.setAside) return [];
  return [...setAside(w, edge), ...set(w, earlier, kind)];
}

function run(w: Writing, op: OrderOp): OrderChange[] {
  switch (op.do) {
    case "set": return set(w, op.earlier, op.kind);
    case "remove": return remove(w, op.order);
    case "set_aside": return setAside(w, requireRef(w, op.order));
    case "count": return count(w, requireRef(w, op.order));
    case "replace": return replace(w, op.order, op.earlier);
  }
}

/** Do a body's operations in turn on the orders of `later`. Call it inside a transaction: a refusal is thrown. */
export function applyOrders(db: DatabaseType, writer: OrderWriter, later: string, ops: readonly OrderOp[]): OrderChange[] {
  const writing: Writing = { ...writer, db, later, who: { by: writer.actor, at: new Date().toISOString() } };
  return ops.flatMap((op) => run(writing, op));
}

/* ── What is told of it ─────────────────────────────────────────────────────── */

const SAID: Readonly<Record<OrderChange["op"], string>> = {
  set: "Order set", remove: "Order removed", set_aside: "Order set aside", count: "Order counts again",
};

/** Where an order's rows go: on the later one, whose board a repeat's row carries to say who may be told of it. */
export interface Logged {
  entity: "todo_schedule" | "series";
  id: string;
  board?: string;
}

/**
 * A row of its own for each change (research R10): in the same image as other fields it would break their Undo. It holds
 * no earlier id or name.
 */
export function recordOrderChanges(set: ChangeSet, { entity, id, board }: Logged, changes: readonly OrderChange[]): void {
  for (const { order, kind, op } of changes) {
    set.record(entity, id, null, { ...(board === undefined ? {} : { board }), order, kind, op }, SAID[op]);
  }
}

type Listener = (earlier: readonly string[]) => void;

const listeners = new Set<Listener>();

/** Hear which earlier ends an order changed for, once it is committed. Returns the way to stop. */
export function onOrderEnds(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The later end is told as any change to it is; this tells the other, by id alone. */
export function announceOrderEnds(changes: readonly OrderChange[]): void {
  const earlier = [...new Set(changes.map((change) => change.earlier))];
  if (earlier.length === 0) return;
  for (const listener of listeners) listener(earlier);
}
