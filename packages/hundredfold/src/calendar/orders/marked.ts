import { orderFloors } from "../placer/after.js";
import { buildCalendar } from "../placer/free.js";
import { makeJob } from "../placer/order.js";
import type { PlanBlock } from "../placer/pass.js";
import type { AtRiskItem, PlacerBlock, PlacerSnapshot } from "../placer/types.js";
import { MINUTE_MS, toMin } from "../time.js";

/** What the orders say of the blocks a calendar holds: what each one comes after, and which are not in order. */
export interface OrderMarks {
  /** The earlier ones that keep a block from starting sooner, by block id. */
  after: ReadonlyMap<string, readonly string[]>;
  outOfOrder: ReadonlySet<string>;
}

/** The words the placer ends a block's reason with when an order is what holds it back (placer/pass.ts). */
const AFTER_WORDS = "after what it comes after";

const planBlock = (block: PlacerBlock): PlanBlock => ({ ...block, start: toMin(block.start), end: toMin(block.end), reason: null });

type Broken = Extract<AtRiskItem, { kind: "out_of_order" }>;

/** The later one's blocks that start before the earlier one ends, and the earlier one's that end after the first of them. */
function inBreach({ orders = [] }: PlacerSnapshot, blocks: readonly PlacerBlock[], { todoId, earlier, blockId }: Broken): string[] {
  const order = orders.find((one) => one.later === todoId && one.earlier === earlier);
  const members = new Set(order?.members);
  const theirs = blocks.filter((block) => members.has(block.todoId));
  const until = theirs.reduce((latest, block) => Math.max(latest, Date.parse(block.end)), order?.plannedUntil ? Date.parse(order.plannedUntil) : 0);
  const early = blocks.filter((block) => block.todoId === todoId && (block.id === blockId || Date.parse(block.start) < until));
  const first = early.reduce((start, block) => Math.min(start, Date.parse(block.start)), Infinity);
  return [...early, ...theirs.filter((block) => Date.parse(block.end) > first)].map((block) => block.id);
}

/**
 * `reasons` are the blocks' stored ones, by id. `atRisk` is what the placer says of the calendar, whose out-of-order entries
 * are the ones no repair would put right.
 */
export function orderMarks(
  snapshot: PlacerSnapshot, now: number, reasons: ReadonlyMap<string, string>, atRisk: readonly AtRiskItem[],
): OrderMarks {
  if (!snapshot.orders) return { after: new Map(), outOfOrder: new Set() };
  const placed = snapshot.blocks.filter((block) => reasons.get(block.id)?.includes(AFTER_WORDS));
  const calendar = buildCalendar(snapshot, Math.ceil(now / MINUTE_MS));
  const floors = placed.length === 0 ? undefined
    : orderFloors(calendar, snapshot.blocks.map(planBlock), snapshot.todos.map((todo) => makeJob(calendar, todo)));
  const after = new Map(placed.flatMap((block) => {
    const floor = floors!.get(block.todoId);
    return floor && floor.at > -Infinity ? [[block.id, floor.waitsFor] as const] : [];
  }));
  const broken = atRisk.filter((item): item is Broken => item.kind === "out_of_order");
  return { after, outOfOrder: new Set(broken.flatMap((item) => inBreach(snapshot, snapshot.blocks, item))) };
}
