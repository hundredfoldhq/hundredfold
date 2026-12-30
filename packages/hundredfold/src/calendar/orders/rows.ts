import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";

/** The rows of orders, and of the "Blocked by" links read beside them. Nothing here judges whether one counts. */

export type OrderKind = "after" | "must_after";
export type EdgeKind = OrderKind | "blocked_by";

/** One order or link: an earlier one and a later one, each a Todo id or a repeat's `ser_…`. */
export interface Edge {
  /** The order's `ord_…`, or `link:` and its earlier Todo's id. */
  id: string;
  later: string;
  earlier: string;
  kind: EdgeKind;
  createdAt: string;
  setAside: boolean;
  /** An order's alone: when it last began to count as "Must come after"; null while it does not. */
  mustSince?: string | null;
}

export const isSeriesId = (id: string): boolean => id.startsWith("ser_");

/**
 * `read`, asked once for each id. Orders are worked out on every placement, and the same Todo is asked about many times over
 * in one reading of them.
 */
export function memoById<T>(read: (id: string) => T): (id: string) => T {
  const known = new Map<string, T>();
  return (id) => {
    if (!known.has(id)) known.set(id, read(id));
    return known.get(id)!;
  };
}

export const linkId = (earlier: string): string => `link:${earlier}`;
/** A link's name for a reader who may not open its earlier Todo: the moment it was made gives nothing away. */
export const hiddenLinkId = (createdAt: string): string => `link:at:${createdAt}`;

const ORDERS_SQL = `SELECT id, later_id AS later, earlier_id AS earlier, kind, created_at AS createdAt,
  set_aside_at IS NOT NULL AS setAside, must_since AS mustSince FROM calendar_orders`;

/** A row set aside counts only for a link that is older than it, so a link removed and added again starts afresh. */
const LINKS_SQL = `SELECT r.src_id AS earlier, r.dst_id AS later, r.created_at AS createdAt,
  COALESCE(r.created_at <= a.set_aside_at, 0) AS setAside
  FROM work_item_relations r LEFT JOIN calendar_links_set_aside a ON a.earlier_id = r.src_id AND a.later_id = r.dst_id
 WHERE r.kind = 'blocks'`;

type Stored = Omit<Edge, "setAside"> & { setAside: number };

const edgeOf = (row: Stored): Edge => ({ ...row, setAside: row.setAside === 1 });

/** A closed Todo waits for nothing, so its links are read only when it is the one asked about. */
const OPEN_LINKS_SQL = `${LINKS_SQL} AND (r.dst_id IN (SELECT id FROM work_items WHERE status NOT IN ('done', 'cancelled'))
  OR r.dst_id = @todo OR r.src_id = @todo)`;

const linkEdge = (row: Omit<Stored, "id" | "kind">): Edge => edgeOf({ ...row, id: linkId(row.earlier), kind: "blocked_by" });

/** Every order, the "Blocked by" links of open Todos and every link of `about`, oldest first. */
export function readEdges(db: DatabaseType, about = ""): Edge[] {
  const orders = (db.prepare(ORDERS_SQL).all() as Stored[]).map(edgeOf);
  const links = (db.prepare(OPEN_LINKS_SQL).all({ todo: about }) as Array<Omit<Stored, "id" | "kind">>).map(linkEdge);
  return [...orders, ...links].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id) || a.later.localeCompare(b.later));
}

export function orderById(db: DatabaseType, id: string): Edge | undefined {
  const row = db.prepare(`${ORDERS_SQL} WHERE id = ?`).get(id) as Stored | undefined;
  return row && edgeOf(row);
}

export function orderBetween(db: DatabaseType, later: string, earlier: string): Edge | undefined {
  const row = db.prepare(`${ORDERS_SQL} WHERE later_id = ? AND earlier_id = ?`).get(later, earlier) as Stored | undefined;
  return row && edgeOf(row);
}

/** The "Blocked by" links of one Todo, as the later one. */
export function linksOfLater(db: DatabaseType, later: string): Edge[] {
  return (db.prepare(`${LINKS_SQL} AND r.dst_id = ?`).all(later) as Array<Omit<Stored, "id" | "kind">>).map(linkEdge);
}

export interface Who { by: string; at: string }

/**
 * Whether the cancelling of a pair's earlier Todo at `closedAt` takes the later day with it (FR-031): only one made since
 * the order has counted as "Must come after". At or before that, the day goes ahead as if there were no order, so that
 * setting an order cancels nothing for what was skipped before anyone asked for it.
 */
export const takesLaterDay = ({ mustSince }: Pick<Edge, "mustSince">, closedAt: string | null | undefined): boolean =>
  mustSince !== null && (closedAt ?? "") > (mustSince ?? "");

/** Date an order that counts again by itself, or take the date from one that does not count now (`at` null). */
export function dateMustAfter(db: DatabaseType, id: string, at: string | null): void {
  db.prepare("UPDATE calendar_orders SET must_since = ? WHERE id = ?").run(at, id);
}

export function insertOrder(db: DatabaseType, order: { later: string; earlier: string; kind: OrderKind }, who: Who): string {
  const id = `ord_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  db.prepare("INSERT INTO calendar_orders (id, later_id, earlier_id, kind, must_since, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, order.later, order.earlier, order.kind, order.kind === "must_after" ? who.at : null, who.by, who.at);
  return id;
}

/** The same order under another setting, or counting again, from `at`: it keeps the age that decides a loop. */
export function updateOrder(db: DatabaseType, id: string, kind: OrderKind, at: string): void {
  db.prepare("UPDATE calendar_orders SET kind = @kind, must_since = CASE WHEN @kind = 'must_after' THEN @at END, set_aside_by = NULL, set_aside_at = NULL WHERE id = @id")
    .run({ id, kind, at });
}

export function deleteOrder(db: DatabaseType, id: string): void {
  db.prepare("DELETE FROM calendar_orders WHERE id = ?").run(id);
}

export function setAsideEdge(db: DatabaseType, edge: Edge, who: Who): void {
  if (edge.kind === "blocked_by") {
    db.prepare("INSERT OR REPLACE INTO calendar_links_set_aside (earlier_id, later_id, set_aside_by, set_aside_at) VALUES (?, ?, ?, ?)")
      .run(edge.earlier, edge.later, who.by, who.at);
    return;
  }
  db.prepare("UPDATE calendar_orders SET set_aside_by = ?, set_aside_at = ? WHERE id = ?").run(who.by, who.at, edge.id);
}

export function countAgain(db: DatabaseType, edge: Edge, at: string): void {
  if (edge.kind === "blocked_by") {
    db.prepare("DELETE FROM calendar_links_set_aside WHERE earlier_id = ? AND later_id = ?").run(edge.earlier, edge.later);
    return;
  }
  db.prepare("UPDATE calendar_orders SET must_since = CASE WHEN kind = 'must_after' THEN ? END, set_aside_by = NULL, set_aside_at = NULL WHERE id = ?")
    .run(at, edge.id);
}
