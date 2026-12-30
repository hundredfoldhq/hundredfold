import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { START_AT_COLUMN_SQL } from "../work-items/start-date.js";
import { SETS_TIME } from "./change-log.js";
import { holdingBlocks } from "./done-ahead.js";
import { readExternalEvents, removedSlots } from "./google/events-store.js";
import { OPERATOR_SLOT_SQL } from "./operator-mode.js";
import { comingDays, previewId } from "./orders/coming.js";
import { calendarOrders, orderReader, type CalendarOrders, type ComingDay } from "./orders/resolve.js";
import { listBusy, listOverrides, type WorkBlock } from "./placement-store.js";
import { handPlaced } from "./placer/pass.js";
import type { PlaceMode, PlacerBlock, PlacerDate, PlacerExternalEvent, PlacerSnapshot, PlacerTodo } from "./placer/types.js";
import { DEFAULT_FLEX_MIN } from "./preferred-time.js";
import { planPreviews, type PreviewPlan } from "./preview-plan.js";
import { ownerSettings, placerBuffers, placerSettings } from "./runs/config.js";
import { seriesPreviews, type PlannedTimes, type PreviewQuery, type SeriesPreview } from "./series-preview.js";
import { listSchedules, ownerTimeZone, readCalendarOwner, type CalendarConfigSource } from "./store.js";
import { addDays, localDate } from "./time.js";
import { CALENDAR_OF_TODO_SQL } from "./todo-schedule.js";

/** The placer's input, filled from the tables (plan §2). The placer itself reads nothing. */

/** An external calendar's event as the calendar keeps it, with the Todo it was turned into, if any. */
export interface ExternalEvent extends Omit<PlacerExternalEvent, "ignored"> {
  ignored: boolean;
  linkedTodoId: string | null;
}

interface TodoRow {
  id: string;
  status: string;
  priority: number;
  createdAt: string;
  dueAt: string | null;
  start_at: string | null;
  dueDateOnly: number;
  startDateOnly: number;
  calendar: string;
  estimateMin: number | null;
  estimateKind: PlacerTodo["estimateKind"];
  progressMin: number | null;
  autoSchedule: number | null;
  minChunkMin: number | null;
  noChunks: number | null;
  dailyCapMin: number | null;
  scheduleId: string | null;
  deadlineKind: "soft" | "hard" | null;
  fixedStart: string | null;
  fixedDurationMin: number | null;
  preferredTime: string | null;
  preferredFlexMin: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  sprintStatus: string | null;
  sprintReason: string | null;
}

const flag = (field: "due" | "start") =>
  `EXISTS (SELECT 1 FROM todo_time_precision p WHERE p.todo_id = work_items.id AND p.field = '${field}')`;

/** The status of the sprint a Todo is in, which for a sub-Todo is its root's. */
const SPRINT_STATUS_SQL = `(SELECT s.status FROM work_item_sprints ws JOIN sprints s ON s.id = ws.sprint_id WHERE ws.work_item_id = work_items.root_id)`;

/** Why its root last moved sprint: `carried` when a sprint closed with the work unfinished (work-items/sprints.ts). */
const CARRIED_SQL = `(SELECT json_extract(e.detail, '$.reason') FROM work_item_events e
    WHERE e.work_item_id = work_items.root_id AND e.kind = 'sprint_changed' ORDER BY e.rowid DESC LIMIT 1)`;

/**
 * Every Todo with a block on this calendar, closed ones included (FR-028), and every open one on it that the placer
 * gives time or a deadline state.
 */
const TODOS_SQL = `
  SELECT work_items.id AS id, work_items.status AS status, work_items.priority AS priority,
    work_items.created_at AS createdAt, work_items.due_at AS dueAt, ${START_AT_COLUMN_SQL},
    ${flag("due")} AS dueDateOnly, ${flag("start")} AS startDateOnly, ${CALENDAR_OF_TODO_SQL} AS calendar,
    ts.estimate_min AS estimateMin, ts.estimate_kind AS estimateKind, ts.progress_min AS progressMin,
    ts.auto_schedule AS autoSchedule, ts.min_chunk_min AS minChunkMin, ts.no_chunks AS noChunks,
    ts.daily_cap_min AS dailyCapMin, ts.schedule_id AS scheduleId, ts.deadline_kind AS deadlineKind,
    ts.fixed_start AS fixedStart, ts.fixed_duration_min AS fixedDurationMin,
    pt.time AS preferredTime, pt.flex_min AS preferredFlexMin,
    (SELECT period_start FROM calendar_occurrences o WHERE o.todo_id = work_items.id) AS periodStart,
    (SELECT due_at FROM calendar_occurrences o WHERE o.todo_id = work_items.id) AS periodEnd,
    ${SPRINT_STATUS_SQL} AS sprintStatus,
    CASE WHEN ${SPRINT_STATUS_SQL} = 'planned' THEN ${CARRIED_SQL} END AS sprintReason
  FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
    LEFT JOIN todo_preferred_time pt ON pt.todo_id = work_items.id
  WHERE work_items.id IN (SELECT todo_id FROM calendar_work_blocks WHERE owner = @owner)
    OR (work_items.status NOT IN ('done', 'cancelled') AND ${CALENDAR_OF_TODO_SQL} = @owner
        AND (ts.auto_schedule = 1 OR ts.fixed_start IS NOT NULL OR (ts.estimate_min IS NOT NULL AND work_items.due_at IS NOT NULL)))
  ORDER BY work_items.created_at, work_items.id`;

const dateOf = (at: string, dateOnly: number): PlacerDate => (dateOnly === 1 ? { date: at.slice(0, 10) } : { at });

const isClosed = (status: string): boolean => status === "done" || status === "cancelled";

/** A Todo in a sprint that has not started waits for it, unless it was carried there from one that closed. */
function sprintWaitOf({ sprintStatus, sprintReason }: TodoRow): Pick<PlacerTodo, "sprintWait"> {
  if (sprintStatus !== "planned") return {};
  return { sprintWait: sprintReason === "carried" ? "carried" : "planned" };
}

/** Left out of an open Todo, so a snapshot of one reads as it did before this was told apart. */
const finishedOf = (row: TodoRow): Pick<PlacerTodo, "finished"> => (isClosed(row.status) ? { finished: true } : {});

const handsOver = (row: TodoRow, ownName: boolean): Pick<PlacerTodo, "keepsHandPlaced"> =>
  ownName && row.calendar === OPERATOR_ASSIGNEE && !isClosed(row.status) ? { keepsHandPlaced: true } : {};

/** Left out of a Todo with none, so a snapshot (and a run's fingerprint of it) reads as it did before there was one. */
const preferredOf = (row: TodoRow): Pick<PlacerTodo, "preferred"> =>
  (row.preferredTime && !row.fixedStart ? { preferred: { time: row.preferredTime, flexMin: row.preferredFlexMin ?? DEFAULT_FLEX_MIN } } : {});

function placerTodo(row: TodoRow, owner: string, schedules: ReadonlySet<string>, ownName: boolean): Omit<PlacerTodo, "avoid"> {
  return {
    id: row.id,
    // A Todo that moved to another calendar gives up its future blocks here, as a closed one does: it is planned there.
    closed: isClosed(row.status) || row.calendar !== owner,
    ...finishedOf(row),
    // The operator's own account hands its Todos to `@operator`, but what a person placed by hand stays where it is.
    ...handsOver(row, ownName),
    autoSchedule: row.autoSchedule === 1,
    priority: row.priority,
    createdAt: row.createdAt,
    estimateMin: row.estimateMin,
    estimateKind: row.estimateKind,
    progressMin: row.progressMin ?? 0,
    minChunkMin: row.minChunkMin,
    noChunks: row.noChunks === 1,
    dailyCapMin: row.dailyCapMin,
    scheduleId: row.scheduleId && schedules.has(row.scheduleId) ? row.scheduleId : null,
    deadline: row.dueAt ? { due: dateOf(row.dueAt, row.dueDateOnly), kind: row.deadlineKind ?? "soft" } : null,
    start: row.start_at ? dateOf(row.start_at, row.startDateOnly) : null,
    fixed: row.fixedStart && row.fixedDurationMin ? { start: row.fixedStart, durationMin: row.fixedDurationMin } : null,
    ...preferredOf(row),
    ...sprintWaitOf(row),
  };
}

/**
 * Events as the placer reads them. One linked to a Todo that is planned here at a fixed time is that Todo's own
 * time seen twice, so it is passed as ignored: counted, it would be a conflict with the Todo's own block.
 */
export function placerExternal(events: readonly ExternalEvent[], todos: readonly PlacerTodo[]): PlacerExternalEvent[] {
  const fixed = new Set(todos.filter((todo) => todo.fixed && !todo.closed).map((todo) => todo.id));
  return events.map(({ linkedTodoId, ignored, ...event }) =>
    ({ ...event, ignored: ignored || (linkedTodoId !== null && fixed.has(linkedTodoId)) }));
}

/**
 * The days of the owner's fixed-time repeats within the planning horizon that have no Todo yet, each with the time its Todo
 * will take: the placer plans around it, so the real Todo takes its time with nothing else moving. A repeat with no set time
 * reserves none.
 */
function fixedDays(query: DaysQuery): ComingDay[] {
  return comingDays(seriesPreviews({ ...query, fixedOnly: true }).filter((preview) => preview.start && preview.end));
}

/** Only a cancelled day of a repeat that another must come after drops a day to come. */
const MAY_DROP_SQL = `SELECT EXISTS (SELECT 1 FROM calendar_orders o JOIN calendar_occurrences c ON c.series_id = o.earlier_id
  JOIN work_items w ON w.id = c.todo_id AND w.status = 'cancelled' WHERE o.kind = 'must_after')`;

/**
 * The calendar's orders and the time its days at a fixed time take, without a day that is not shown. A day goes with one it
 * must come after, which may have no fixed time, so which go is asked of every day to come.
 */
function withFixedDays(query: DaysQuery, fixed: readonly ComingDay[], ordersFor: (coming: readonly ComingDay[]) => CalendarOrders) {
  const found = ordersFor(fixed);
  const gone = new Set(found.dropped);
  if (fixed.length > 0 && query.db.prepare(MAY_DROP_SQL).pluck().get() === 1) {
    const all = comingDays(seriesPreviews({ ...query, fixedOnly: false }));
    ordersFor(all).dropped.forEach((id) => gone.add(id));
  }
  return {
    orders: found.orders.filter(({ later, earlier }) => !gone.has(later) && !gone.has(earlier)),
    reserved: fixed.filter((day) => !gone.has(day.id)).map(({ start, end }) => ({ start: start!, end: end! })),
  };
}

/** The previews that are shown: not a day that must come after a Todo that was skipped or cancelled. */
export function shownPreviews(db: DatabaseType, owner: string, config: CalendarConfigSource, now: number, previews: SeriesPreview[]): SeriesPreview[] {
  if (previews.length === 0) return previews;
  const gone = new Set(calendarOrders({ db, owner, config, now, coming: comingDays(previews) }).dropped);
  return gone.size === 0 ? previews : previews.filter((preview) => !gone.has(previewId(preview.seriesId, preview.date)));
}

export interface Snapshot {
  snapshot: PlacerSnapshot;
  /** Todos with blocks here that are now planned on another calendar. */
  moved: ReadonlySet<string>;
}

/** The owner's external events are those the last sync stored; a test may give its own. */
/**
 * What the operator's own-name calendar keeps by hand for Todos that are `@operator`'s now: planned work, counted once.
 * Which blocks count follows from the blocks and the calendar their Todo is on, and not from which Todos `@operator`'s
 * calendar plans: a Todo only dragged onto the grid has no auto-schedule, and its hour is taken all the same.
 */
function heldOnOwnName(db: DatabaseType, ownName: string, now: number): WorkBlock[] {
  const ours = new Set(db.prepare(
    `SELECT work_items.id FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
     WHERE work_items.id IN (SELECT todo_id FROM calendar_work_blocks WHERE owner = ?)
       AND work_items.status NOT IN ('done', 'cancelled') AND ${CALENDAR_OF_TODO_SQL} = '${OPERATOR_ASSIGNEE}'`,
  ).pluck().all(ownName) as string[]);
  return holdingBlocks(db, ownName, now).filter((block) => ours.has(block.todoId) && handPlaced(block)).map((block) => ({ ...block, pinned: true }));
}

/** Not by a sync: it logs the time Google lost as a change to the time the block has already, whenever it runs. */
const TIMED_AT_SQL = `SELECT at FROM calendar_changes
  WHERE entity = 'block' AND entity_id = ? AND source <> 'sync' AND ${SETS_TIME} ORDER BY rowid DESC LIMIT 1`;

/**
 * Marks the blocks an undo put back when they were already over. Nothing is placed in the past, so one whose time was last set after
 * it ended is such a block.
 */
function withRecords(db: DatabaseType, blocks: WorkBlock[], now: number): PlacerBlock[] {
  const timedAt = db.prepare(TIMED_AT_SQL).pluck();
  return blocks.map((block) => {
    // Only one that would be let go has to be told apart.
    if (handPlaced(block) || block.doneMin > 0 || Date.parse(block.end) > now) return block;
    const at = timedAt.get(block.id) as string | undefined;
    return at !== undefined && Date.parse(at) >= Date.parse(block.end) ? { ...block, record: true } : block;
  });
}

type DaysQuery = Omit<PreviewQuery, "fixedOnly">;

interface Assembled extends Snapshot {
  zone: string;
  orders: (coming?: readonly ComingDay[]) => CalendarOrders;
  fixed: readonly ComingDay[];
  periodEnds: ReadonlyMap<string, string>;
}

function assemble(db: DatabaseType, owner: string, config: CalendarConfigSource, given: readonly ExternalEvent[] | undefined, now: number): Assembled {
  const schedules = listSchedules(db, owner);
  const known = new Set(schedules.map((schedule) => schedule.id));
  const rows = db.prepare(TODOS_SQL).all({ owner }) as TodoRow[];
  const removed = removedSlots(db, owner);
  const operatorSlot = db.prepare(`SELECT ${OPERATOR_SLOT_SQL}`).pluck().get() as string | null;
  const periodEnds = new Map(rows.flatMap((row) => (row.periodEnd ? [[row.id, row.periodEnd] as const] : [])));
  const timeZone = ownerTimeZone(db, owner, config);
  const events = given ?? readExternalEvents(db, owner, timeZone);
  const own = ownerSettings(owner);
  const settings = placerSettings(own);
  const days: DaysQuery = { db, owner, config, now, lastDate: addDays(localDate(now, timeZone), settings.horizonDays) };
  const fixed = fixedDays(days);
  const ordersFor = orderReader({ db, config, owner, now });
  const { orders, reserved } = withFixedDays(days, fixed, ordersFor);
  // Only an order asks when a period ends, so a calendar with none reads as it did before there were any.
  const ordered = orders.length > 0;
  const todos = rows.map((row) => ({
    ...placerTodo(row, owner, known, owner === operatorSlot), periodStart: row.periodStart ?? undefined,
    ...(ordered && row.periodEnd ? { periodEnd: row.periodEnd } : {}), avoid: removed.get(row.id) ?? [],
  }));
  const snapshot: PlacerSnapshot = {
    timeZone,
    defaultScheduleId: readCalendarOwner(db, owner)?.defaultScheduleId ?? schedules[0]?.id ?? "",
    schedules,
    overrides: listOverrides(db, owner),
    // What the placer needs of busy time and no more: a note, or a change of kind, plans nothing differently, and must not
    // look like a change to a run's fingerprint. `reason: null` keeps the shape (and the hash) of a row without one.
    busy: listBusy(db, owner).map(({ kind: _kind, noted: _noted, note: _note, ...row }) => ({ ...row, reason: null })),
    external: placerExternal(events, todos),
    blocks: withRecords(db, holdingBlocks(db, owner, now), now),
    ...(owner === OPERATOR_ASSIGNEE && operatorSlot ? { elsewhere: heldOnOwnName(db, operatorSlot, now) } : {}),
    ...(reserved.length > 0 ? { reserved } : {}),
    todos,
    ...(ordered ? { orders } : {}),
    buffers: placerBuffers(own),
    settings,
  };
  const moved = new Set(rows.filter((row) => !isClosed(row.status) && row.calendar !== owner).map((row) => row.id));
  return { snapshot, moved, zone: timeZone, orders: ordersFor, fixed, periodEnds };
}

/** What the plan of the occurrences to come adds to a snapshot: the time they hold back, and the time a made Todo takes. */
function withPlan(snapshot: PlacerSnapshot, plan: PreviewPlan): PlacerSnapshot {
  if (plan.times.size === 0 && plan.keeps.size === 0 && plan.standing.length === 0) return snapshot;
  const held = [...plan.times.values()].flat();
  const reserved = [...(snapshot.reserved ?? []), ...held];
  return {
    ...snapshot,
    ...(reserved.length > 0 ? { reserved } : {}),
    ...(plan.standing.length > 0 ? { standing: plan.standing } : {}),
    todos: snapshot.todos.map((todo) => (plan.keeps.has(todo.id) ? { ...todo, keeps: plan.keeps.get(todo.id) } : todo)),
  };
}

export function buildSnapshot(db: DatabaseType, owner: string, config: CalendarConfigSource, given?: readonly ExternalEvent[], now = Date.now()): Snapshot {
  const { snapshot, moved } = assemble(db, owner, config, given, now);
  return { snapshot, moved };
}

/**
 * The snapshot for the run that places work: the time the placer finds for each occurrence of the owner's repeats to come is held
 * back from other work, and a Todo made from one takes its time (`preview-plan.ts`). `mode` is how that run places. Every other
 * reader of the calendar has it as `buildSnapshot` gives it, without them.
 */
export function buildPlanningSnapshot(db: DatabaseType, owner: string, config: CalendarConfigSource, now: number, mode: PlaceMode): Snapshot {
  const { snapshot, moved, zone, orders, fixed, periodEnds } = assemble(db, owner, config, undefined, now);
  const input = { db, owner, config, now, zone, base: snapshot, mode, orders, fixed, periodEnds, places: true };
  return { snapshot: withPlan(snapshot, planPreviews(input, snapshot.todos)), moved };
}

/** The time each occurrence of the owner's repeats with no fixed time is shown at, which a repair now would hold back for it. */
export function plannedPreviews(db: DatabaseType, owner: string, config: CalendarConfigSource, now: number): PlannedTimes {
  const { snapshot, zone, orders, fixed, periodEnds } = assemble(db, owner, config, undefined, now);
  return planPreviews({ db, owner, config, now, zone, base: snapshot, mode: "repair", orders, fixed, periodEnds }, snapshot.todos).times;
}
