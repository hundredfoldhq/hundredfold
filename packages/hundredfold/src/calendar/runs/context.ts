import type { Database as DatabaseType } from "better-sqlite3";
import { ownerVisibility } from "../../accounts/member-visibility.js";
import { expandBusy, place } from "../placer/place.js";
import { isTodoId } from "../../work-items/id.js";
import { boardNamesOfTodos } from "../board-hues.js";
import type { PlacerBlock, PlacerResult, PlacerSnapshot, PlacerTodo } from "../placer/types.js";
import { listBusy, type WorkBlock } from "../placement-store.js";
import { calendarsNamedIn, privateBoardsCarried } from "../privacy/detect.js";
import { recordMarks } from "../privacy/marks.js";
import { routeNotice } from "../privacy/notice.js";
import type { Visibility } from "../privacy/readable.js";
import { projectsNamed } from "../project-names.js";
import { buildSnapshot } from "../snapshot.js";
import type { CalendarConfigSource } from "../store.js";
import { DAY_MS, MINUTE_MS, toInstant, toMin, zoneOf } from "../time.js";
import { titlesOf } from "../titles.js";
import { ownerSettings } from "./config.js";
import { earlierReasons } from "./earlier-words.js";
import { recordRunTodos } from "./store.js";

/**
 * What a run is told about its calendar (contracts/mcp-calendar.md, `calendar_run_context`). It acts for the calendar's
 * owner and reads what they may: a Todo they may not is busy time here, whoever the session's employee is (FR-073).
 */

export function runReader(db: DatabaseType, owner: string): Visibility {
  return ownerVisibility(db, owner);
}

function todoEntry(todo: PlacerTodo, title: string, { board, project }: Place) {
  const { id: todoId, closed: _closed, createdAt, progressMin, estimateMin, ...rest } = todo;
  const remainingMin = estimateMin === null ? null : Math.max(0, estimateMin - progressMin);
  return { todoId, title, ...(board ? { board } : {}), ...(project ? { project } : {}), createdAt, estimateMin, remainingMin, ...rest };
}

/** Where a Todo is, by name, for a person's own rules to speak of (specs/018-todo-projects, FR-033). The placer reads neither. */
interface Place { board?: string; project?: string }

function placesOf(db: DatabaseType, visibility: Visibility, todoIds: readonly string[]): (todoId: string) => Place {
  const boards = boardNamesOfTodos(db, visibility, todoIds);
  const projects = projectsNamed(visibility, todoIds);
  return (todoId) => ({ board: boards.get(todoId), project: projects.get(todoId)?.name });
}

/** Busy time from the run's start to the end of the horizon, one entry per occurrence. */
function busyAhead(db: DatabaseType, owner: string, snapshot: PlacerSnapshot, now: number) {
  const rows = new Map(listBusy(db, owner).map((block) => [block.id, block]));
  const window = { start: Math.floor(now / MINUTE_MS), end: Math.ceil(now / MINUTE_MS) + snapshot.settings.horizonDays * 24 * 60 };
  return expandBusy(snapshot.busy, zoneOf(snapshot.timeZone), window)
    .sort((a, b) => a.start - b.start)
    .map(({ block, start, end }) => {
      const row = rows.get(block.id);
      // The words a run is given are the row's: private ones are held beside it, and are "Busy" here whoever the owner is.
      return {
        title: row?.title ?? (row?.kind === "block" ? "Block time" : "Busy"), kind: row?.kind ?? "unavailable",
        ...(row?.note ? { note: row.note } : {}), start: toInstant(start), end: toInstant(end), allDay: block.allDay,
      };
    });
}

/** Meetings that take time, as times alone: the words of an invitation are somebody else's, and no run needs them. */
function meetingsAhead(snapshot: PlacerSnapshot, now: number) {
  const until = now + snapshot.settings.horizonDays * DAY_MS;
  return snapshot.external
    .filter((event) => event.busy && !event.ignored && Date.parse(event.end) > now && Date.parse(event.start) < until)
    .map(({ start, end, allDay }) => ({ start, end, allDay }))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** The placer's blocks are the stored rows, so each still has what was written on it. */
type StoredBlock = PlacerBlock & Pick<WorkBlock, "runId" | "reason">;

/** Blocks still to come or running; one of a Todo the owner may not read is only busy time. */
function blocksAhead(snapshot: PlacerSnapshot, now: number, readable: ReadonlySet<string>, worded: (block: StoredBlock) => StoredBlock) {
  return (snapshot.blocks as StoredBlock[]).filter((block) => toMin(block.end) > now / MINUTE_MS).map((block) =>
    readable.has(block.todoId) ? worded(block) : { start: block.start, end: block.end, busy: true });
}

/** Which Todo starts after which, of those whose names the run may have. */
function ordersOf({ orders = [] }: PlacerSnapshot, readable: ReadonlySet<string>, reads: (todoId: string) => boolean) {
  return orders.filter(({ later, earlier }) => readable.has(later) && reads(earlier))
    .map(({ later, earlier, must }) => ({ todoId: later, comesAfter: earlier, ...(must ? { must: true } : {}) }));
}

function proposalOf(result: PlacerResult, readable: ReadonlySet<string>, reads: (todoId: string) => boolean) {
  const mine = <T extends { todoId: string }>(items: readonly T[]): T[] => items.filter((item) => readable.has(item.todoId));
  return {
    adds: mine(result.adds),
    moves: mine(result.moves),
    removes: mine(result.removes),
    deadlines: mine(result.deadlines).map(({ todoId, state, dueAt, shortfallMin, why }) =>
      ({ todoId, state, dueAt, shortfallMin, why: why?.text ?? null })),
    // Waiting is told without the name of an earlier one the calendar's owner may not read.
    unplaced: mine(result.unplaced).map((item) => (item.waitsFor ? { ...item, waitsFor: item.waitsFor.filter(reads) } : item)),
  };
}

const ORDER_RULE = "A Todo in the proposal's `orders` starts after the one it comes after has ended.";

/** The Todos a reply's entries name. */
const todosIn = (entries: ReadonlyArray<object>): string[] =>
  entries.flatMap((entry) => ("todoId" in entry && typeof entry.todoId === "string" ? [entry.todoId] : []));

const RULES = [
  "Only auto-scheduled Todos; never a pinned block, a fixed time, a block with work done or one that has started.",
  "Blocks sit on 5-minute steps, inside the Todo's schedule and after its start date, clear of busy time, days off, buffers and other blocks.",
  "Only a hard deadline may use buffer time or hours outside its schedule, and only up to the deadline.",
  "A block is at least the minimum chunk unless it is the last remainder; a no-chunks Todo is one block; daily caps hold.",
  "A block that starts within the freeze window moves only if something now lies over it.",
  "No Todo gets more time than it has remaining. An estimate a person confirmed is not yours to change.",
  "A block changed by anyone since the run started is left alone.",
];

export interface RunContextInput {
  db: DatabaseType;
  owner: string;
  runId: string;
  sessionId: string;
  config: CalendarConfigSource;
  now: number;
}

export function runContext({ db, owner, runId, sessionId, config, now }: RunContextInput) {
  const { snapshot } = buildSnapshot(db, owner, config);
  const visibility = runReader(db, owner);
  const readableIds = snapshot.todos.map((todo) => todo.id).filter((id) => visibility.canReadTodo(id));
  const readable = new Set(readableIds);
  const titles = titlesOf(db, readableIds);
  const placeOf = placesOf(db, visibility, readableIds);
  const at = new Date(now).toISOString();
  const settings = ownerSettings(owner);
  // An earlier one is named by its Todo alone: a repeat, or a day of one still to come, is left out, as one the owner may not read is.
  const reads = (id: string) => isTodoId(id) && visibility.canReadTodo(id);
  const orders = ordersOf(snapshot, readable, reads);
  const told = new Set<string>();
  const reasonOf = earlierReasons(db, visibility, { runId, sessionId }, told);
  const context = {
    runId,
    owner,
    now: at,
    timeZone: snapshot.timeZone,
    horizonDays: snapshot.settings.horizonDays,
    rules: orders.length > 0 ? [...RULES, ORDER_RULE] : RULES,
    settings: {
      defaultEstimateMin: settings.defaultEstimateMin,
      defaultMinChunkMin: settings.defaultMinChunkMin,
      freezeWindowMin: settings.freezeWindowMin,
      buffers: snapshot.buffers,
    },
    defaultScheduleId: snapshot.defaultScheduleId,
    schedules: snapshot.schedules,
    overrides: snapshot.overrides,
    busy: busyAhead(db, owner, snapshot, now),
    external: meetingsAhead(snapshot, now),
    blocks: blocksAhead(snapshot, now, readable, (block) => ({ ...block, ...reasonOf(block) })),
    todos: snapshot.todos.filter((todo) => !todo.closed && readable.has(todo.id)).map((todo) => todoEntry(todo, titles.get(todo.id) ?? "", placeOf(todo.id))),
    proposal: { ...proposalOf(place(snapshot, at, "replan"), readable, reads), ...(orders.length > 0 ? { orders } : {}) },
  };
  // An earlier one may be on no calendar, or on another: it is named here all the same.
  const earlier = orders.map((order) => order.comesAfter);
  // The session has read these boards: what it may then write or say is held to them (FR-078).
  recordMarks(db, sessionId, privateBoardsCarried(db, { todos: [...readableIds, ...earlier], eventsOf: calendarsNamedIn(db, context) }));
  // What it writes may name any Todo it was just given: a later run's owner has to be able to read them all.
  recordRunTodos(db, runId, [...todosIn([...context.todos, ...context.blocks, ...Object.values(context.proposal).flat()]), ...earlier]);
  return { ...routeNotice(db, { boards: told }, sessionId), ...context };
}
