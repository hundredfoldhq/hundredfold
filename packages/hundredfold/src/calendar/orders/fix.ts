import type { Database as DatabaseType } from "better-sqlite3";
import { commitChangeSet, type ChangeAuthor } from "../changes.js";
import { CalendarError } from "../request.js";
import { readSeries } from "../series.js";
import type { HoldingBack } from "./between.js";
import type { ReadsEnd } from "./readers.js";
import { isSeriesId, type Edge } from "./rows.js";
import { announceOrderEnds, applyOrders, recordOrderChanges, type OrderChange } from "./store.js";

/** Apply the quick fix that sets orders aside: all of those between two ends, on the calendar of the later one. */

export interface SetAside {
  db: DatabaseType;
  owner: string;
  author: ChangeAuthor;
  /** What the person choosing the fix, and the calendar's owner, read of an earlier end. */
  reads: ReadsEnd;
  ownerReads: ReadsEnd;
  /** What is offered now, which is all that may be asked for. */
  offered: readonly HoldingBack[];
}

/**
 * The orders these ids name, where they are every order with one or more of the earlier ones that hold the Todo back: one is
 * offered for each, or for several together where none frees it alone. Undefined for any other set.
 */
function wholeOf(offered: readonly HoldingBack[], wanted: readonly unknown[]): Array<{ edge: Edge; orderId: string }> | undefined {
  const asked = offered.filter((one) => one.orderIds.every((id) => wanted.includes(id)));
  const named = new Map(asked.flatMap((one) => one.edges.map((edge, index) => [one.orderIds[index]!, edge] as const)));
  if (named.size === 0 || named.size !== wanted.length) return undefined;
  return [...named].map(([orderId, edge]) => ({ edge, orderId }));
}

export function setAsideOrders({ db, owner, author, reads, ownerReads, offered }: SetAside, orderIds: unknown): void {
  const fix = wholeOf(offered, Array.isArray(orderIds) ? orderIds : []);
  if (!fix) throw new CalendarError(409, "calendar_fix_not_offered", "Those orders are not what holds this Todo back now");
  const writer = { actor: author.actor, reads, ownerReads, invalidCode: "calendar_invalid" as const };
  const made: OrderChange[] = [];
  commitChangeSet(db, owner, author, (set) => {
    fix.forEach(({ edge, orderId }) => {
      const changes = applyOrders(db, writer, edge.later, [{ do: "set_aside", order: orderId }]);
      const board = isSeriesId(edge.later) ? readSeries(db, edge.later)?.board : undefined;
      recordOrderChanges(set, { entity: isSeriesId(edge.later) ? "series" : "todo_schedule", id: edge.later, ...(board ? { board } : {}) }, changes);
      made.push(...changes);
    });
  });
  announceOrderEnds(made);
}
