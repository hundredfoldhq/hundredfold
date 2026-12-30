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

export function setAsideOrders({ db, owner, author, reads, ownerReads, offered }: SetAside, orderIds: unknown): void {
  const wanted = Array.isArray(orderIds) ? orderIds : [];
  const fix = offered.find((one) => one.orderIds.length === wanted.length && one.orderIds.every((id) => wanted.includes(id)));
  if (!fix) throw new CalendarError(409, "calendar_fix_not_offered", "Those orders are not what holds this Todo back now");
  const writer = { actor: author.actor, reads, ownerReads, invalidCode: "calendar_invalid" as const };
  const made: OrderChange[] = [];
  commitChangeSet(db, owner, author, (set) => {
    fix.edges.forEach((edge: Edge, index: number) => {
      const changes = applyOrders(db, writer, edge.later, [{ do: "set_aside", order: fix.orderIds[index]! }]);
      const board = isSeriesId(edge.later) ? readSeries(db, edge.later)?.board : undefined;
      recordOrderChanges(set, { entity: isSeriesId(edge.later) ? "series" : "todo_schedule", id: edge.later, ...(board ? { board } : {}) }, changes);
      made.push(...changes);
    });
  });
  announceOrderEnds(made);
}
