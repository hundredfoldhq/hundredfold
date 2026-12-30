import { place } from "./placer/place.js";
import type { DeadlineState, DeadlineStatus, PlacerSnapshot, PlacerTodo } from "./placer/types.js";
import { addDays, formatClock, formatDay, formatDuration, GRID_MIN, toInstant, toMin, weekdayOf, zoneOf } from "./time.js";

/**
 * The quickest ways out of a deadline that is at risk (FR-033). Each is checked by placing a copy of the calendar
 * with that one thing changed, and offered only when the deadline comes out better.
 */

export type FixKind = "move_deadline" | "make_hard" | "shorten_estimate" | "free_block" | "raise_priority" | "set_aside_order";

export interface Fix {
  kind: FixKind;
  /** `move_deadline`: the new due date, as a day or an instant. */
  dueAt?: string;
  dateOnly?: boolean;
  estimateMin?: number;
  priority?: number;
  /** `free_block`: the pinned work block to unpin, or the busy block to remove, with its name. */
  blockId?: string;
  busyId?: string;
  title?: string;
  /** `set_aside_order`: every order between the two. */
  orderIds?: string[];
  /** Where the fix leaves the deadline. */
  state: DeadlineState;
  shortfallMin: number;
}

type Change = Omit<Fix, "state" | "shortfallMin">;

/** A busy block as a fix names it. */
export interface NamedBusy { id: string; title: string | null; kind?: "unavailable" | "block" | "event" }

export interface FixInput {
  snapshot: PlacerSnapshot;
  now: string;
  todoId: string;
  busyTitles: readonly NamedBusy[];
  /** Whose blocks a fix may offer to unpin, when the reader may not see every Todo here. All are still placed. */
  mayUnpin?: (todoId: string) => boolean;
  /** The orders that hold the Todo back, by the earlier one (`orders/between.ts`). */
  holding?: ReadonlyArray<{ earlier: string; orderIds: string[] }>;
}

const RANK: Record<DeadlineState, number> = { on_track: 0, at_risk: 1, will_miss: 2, missed: 3 };
const HIGHEST_PRIORITY = 3;
/** How far out a later deadline is looked for, and how many blocks are tried. */
const MAX_LATER_DAYS = 60;
const MAX_BLOCKS_TRIED = 5;

interface Search extends FixInput {
  todo: PlacerTodo;
  status: DeadlineStatus;
}

export function deadlineStatus(snapshot: PlacerSnapshot, now: string, todoId: string): DeadlineStatus | undefined {
  return place(snapshot, now, "repair").deadlines.find((status) => status.todoId === todoId);
}

const withTodo = (snapshot: PlacerSnapshot, todo: PlacerTodo): PlacerSnapshot =>
  ({ ...snapshot, todos: snapshot.todos.map((other) => (other.id === todo.id ? todo : other)) });

const better = (from: DeadlineStatus, to: DeadlineStatus): boolean =>
  RANK[to.state] < RANK[from.state] || (RANK[to.state] === RANK[from.state] && to.shortfallMin < from.shortfallMin);

function checked(search: Search, change: Change, snapshot: PlacerSnapshot): Fix | undefined {
  const status = deadlineStatus(snapshot, search.now, search.todoId);
  return status && better(search.status, status) ? { ...change, state: status.state, shortfallMin: status.shortfallMin } : undefined;
}

/** The days after the deadline the Todo's schedule works. */
function laterDays({ snapshot, todo, status }: Search): number[] {
  const zone = zoneOf(snapshot.timeZone);
  const schedule = snapshot.schedules.find((other) => other.id === (todo.scheduleId ?? snapshot.defaultScheduleId));
  const due = todo.deadline!.due;
  const first = "date" in due ? due.date : zone.dateOf(toMin(status.dueAt));
  const days = Array.from({ length: MAX_LATER_DAYS }, (_, index) => index + 1);
  return days.filter((later) => (schedule?.weekly[weekdayOf(addDays(first, later))]?.length ?? 0) > 0);
}

function laterDue(snapshot: PlacerSnapshot, todo: PlacerTodo, days: number): Pick<Fix, "dueAt" | "dateOnly"> {
  const due = todo.deadline!.due;
  if ("date" in due) return { dueAt: addDays(due.date, days), dateOnly: true };
  const zone = zoneOf(snapshot.timeZone);
  const { date, minute } = zone.local(toMin(due.at));
  return { dueAt: toInstant(zone.at(addDays(date, days), minute)), dateOnly: false };
}

function movedDeadline(search: Search, days: number): Fix | undefined {
  const { snapshot, todo } = search;
  const { dueAt, dateOnly } = laterDue(snapshot, todo, days);
  const due = dateOnly ? { date: dueAt! } : { at: dueAt! };
  const changed = withTodo(snapshot, { ...todo, deadline: { ...todo.deadline!, due } });
  return checked(search, { kind: "move_deadline", dueAt, dateOnly }, changed);
}

/** The nearest later working day that puts the deadline back on track, found by halving: later is never worse. */
function moveDeadline(search: Search): Fix[] {
  const days = laterDays(search);
  const onTrack = (index: number) => {
    const fix = movedDeadline(search, days[index]!);
    return fix?.state === "on_track" ? fix : undefined;
  };
  let found = days.length > 0 ? onTrack(days.length - 1) : undefined;
  let low = 0;
  let high = days.length - 1;
  while (found && low < high) {
    const middle = Math.floor((low + high) / 2);
    const fix = onTrack(middle);
    if (fix) [found, high] = [fix, middle];
    else low = middle + 1;
  }
  return found ? [found] : [];
}

function makeHard(search: Search): Fix[] {
  const { snapshot, todo } = search;
  if (todo.deadline!.kind === "hard") return [];
  const changed = withTodo(snapshot, { ...todo, deadline: { ...todo.deadline!, kind: "hard" } });
  return [checked(search, { kind: "make_hard" }, changed)].filter((fix) => fix !== undefined);
}

function shortenEstimate(search: Search): Fix[] {
  const { snapshot, todo, status } = search;
  const estimate = todo.estimateMin ?? snapshot.settings.defaultEstimateMin;
  const shorter = Math.floor((estimate - status.shortfallMin) / GRID_MIN) * GRID_MIN;
  if (status.shortfallMin === 0 || shorter <= todo.progressMin || shorter <= 0) return [];
  const changed = withTodo(snapshot, { ...todo, estimateMin: shorter });
  return [checked(search, { kind: "shorten_estimate", estimateMin: shorter }, changed)].filter((fix) => fix !== undefined);
}

function raisePriority(search: Search): Fix[] {
  const { snapshot, todo } = search;
  if (todo.priority >= HIGHEST_PRIORITY) return [];
  const changed = withTodo(snapshot, { ...todo, priority: HIGHEST_PRIORITY });
  return [checked(search, { kind: "raise_priority", priority: HIGHEST_PRIORITY }, changed)].filter((fix) => fix !== undefined);
}

/** Whether a span holds any of the time left before the deadline. */
function beforeDue(search: Search, start: string, end: string): boolean {
  return end > search.now && start < search.status.dueAt;
}

function unpinBlocks(search: Search): Fix[] {
  const { snapshot, todoId, mayUnpin = () => true } = search;
  // Narrowed before ranking, so a block that cannot be offered takes no other fix's place.
  const pinned = snapshot.blocks.filter((block) =>
    block.pinned && block.source !== "fixed" && block.todoId !== todoId && beforeDue(search, block.start, block.end)
    && mayUnpin(block.todoId));
  return pinned.slice(0, MAX_BLOCKS_TRIED).map((block) => {
    const blocks = snapshot.blocks.map((other) => (other.id === block.id ? { ...other, pinned: false } : other));
    return checked(search, { kind: "free_block", blockId: block.id }, { ...snapshot, blocks });
  }).filter((fix) => fix !== undefined);
}

/**
 * Why a quick fix does not free this busy block, or undefined where it may; what is offered and what is applied both ask
 * here. A repeating block is kept, since removing it would remove every occurrence and not only the one in the way; so is
 * time off, which its owner took on purpose, and a Fixed event, which is somebody else's time and not the owner's to give
 * back (plan call C68). An Unavailable and a Block time may be freed.
 */
export function keptBusy(block: { repeat: unknown; allDay: boolean }, kind: NamedBusy["kind"]): string | undefined {
  if (kind === "event") return "A fixed event is not freed by a quick fix: delete it from the calendar if it is not wanted";
  if (block.repeat) return "That busy time now repeats, so it was left alone: freeing it would remove every occurrence";
  if (block.allDay) return "That busy time now lasts whole days, so it was left alone";
  return undefined;
}

function freeBusy(search: Search): Fix[] {
  const { snapshot, busyTitles } = search;
  const kinds = new Map(busyTitles.map((named) => [named.id, named.kind]));
  const inTheWay = snapshot.busy.filter((busy) => !keptBusy(busy, kinds.get(busy.id)) && beforeDue(search, busy.start, busy.end));
  return inTheWay.slice(0, MAX_BLOCKS_TRIED).map((busy) => {
    const title = busyTitles.find((named) => named.id === busy.id)?.title ?? undefined;
    const changed = { ...snapshot, busy: snapshot.busy.filter((other) => other.id !== busy.id) };
    return checked(search, { kind: "free_block", busyId: busy.id, title }, changed);
  }).filter((fix) => fix !== undefined);
}

type Holding = NonNullable<FixInput["holding"]>[number];

/** What setting aside every order with these earlier ones would do. */
function without(search: Search, groups: readonly Holding[]): Fix | undefined {
  const { snapshot, todoId } = search;
  const gone = new Set(groups.map((group) => group.earlier));
  const orders = snapshot.orders!.filter((order) => order.later !== todoId || !gone.has(order.earlier));
  const orderIds = [...new Set(groups.flatMap((group) => group.orderIds))];
  return checked(search, { kind: "set_aside_order", orderIds }, { ...snapshot, orders });
}

/** Where no one earlier one's orders free the Todo alone, the fewest that do together: all, less each that changes nothing. */
function together(search: Search, holding: readonly Holding[]): Fix[] {
  let needed = holding;
  let found = without(search, needed);
  if (!found) return [];
  for (const group of holding) {
    const fewer = needed.filter((other) => other !== group);
    const fix = fewer.length > 0 ? without(search, fewer) : undefined;
    if (!fix || fix.state !== found.state || fix.shortfallMin > found.shortfallMin) continue;
    needed = fewer;
    found = fix;
  }
  return [found];
}

function setAsideOrder(search: Search): Fix[] {
  const { holding = [] } = search;
  const each = holding.map((group) => without(search, [group])).filter((fix) => fix !== undefined);
  return each.length > 0 || holding.length < 2 ? each : together(search, holding);
}

const best = (fixes: Fix[]): Fix[] =>
  [...fixes].sort((a, b) => RANK[a.state] - RANK[b.state] || a.shortfallMin - b.shortfallMin).slice(0, 2);

/** The fixes that help, best first. A deadline already passed can only be moved. */
export function quickFixes(input: FixInput): Fix[] {
  const todo = input.snapshot.todos.find((other) => other.id === input.todoId);
  const status = todo?.deadline && deadlineStatus(input.snapshot, input.now, input.todoId);
  if (!todo || !status || status.state === "on_track") return [];
  const search: Search = { ...input, todo, status };
  if (status.state === "missed") return moveDeadline(search);
  const fixes = [
    ...moveDeadline(search), ...makeHard(search), ...shortenEstimate(search),
    ...best([...freeBusy(search), ...unpinBlocks(search)]), ...raisePriority(search), ...setAsideOrder(search),
  ];
  return fixes.sort((a, b) => RANK[a.state] - RANK[b.state]);
}

function whenText(zoneName: string, dueAt: string, dateOnly: boolean): string {
  if (dateOnly) return formatDay(dueAt);
  const { date, minute } = zoneOf(zoneName).local(toMin(dueAt));
  return `${formatDay(date)} ${formatClock(minute)}`;
}

/** A fix in a line of a warning. */
export function fixText(fix: Fix, zoneName: string): string {
  if (fix.kind === "move_deadline") return `move the deadline to ${whenText(zoneName, fix.dueAt!, fix.dateOnly!)}`;
  if (fix.kind === "make_hard") return "make the deadline hard, so work may go outside the schedule";
  if (fix.kind === "shorten_estimate") return `shorten the estimate to ${formatDuration(fix.estimateMin!)}`;
  if (fix.kind === "raise_priority") return "raise the priority";
  if (fix.kind === "set_aside_order") return "set aside the order that keeps it waiting";
  return fix.busyId ? `free “${fix.title ?? "Busy"}”` : "unpin a work block";
}
