import type { Database as DatabaseType } from "better-sqlite3";
import { heldChangeLabels } from "../gateway/held/annotation.js";
import { ANY_TIME_FLEX } from "./preferred-time.js";
import { isPlaced } from "./apply.js";
import { blockChangesSince, type CalendarChange } from "./changes.js";
import { doneAhead } from "./done-ahead.js";
import { ignoredCalendars, listEvents, readExternalEvents } from "./google/events-store.js";
import { externalId } from "./google/shape.js";
import { heldOn } from "./orders/held.js";
import { orderMarks, type OrderMarks } from "./orders/marked.js";
import { listBusy, listOverrides, type BusyBlock, type DayOverride } from "./placement-store.js";
import { expandBusy, place } from "./placer/place.js";
import type { AtRiskItem, PlacerBlock, PlacerResult, PlacerSnapshot, UnplacedWhy } from "./placer/types.js";
import type { Range } from "./range.js";
import { periodEndDues } from "./series-due.js";
import { readSeries } from "./series.js";
import { buildSnapshot } from "./snapshot.js";
import type { CalendarConfigSource } from "./store.js";
import { DAY_MS, localDate, MINUTE_MS, toInstant, zoneOf } from "./time.js";
import { titlesOf } from "./titles.js";
import type { EstimateKind } from "./todo-schedule.js";

/**
 * The part of `GET /api/calendar` that comes from the placer's tables: what is stored, plus what the placer says
 * about it (at risk, day load, why a Todo has no block). Reading places a copy and writes nothing.
 */

/** "What moved" goes back no further than this for someone who has not looked in longer. */
const SEEN_WINDOW_MS = 14 * DAY_MS;

export interface PlacementQuery {
  db: DatabaseType;
  owner: string;
  range: Range;
  config: CalendarConfigSource;
  now: number;
}

function overlapping(range: Range) {
  return (item: { start: string; end: string }) => Date.parse(item.start) < range.to && Date.parse(item.end) > range.from;
}

/** Busy time as it falls in the range: one entry per occurrence, with the stored block's own times for editing it. */
function busyIn(stored: readonly BusyBlock[], snapshot: PlacerSnapshot, range: Range) {
  const byId = new Map(stored.map((block) => [block.id, block]));
  const window = { start: Math.floor(range.from / MINUTE_MS), end: Math.ceil(range.to / MINUTE_MS) };
  return expandBusy(snapshot.busy, zoneOf(snapshot.timeZone), window)
    .sort((a, b) => a.start - b.start)
    .map(({ block, start, end }) => {
      const row = byId.get(block.id)!;
      return {
        id: row.id, title: row.title, kind: row.kind, note: row.note, start: toInstant(start), end: toInstant(end), allDay: row.allDay,
        repeat: row.repeat, bufferBeforeMin: row.bufferBeforeMin, bufferAfterMin: row.bufferAfterMin, seriesStart: row.start, seriesEnd: row.end,
      };
    });
}

/** The preferred time of a block's Todo, said only of a Todo that has one, and not of its block at a fixed time, which has no other. */
const preferredOf = (extras: BlockExtras | undefined, block: PlacerBlock): { preferredTime?: string } =>
  (extras?.preferredTime && extras.preferredFlexMin !== ANY_TIME_FLEX && block.source !== "fixed" ? { preferredTime: extras.preferredTime } : {});

interface BlockExtras {
  id: string; reason: string; runAt: string | null; status?: string; estimateMin: number | null; estimateKind: EstimateKind | null;
  preferredTime: string | null; preferredFlexMin: number | null }

/**
 * The blocks in the range. A Todo made from an event holds the event's time as a fixed block, so the event, which says it
 * is the Todo's, and the block are one thing seen twice: the event is the one given.
 */
/** A done Todo's entries are done, whatever time was marked on them: said of those only, and gone once it is opened again. */
const doneOf = (status: string | undefined): { todoDone?: true } => (status === "done" ? { todoDone: true } : {});

interface Said {
  titles: Map<string, string>;
  states: Map<string, string>;
  /** The Todos whose fixed time is shown as the event it came from. */
  linked: ReadonlySet<string>;
  snapshot: PlacerSnapshot;
  atRisk: readonly AtRiskItem[];
}

/** What the orders say of a block, said only of one that they say something of. */
const orderedOf = ({ after, outOfOrder }: OrderMarks, id: string): { after?: readonly string[]; outOfOrder?: true } => ({
  ...(after.has(id) ? { after: after.get(id) } : {}), ...(outOfOrder.has(id) ? { outOfOrder: true as const } : {}),
});

function blocksIn(query: PlacementQuery, blocks: readonly PlacerBlock[], { titles, states, linked, snapshot, atRisk }: Said) {
  const stored = query.db.prepare(
    `SELECT block.id, block.reason, run.started_at AS runAt, todo.status, ts.estimate_min AS estimateMin, ts.estimate_kind AS estimateKind,
         pt.time AS preferredTime, pt.flex_min AS preferredFlexMin
       FROM calendar_work_blocks block LEFT JOIN work_items todo ON todo.id = block.todo_id
         LEFT JOIN calendar_runs run ON run.id = block.run_id
         LEFT JOIN todo_schedule ts ON ts.todo_id = block.todo_id
         LEFT JOIN todo_preferred_time pt ON pt.todo_id = block.todo_id WHERE block.owner = ?`,
  ).all(query.owner) as BlockExtras[];
  const extras = new Map(stored.map((block) => [block.id, block]));
  const marks = orderMarks(snapshot, query.now, extras, atRisk);
  const seenTwice = (block: PlacerBlock) => block.source === "fixed" && linked.has(block.todoId);
  return blocks.filter(overlapping(query.range)).filter((block) => !seenTwice(block)).map((block) => ({
    id: block.id, todoId: block.todoId, title: titles.get(block.todoId) ?? null, start: block.start, end: block.end,
    source: block.source, pinned: block.pinned, doneMin: block.doneMin, deadlineState: states.get(block.todoId) ?? null,
    estimateMin: extras.get(block.id)?.estimateMin ?? null, estimateKind: extras.get(block.id)?.estimateKind ?? null,
    ...preferredOf(extras.get(block.id), block),
    ...doneOf(extras.get(block.id)?.status),
    ...orderedOf(marks, block.id),
    // The reply says which are private and narrows what a reader may not see (privacy/calendar-replies.ts).
    private: false, reason: extras.get(block.id)?.reason ?? "",
  }));
}

/** What is held here, which the placer cannot find: a held Todo has no order left to break. */
function heldRows(db: DatabaseType, owner: string, now: number) {
  const held = heldOn(db, owner, now);
  const titles = titlesOf(db, held.flatMap((item) => item.todoId ?? []));
  return held.map((item) => ({
    kind: "held" as const, ...item,
    title: (item.seriesId === undefined ? titles.get(item.todoId) : readSeries(db, item.seriesId)?.template.title) ?? null,
  }));
}

/**
 * The placer's at-risk list, less the out-of-order entry of what is held: its earlier one was cancelled, so it is asked about
 * and there is no order to put right.
 */
function notHeld(items: readonly AtRiskItem[], snapshot: PlacerSnapshot, held: ReturnType<typeof heldRows>): AtRiskItem[] {
  const cancelled = new Set(held.map((item) => item.earlier));
  const isHeld = (later: string, earlier: string) =>
    cancelled.has(earlier) && snapshot.orders!.some((order) => order.hold && order.later === later && order.earlier === earlier);
  return items.filter((item) => item.kind !== "out_of_order" || !isHeld(item.todoId, item.earlier));
}

function atRiskView(result: PlacerResult, items: readonly AtRiskItem[], titles: Map<string, string>) {
  const statuses = new Map(result.deadlines.map((status) => [status.todoId, status]));
  return items.map((item) => {
    const title = titles.get(item.todoId) ?? null;
    const status = item.kind === "deadline" ? statuses.get(item.todoId) : undefined;
    return status ? { ...item, title, dueAt: status.dueAt, reason: status.why?.text ?? null } : { ...item, title };
  });
}

/** What is listed under At risk, and the placer's own findings among it. A calendar that is off has neither. */
function risksOf({ db, owner, now }: PlacementQuery, snapshot: PlacerSnapshot, result: PlacerResult | undefined, titles: Map<string, string>) {
  if (!result) return { broken: [], listed: [] };
  const held = heldRows(db, owner, now);
  const broken = notHeld(result.atRisk, snapshot, held);
  return { broken, listed: [...atRiskView(result, broken, titles), ...held] };
}

interface Netted { first: CalendarChange; last: CalendarChange; others: boolean }

/** Each block's changes as one: how it was when last seen, and how it is now. */
function netByBlock(changes: readonly CalendarChange[], owner: string): Netted[] {
  const byId = new Map<string, Netted>();
  for (const change of changes) {
    const seen = byId.get(change.entityId);
    const others = change.actor !== owner;
    if (seen) byId.set(change.entityId, { first: seen.first, last: change, others: seen.others || others });
    else byId.set(change.entityId, { first: change, last: change, others });
  }
  return [...byId.values()].filter((net) => net.others);
}

interface Image { todoId: string; start: string; end: string }

/** What became of a block between the two images; null when the owner would see no difference. */
function movedKind(before: Image | null, after: Image | null): "added" | "removed" | "moved" | null {
  if (!before) return after ? "added" : null;
  if (!after) return "removed";
  return before.start === after.start && before.end === after.end ? null : "moved";
}

function movedEntry({ first, last }: Netted, labels: ReadonlyMap<string, string>) {
  const before = first.before as Image | null;
  const after = last.after as Image | null;
  const kind = movedKind(before, after);
  if (!kind) return undefined;
  const image = (after ?? before)!;
  return {
    kind, blockId: last.entityId, todoId: image.todoId, start: image.start, end: image.end,
    from: kind === "moved" ? { start: before!.start, end: before!.end } : null,
    reason: last.reason, actor: last.actor, ...(labels.has(last.id) ? { actorLabel: labels.get(last.id) } : {}), at: last.at,
  };
}

/** The blocks somebody else moved, added or removed since the owner last looked (FR-034). */
export function changedSinceSeen(db: DatabaseType, owner: string, now: number) {
  const seen = db.prepare("SELECT changes_seen_at FROM calendar_owners WHERE owner = ?").pluck().get(owner) as string | null | undefined;
  const oldest = new Date(now - SEEN_WINDOW_MS).toISOString();
  const since = seen && seen > oldest ? seen : oldest;
  const netted = netByBlock(blockChangesSince(db, owner, since), owner);
  const labels = heldChangeLabels(db, netted.map(({ last }) => last));
  const entries = netted.map((net) => movedEntry(net, labels)).filter((entry) => entry !== undefined);
  const titles = titlesOf(db, entries.map((entry) => entry.todoId));
  return entries.map((entry) => ({ ...entry, title: titles.get(entry.todoId) ?? null }));
}

/** The dates the range covers in the owner's zone. */
function datesOf(range: Range, zone: string): { first: string; last: string } {
  return { first: localDate(range.from, zone), last: localDate(range.to - 1, zone) };
}

/**
 * The block a linked event's Todo holds its time in. The read leaves it out, as the event and it are one thing seen twice, so
 * "Mark done" on the event needs to be told which block that is, and how much of it is done.
 */
function fixedBlockOf(blocks: readonly PlacerBlock[], todoId: string, start: string, end: string): { blockId: string; doneMin: number } | undefined {
  const own = blocks.find((block) => block.source === "fixed" && block.todoId === todoId && Date.parse(block.end) > Date.parse(start) && Date.parse(block.start) < Date.parse(end));
  return own ? { blockId: own.id, doneMin: own.doneMin } : undefined;
}

/** The stored external events that fall in the range, as the placer read them (FR-063). */
function externalIn(db: DatabaseType, owner: string, zone: string, range: Range, blocks: readonly PlacerBlock[]) {
  const stored = new Map(listEvents(db, owner).map((event) => [externalId(event.calendarId, event.eventId), event]));
  const ignoredWhole = ignoredCalendars(db, owner);
  const statusOf = db.prepare("SELECT status FROM work_items WHERE id = ?").pluck();
  return readExternalEvents(db, owner, zone).filter(overlapping(range)).map((event) => {
    const { calendarId, eventId, title, editable } = stored.get(event.id)!;
    const { id, start, end, allDay, busy, ignored, linkedTodoId } = event;
    // Ignored with its whole calendar, it cannot be brought back by itself.
    const calendarIgnored = ignoredWhole.has(calendarId);
    const row = { id, calendarId, eventId, title, start, end, allDay, busy, ignored, calendarIgnored, editable };
    const todoOf = (todoId: string) => ({ todoId, ...fixedBlockOf(blocks, todoId, start, end), ...doneOf(statusOf.get(todoId) as string | undefined) });
    return { ...row, ...(linkedTodoId ? todoOf(linkedTodoId) : {}) };
  });
}

export interface PlacementView {
  external: ReturnType<typeof externalIn>;
  overrides: Array<Pick<DayOverride, "date" | "kind" | "ranges" | "reason">>;
  busy: ReturnType<typeof busyIn>;
  blocks: ReturnType<typeof blocksIn>;
  atRisk: Array<ReturnType<typeof atRiskView>[number] | ReturnType<typeof heldRows>[number]>;
  days: unknown[];
  changedSinceSeen: ReturnType<typeof changedSinceSeen>;
  /** Deadline state by Todo, and why each Todo the placer could not place has no time. */
  states: Map<string, string>;
  unplaced: Map<string, { why: UnplacedWhy; waitsFor?: readonly string[] }>;
  /** Todos holding a block that has not ended. */
  held: Set<string>;
  /** When each Todo's next unfinished block that has not ended starts: one already begun is the next, and a Todo with none is absent. */
  nextBlock: Map<string, string>;
}

/** The first start of each Todo's blocks that have work left and have not ended. */
function nextBlocks(blocks: readonly PlacerBlock[], now: number): Map<string, string> {
  const next = new Map<string, string>();
  for (const block of blocks) {
    const length = (Date.parse(block.end) - Date.parse(block.start)) / MINUTE_MS;
    if (Date.parse(block.end) <= now || block.doneMin >= length) continue;
    const seen = next.get(block.todoId);
    if (seen === undefined || Date.parse(block.start) < Date.parse(seen)) next.set(block.todoId, block.start);
  }
  return next;
}

/** The end of a repeat's period is no deadline of anybody's: an occurrence on track for it is not said to be (C66). */
function leaveUnmarked(db: DatabaseType, states: Map<string, string>, zone: string): void {
  for (const todoId of periodEndDues(db, [...states.keys()], zone)) if (states.get(todoId) === "on_track") states.delete(todoId);
}

export function placementView(query: PlacementQuery): PlacementView {
  const { db, owner, range, config, now } = query;
  const { snapshot } = buildSnapshot(db, owner, config, undefined, now);
  const at = new Date(now).toISOString();
  // A calendar that is off is not placed, so the placer has nothing true to say about it.
  const result = isPlaced(db, owner, config) ? place(snapshot, at, "repair") : undefined;
  const states = new Map((result?.deadlines ?? []).map((status) => [status.todoId, status.state]));
  leaveUnmarked(db, states, snapshot.timeZone);
  // Those done before they began hold no time, so the placer has none of them: they are still what was planned, and shown.
  const blocks = [...snapshot.blocks, ...doneAhead(db, owner, now)].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  const titles = titlesOf(db, [...snapshot.todos.map((todo) => todo.id), ...blocks.map((block) => block.todoId)]);
  const days = datesOf(range, snapshot.timeZone);
  // Time another calendar keeps by hand for this one's Todos is planned work too: it holds the Todo, and is when it is next planned.
  const planned = [...snapshot.blocks, ...(snapshot.elsewhere ?? [])];
  const external = externalIn(db, owner, snapshot.timeZone, range, blocks);
  const risks = risksOf(query, snapshot, result, titles);
  const linked = new Set(external.flatMap(({ todoId }) => todoId ?? []));
  return {
    external,
    overrides: listOverrides(db, owner).filter((override) => override.date >= days.first && override.date <= days.last)
      .map(({ date, kind, ranges, reason }) => ({ date, kind, ranges, reason })),
    busy: busyIn(listBusy(db, owner), snapshot, range),
    blocks: blocksIn(query, blocks, { titles, states, linked, snapshot, atRisk: risks.broken }),
    atRisk: risks.listed,
    days: (result?.days ?? []).filter((day) => day.date >= days.first && day.date <= days.last),
    changedSinceSeen: changedSinceSeen(db, owner, now),
    states,
    unplaced: new Map((result?.unplaced ?? []).map(({ todoId, why, waitsFor }) => [todoId, { why, ...(waitsFor ? { waitsFor } : {}) }])),
    held: new Set(planned.filter((block) => block.end > at).map((block) => block.todoId)),
    nextBlock: nextBlocks(planned, now),
  };
}

