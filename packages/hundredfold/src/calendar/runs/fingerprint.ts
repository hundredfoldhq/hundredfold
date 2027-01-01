import { createHash } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { isPreviewId } from "../orders/coming.js";
import type { PlacerOrder } from "../placer/types.js";
import { buildSnapshot } from "../snapshot.js";
import type { CalendarConfigSource } from "../store.js";
import { readConfigText } from "./config.js";

/**
 * What a run would plan from, as one hash (FR-053, SC-004): the calendar's inputs, the blocks repair has left, and the
 * config file. Time passing is not in it: it changes the hash only when repair changes a block because of it.
 */

export interface Plannable {
  fingerprint: string;
  /** Whether there is any work at all a run could give time to (FR-020). */
  hasWork: boolean;
}

export function fingerprintOf(db: DatabaseType, owner: string, config: CalendarConfigSource): Plannable {
  const { snapshot } = buildSnapshot(db, owner, config);
  // The time kept for repeats' next Todos slides on with each day and changes no plan by itself: what it moves is in the blocks.
  // So do the orders of those days, and left out with them.
  const { reserved: _reserved, orders, ...rest } = snapshot;
  const lasting = (orders ?? []).filter(({ later, earlier }: PlacerOrder) => !isPreviewId(later) && !isPreviewId(earlier));
  const planned = lasting.length > 0 ? { ...rest, orders: lasting } : rest;
  const inputs = JSON.stringify({ snapshot: planned, file: readConfigText(owner) ?? null });
  return {
    fingerprint: createHash("sha256").update(inputs).digest("hex").slice(0, 32),
    hasWork: snapshot.todos.some((todo) => todo.autoSchedule && !todo.closed && !todo.fixed),
  };
}
