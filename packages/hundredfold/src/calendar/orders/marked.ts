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

/** What is stored of a block that says who placed it, and why. */
export interface Stored {
  reason: string | null;
  /** When the run that put it there started; null for a block no run put there. */
  runAt: string | null;
}

/** What each block an order may have set says it comes after. */
function comesAfter(snapshot: PlacerSnapshot, now: number, stored: ReadonlyMap<string, Stored>): Map<string, readonly string[]> {
  const worded = (block: PlacerBlock) => stored.get(block.id)?.reason?.includes(AFTER_WORDS) === true;
  const placed = snapshot.blocks.filter((block) => worded(block) || (!block.pinned && !!stored.get(block.id)?.runAt));
  if (placed.length === 0) return new Map();
  const calendar = buildCalendar(snapshot, Math.ceil(now / MINUTE_MS));
  const jobs = snapshot.todos.map((todo) => makeJob(calendar, todo));
  const floors = orderFloors(calendar, snapshot.blocks.map(planBlock), jobs);
  const notBefore = new Map(jobs.map((job) => [job.todo.id, job.notBefore]));
  // For a run's block the placer's own test, as of the run: the order held it back past its start date and that time.
  const heldBack = (block: PlacerBlock, at: number) =>
    at > Math.max(notBefore.get(block.todoId)!, toMin(stored.get(block.id)!.runAt!)) && toMin(block.start) >= at;
  return new Map(placed.flatMap((block) => {
    const floor = floors.get(block.todoId);
    const set = floor && floor.at > -Infinity && (worded(block) || heldBack(block, floor.at));
    return set ? [[block.id, floor.waitsFor] as const] : [];
  }));
}

/** `atRisk` is what the placer says of the calendar, whose out-of-order entries are the ones no repair would put right. */
export function orderMarks(
  snapshot: PlacerSnapshot, now: number, stored: ReadonlyMap<string, Stored>, atRisk: readonly AtRiskItem[],
): OrderMarks {
  if (!snapshot.orders) return { after: new Map(), outOfOrder: new Set() };
  const after = comesAfter(snapshot, now, stored);
  const broken = atRisk.filter((item): item is Broken => item.kind === "out_of_order");
  return { after, outOfOrder: new Set(broken.flatMap((item) => inBreach(snapshot, snapshot.blocks, item))) };
}
