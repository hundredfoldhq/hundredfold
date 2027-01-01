import { brokenOrders, orderFloors, type BrokenOrder } from "../placer/after.js";
import { buildCalendar, ceilGrid, type Calendar } from "../placer/free.js";
import { makeJob, type Job } from "../placer/order.js";
import { blockRefusal, isFrozen, overlapsCommitment, unfinished, type PlanBlock } from "../placer/pass.js";
import type { PlacerBlock, PlacerSnapshot, PlacerTodo } from "../placer/types.js";
import { isOnGrid, MINUTE_MS, toMin } from "../time.js";
import type { ProposedChange, RejectedChange } from "./store.js";

/**
 * The one check of a run's change set (FR-056, contracts/mcp-calendar.md), and the scorer of a run's record (SC-001).
 * The rules a block keeps are the placer's own (`placer/pass.ts`); this adds the ones about changing a calendar: what
 * a run may touch, what moved under it, and how much of each Todo may be placed.
 */

export interface CheckInput {
  /** The calendar as it stands now. */
  snapshot: PlacerSnapshot;
  now: number;
  changes: readonly ProposedChange[];
  /** Each block that is as the run first saw it; a change to any other is refused. */
  unchanged: ReadonlySet<string>;
  /** Whether the run's owner may read the Todo: one they may not is not there to be changed. */
  readable(todoId: string): boolean;
}

export interface Checked {
  accepted: ProposedChange[];
  rejected: RejectedChange[];
}

const MAX_BLOCK_MIN = 24 * 60;
const MAX_ESTIMATE_MIN = 1_000_000;

interface Refusal { rule: string; reason: string }
const no = (rule: string, reason: string): Refusal => ({ rule, reason });

interface Context {
  input: CheckInput;
  calendar: Calendar;
  blocks: ReadonlyMap<string, PlacerBlock>;
  todos: ReadonlyMap<string, PlacerTodo>;
}

const places = (change: ProposedChange): boolean => change.op === "place" || change.op === "move";

/** Why the run may not give or take time for this Todo at all (FR-020, FR-022). */
function todoRefusal({ input, todos }: Context, todoId: string): Refusal | null {
  const todo = todos.get(todoId);
  if (!todo || !input.readable(todoId)) return no("FR-020", "No such Todo on this calendar");
  if (todo.closed) return no("FR-028", "The Todo is closed, or on another calendar");
  if (!todo.autoSchedule) return no("FR-020", "The Todo is not auto-scheduled");
  return todo.fixed ? no("FR-022", "The Todo has a fixed time") : null;
}

/** A block somebody or something holds where it is. */
function heldRefusal(block: PlacerBlock): Refusal | null {
  if (block.pinned || block.source === "fixed") return no("FR-022", "The block is pinned or a fixed time");
  if (block.source === "google") return no("FR-022", "The block is from the external calendar");
  return block.doneMin > 0 ? no("FR-031", "The block has work marked done") : null;
}

/** Why the block a move or remove names may not be taken from where it is. */
function targetRefusal({ input, calendar, blocks }: Context, change: ProposedChange): Refusal | null {
  const block = change.blockId === undefined ? undefined : blocks.get(change.blockId);
  if (!block || block.todoId !== change.todoId) return no("FR-056", "No such block of that Todo");
  if (!input.unchanged.has(block.id)) return no("FR-056", "The block changed since the run started");
  const held = heldRefusal(block);
  if (held) return held;
  const span = { start: toMin(block.start), end: toMin(block.end) };
  if (span.start < calendar.now) return no("FR-031", "The block has already started");
  if (isFrozen(calendar, span) && !overlapsCommitment(calendar, span)) return no("FR-026", "The block starts within the freeze window");
  return null;
}

const instant = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : Number.NaN);

/** Why the times a place or move asks for are not ones a block can have. */
function spanRefusal({ calendar }: Context, change: ProposedChange): Refusal | null {
  const start = instant(change.start);
  const end = instant(change.end);
  if (!isOnGrid(start) || !isOnGrid(end)) return no("FR-029", "start and end must be instants on 5-minute steps");
  const length = (end - start) / MINUTE_MS;
  if (length <= 0 || length > MAX_BLOCK_MIN) return no("FR-029", "A block ends after it starts and lasts at most a day");
  if (start / MINUTE_MS < calendar.now) return no("FR-031", "The block would start in the past");
  return end / MINUTE_MS > calendar.horizonEnd ? no("FR-021", "The block would end past the planning horizon") : null;
}

function estimateRefusal(context: Context, change: ProposedChange): Refusal | null {
  const todo = context.todos.get(change.todoId)!;
  if (todo.estimateKind === "confirmed") return no("FR-013", "A person confirmed this estimate");
  const { estimateMin } = change;
  const whole = Number.isInteger(estimateMin) && estimateMin! >= 1 && estimateMin! <= MAX_ESTIMATE_MIN;
  return whole ? null : no("FR-013", "estimateMin must be a whole number of minutes of at least 1");
}

/** Everything about one change that does not depend on the others. */
function ownRefusal(context: Context, change: ProposedChange): Refusal | null {
  const todo = todoRefusal(context, change.todoId);
  if (todo) return todo;
  if (change.op === "estimate") return estimateRefusal(context, change);
  if (change.op !== "place") {
    const target = targetRefusal(context, change);
    if (target) return target;
  }
  return change.op === "remove" ? null : spanRefusal(context, change);
}

const planBlock = (block: PlacerBlock): PlanBlock =>
  ({ ...block, start: toMin(block.start), end: toMin(block.end), reason: null });

function proposedBlock(context: Context, change: ProposedChange): PlanBlock {
  const source = change.blockId ? context.blocks.get(change.blockId)! : undefined;
  return {
    id: change.blockId ?? null, todoId: change.todoId, source: source?.source ?? "run", pinned: false, doneMin: 0,
    start: toMin(change.start!), end: toMin(change.end!), reason: change.why,
  };
}

/** The Todo as the accepted estimates leave it. */
function jobsFor(context: Context, live: readonly ProposedChange[]): (todoId: string) => Job {
  const estimates = new Map(live.filter((change) => change.op === "estimate").map((change) => [change.todoId, change.estimateMin!]));
  return (todoId) => {
    const todo = context.todos.get(todoId)!;
    const estimate = estimates.get(todoId);
    return makeJob(context.calendar, estimate === undefined ? todo : { ...todo, estimateMin: estimate, estimateKind: "suggested" });
  };
}

interface Trial {
  context: Context;
  job: (todoId: string) => Job;
  /** The blocks as the live changes would leave them. */
  kept: PlanBlock[];
  /** The block each place or move put there. */
  put: Map<ProposedChange, PlanBlock>;
}

type Failure = [ProposedChange, Refusal];

/** Lay the moved and new blocks down one by one among those that stay; the first that breaks a rule. */
function layDown(trial: Trial, live: readonly ProposedChange[]): Failure | null {
  for (const change of live.filter(places)) {
    const block = proposedBlock(trial.context, change);
    const refused = blockRefusal(trial.context.calendar, trial.job(change.todoId), block, trial.kept);
    if (refused) return [change, refused];
    trial.kept.push(block);
    trial.put.set(change, block);
  }
  return null;
}

/** Minutes of work still to come that the Todo's blocks hold. */
function placedMin({ context, kept }: Trial, todoId: string): number {
  return kept.filter((block) => block.todoId === todoId && unfinished(context.calendar, block))
    .reduce((sum, block) => sum + Math.max(0, block.end - block.start - block.doneMin), 0);
}

/** How much longer a change makes its Todo's planned time. */
function added(context: Context, change: ProposedChange): number {
  const length = toMin(change.end!) - toMin(change.start!);
  const before = change.blockId ? context.blocks.get(change.blockId)! : undefined;
  return before ? length - (toMin(before.end) - toMin(before.start)) : length;
}

/** No Todo ends with more time to come than it has left to do; the last change that added some goes first. */
function overPlaced(trial: Trial): Failure | null {
  for (const change of [...trial.put.keys()].reverse()) {
    const need = ceilGrid(trial.job(change.todoId).need);
    if (added(trial.context, change) > 0 && placedMin(trial, change.todoId) > need) {
      return [change, no("FR-056", "More time would be placed than the Todo has left")];
    }
  }
  return null;
}

/** Whether a block is staying where it is anyway: started, frozen, pinned or with work done, and not put there now. */
function stays(trial: Trial, block: PlanBlock): boolean {
  if ([...trial.put.values()].includes(block)) return false;
  return block.pinned || block.doneMin > 0 || isFrozen(trial.context.calendar, block);
}

/** A no-chunks Todo has all that is left in one block, beside only those that stay (FR-023). */
function wholeRefusal(trial: Trial, job: Job, block: PlanBlock, own: readonly PlanBlock[]): Refusal | null {
  const others = own.filter((other) => other !== block);
  const left = ceilGrid(Math.max(0, job.need - others.reduce((sum, other) => sum + Math.max(0, other.end - other.start - other.doneMin), 0)));
  return others.every((other) => stays(trial, other)) && block.end - block.start >= left
    ? null : no("FR-023", "The Todo takes one block of all that is left");
}

/** A block shorter than the minimum chunk stands only as the one last remainder (FR-023). */
function chunkRefusal(trial: Trial, block: PlanBlock): Refusal | null {
  const job = trial.job(block.todoId);
  const own = trial.kept.filter((other) => other.todoId === block.todoId && unfinished(trial.context.calendar, other));
  if (job.todo.noChunks) return wholeRefusal(trial, job, block, own);
  const smallest = Math.min(job.minChunk, job.dailyCap ?? Infinity);
  if (block.end - block.start >= smallest) return null;
  const lastRemainder = placedMin(trial, block.todoId) >= ceilGrid(job.need)
    && own.every((other) => other === block || other.end - other.start >= smallest || stays(trial, other));
  return lastRemainder ? null : no("FR-023", "The block is shorter than the minimum chunk");
}

function badChunk(trial: Trial): Failure | null {
  for (const [change, block] of trial.put) {
    const refused = chunkRefusal(trial, block);
    if (refused) return [change, refused];
  }
  return null;
}

const pairOf = ({ later, earlier }: Pick<BrokenOrder, "later" | "earlier">): string => `${later}\n${earlier}`;

/** A block the run put before what its Todo comes after, the last put first. */
function putTooSoon(trial: Trial, jobs: readonly Job[]): Failure | null {
  const floors = orderFloors(trial.context.calendar, trial.kept, jobs);
  for (const [change, block] of [...trial.put].reverse()) {
    const floor = floors.get(change.todoId)?.at ?? -Infinity;
    if (block.start >= floor) continue;
    const reason = floor === Infinity ? "It waits for what it comes after, and gets no time until then" : "It would start before what it comes after has ended";
    return [change, no("FR-014", reason)];
  }
  return null;
}

/** The change that broke an order: one to the earlier one's work, or else one to the later one. */
function breaker(trial: Trial, live: readonly ProposedChange[], { later, earlier }: BrokenOrder): ProposedChange | undefined {
  const orders = trial.context.input.snapshot.orders!;
  const members = new Set(orders.find((order) => order.later === later && order.earlier === earlier)!.members);
  const newestFirst = live.filter((change) => change.op !== "estimate").reverse();
  return newestFirst.find((change) => members.has(change.todoId)) ?? newestFirst.find((change) => change.todoId === later);
}

/** A change after which an order is not kept that was kept before the run's changes (FR-014). */
function orderFailure(trial: Trial, live: readonly ProposedChange[]): Failure | null {
  const { calendar, input } = trial.context;
  if (!input.snapshot.orders?.length) return null;
  const jobs = input.snapshot.todos.map((todo) => trial.job(todo.id));
  const early = putTooSoon(trial, jobs);
  if (early) return early;
  const already = new Set(brokenOrders(calendar, input.snapshot.blocks.map(planBlock)).map(pairOf));
  // An estimate breaks no order by itself, since the repair that follows places the rest and moves what waits. So one counts as
  // broken only where it is with each Todo as it was and as the run leaves it, whose shorter estimate may need no more time.
  const asLeft = new Set(brokenOrders(calendar, trial.kept, jobs).map(pairOf));
  for (const broken of brokenOrders(calendar, trial.kept)) {
    const change = already.has(pairOf(broken)) || !asLeft.has(pairOf(broken)) ? undefined : breaker(trial, live, broken);
    if (change) return [change, no("FR-014", "It would leave something before what it comes after")];
  }
  return null;
}

/** The first change that does not hold up beside the others, or null when all of them do. */
function firstFailure(context: Context, live: readonly ProposedChange[]): Failure | null {
  const lifted = new Set(live.flatMap((change) => (change.op !== "estimate" && change.blockId ? [change.blockId] : [])));
  const kept = context.input.snapshot.blocks.filter((block) => !lifted.has(block.id)).map(planBlock);
  const trial: Trial = { context, job: jobsFor(context, live), kept, put: new Map() };
  return layDown(trial, live) ?? overPlaced(trial) ?? badChunk(trial) ?? orderFailure(trial, live);
}

/** A block is taken once, and a Todo estimated once. */
function repeats(changes: readonly ProposedChange[]): Set<ProposedChange> {
  const seen = new Set<string>();
  return new Set(changes.filter((change) => {
    const key = change.op === "estimate" ? `estimate ${change.todoId}` : change.blockId && `block ${change.blockId}`;
    if (!key) return false;
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  }));
}

/**
 * Which changes may be made, and why each of the others may not. Every accepted change holds with every other
 * accepted one: refusing a move puts its block back, so the rest are checked again until none fails.
 */
export function checkChanges(input: CheckInput): Checked {
  const calendar = buildCalendar(input.snapshot, Math.ceil(input.now / MINUTE_MS));
  const context: Context = {
    input,
    calendar,
    blocks: new Map(input.snapshot.blocks.map((block) => [block.id, block])),
    todos: new Map(input.snapshot.todos.map((todo) => [todo.id, todo])),
  };
  const rejected: RejectedChange[] = [];
  const refuse = (change: ProposedChange, { rule, reason }: Refusal) => void rejected.push({ change, rule, reason });
  const twice = repeats(input.changes);
  let live = input.changes.filter((change) => {
    const refused = twice.has(change) ? no("FR-056", "The same block or estimate is changed twice") : ownRefusal(context, change);
    if (refused) refuse(change, refused);
    return !refused;
  });
  for (let failure = firstFailure(context, live); failure; failure = firstFailure(context, live)) {
    const [failed, why] = failure;
    refuse(failed, why);
    live = live.filter((change) => change !== failed);
  }
  return { accepted: live, rejected };
}
