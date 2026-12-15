import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem } from "../../work-items/store.js";
import type { Deferred } from "../actions.js";
import type { calendarView } from "../range.js";
import { readRun } from "../runs/store.js";
import { privateBoardsCarried } from "./detect.js";
import { recordMarks } from "./marks.js";
import { PRIVATE_NOTICE_KEY, privateNotice } from "./notice.js";
import { readsExternalEvents, type Visibility } from "./readable.js";

/**
 * Private boards on what the calendar answers (FR-073, call C23). A calendar holds every Todo of its owner and the
 * placer sees them all; only the reply is narrowed. For a reader who is not on a Todo's board its blocks read as busy
 * time, and everything else about it is left out. Who may read what is `Visibility`'s answer, here as everywhere.
 */

/** Whether the Todo is on a private board, whoever is asking. */
export const isPrivateTodo = (db: DatabaseType, visibility: Visibility, todoId: string): boolean =>
  visibility.active && privateBoardsCarried(db, { todos: [todoId] }).length > 0;

type CalendarView = ReturnType<typeof calendarView>;

/**
 * A run's reasons are its own words, which can name anything its session was shown. They go to whoever may open the
 * calendar and is on every private board that session carries, as the run's record does (calendar/runs/routes.ts). That
 * is more readers than its transcript has: a run on a member's calendar is read whole by that member alone (call C38).
 * A session given them is marked with what that one carries (FR-078), and `heard` collects the run's session for the
 * reply's notice (FR-077).
 */
export function hearRunSession(
  db: DatabaseType, visibility: Visibility, sessionId: string | null | undefined, heard: Set<string>,
): boolean {
  const boards = privateBoardsCarried(db, { sessions: sessionId ? [{ id: sessionId }] : [] });
  if (!boards.every((board) => visibility.canReadBoard(board))) return false;
  if (sessionId && visibility.reader.kind === "session") {
    recordMarks(db, visibility.reader.sessionId, boards);
    heard.add(sessionId);
  }
  return true;
}

/** What a reply that hands a session a run's words opens with, when those carry private content. */
export function runNotice(db: DatabaseType, heard: ReadonlySet<string>): { [PRIVATE_NOTICE_KEY]?: string } {
  const notice = privateNotice(db, { sessions: [...heard].map((id) => ({ id })) });
  return notice ? { [PRIVATE_NOTICE_KEY]: notice } : {};
}

/** On whatever a run's words were kept from, so that a reader can be told so and not that there were none. */
export interface Withheld { reasonWithheld?: true }

/** A block's stored reason as this reader may have it: a run's words only as `hearRunSession` gives them. */
export function blockReason(
  db: DatabaseType, visibility: Visibility, blockId: string, reason: string, heard: Set<string>,
): { reason: string } & Withheld {
  if (!visibility.active || !reason) return { reason };
  const runId = db.prepare(RUN_OF_BLOCK_SQL).pluck().get(blockId) as string | null | undefined;
  return runId && !hearRunSession(db, visibility, readRun(db, runId)?.sessionId, heard) ? { reason: "", reasonWithheld: true } : { reason };
}

const RUN_ACTOR = "run:";
const RUN_OF_BLOCK_SQL = "SELECT run_id FROM calendar_work_blocks WHERE id = ?";

function blockReply(db: DatabaseType, visibility: Visibility, block: CalendarView["blocks"][number], heard: Set<string>) {
  const marked = { ...block, private: isPrivateTodo(db, visibility, block.todoId) };
  if (visibility.canReadTodo(block.todoId)) return { ...marked, ...blockReason(db, visibility, block.id, block.reason, heard) };
  const { todoId: _todoId, title: _title, estimateMin: _estimateMin, estimateKind: _estimateKind, ...busy } = marked;
  // The reason can name the deadline, so it goes with the rest.
  return { ...busy, doneMin: 0, deadlineState: null, reason: "" };
}

/** A block of `todoId` that overlaps the named one: a conflict pair carries only its first block. */
const OVERLAPPING_SQL = `
  SELECT mine.id FROM calendar_work_blocks other JOIN calendar_work_blocks mine
    ON mine.owner = other.owner AND mine.todo_id = ? AND mine."start" < other."end" AND mine."end" > other."start"
   WHERE other.id = ? ORDER BY mine."start" LIMIT 1`;

type AtRiskRow = CalendarView["atRisk"][number];

const busyConflict = (todoId: string, title: string | null, blockId: string | null) =>
  ({ kind: "conflict" as const, todoId, title, blockId, with: { kind: "busy" as const } });

/**
 * A conflict between two Todos, as this reader may have it. The placer names an overlapping pair once, under the block
 * that starts first, so it is turned round for a reader who may see only the other side.
 */
function pairRow(db: DatabaseType, visibility: Visibility, item: Extract<AtRiskRow, { kind: "conflict" }>) {
  const first = visibility.canReadTodo(item.todoId);
  const second = visibility.canReadTodo(item.with.id);
  if (first === second) return first ? item : undefined;
  if (first) return busyConflict(item.todoId, item.title, item.blockId);
  const blockId = db.prepare(OVERLAPPING_SQL).pluck().get(item.with.id, item.blockId) as string | undefined;
  return busyConflict(item.with.id, getWorkItem(item.with.id)?.title ?? null, blockId ?? null);
}

function atRiskRow(db: DatabaseType, visibility: Visibility, item: AtRiskRow) {
  if (item.kind === "conflict" && item.with.kind === "todo") return pairRow(db, visibility, item);
  return visibility.canReadTodo(item.todoId) ? item : undefined;
}

/** Items about a hidden Todo go. Several hidden blocks over one of the reader's read as one stretch of busy time. */
function atRiskReply(db: DatabaseType, visibility: Visibility, items: CalendarView["atRisk"]) {
  const rows = items.flatMap((item) => atRiskRow(db, visibility, item) ?? []);
  return [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()];
}

/**
 * What the reader gets of an external event (FR-063): its times, and for the calendar's owner and those granted on
 * their personal board also what it is and where it came from.
 */
function externalReply(db: DatabaseType, visibility: Visibility, owner: string, events: CalendarView["external"]) {
  const mine = events.length > 0 && readsExternalEvents(db, visibility.reader, owner);
  return events.map(({ calendarId, eventId, title, todoId, calendarIgnored, ...times }) => {
    if (!mine) return times;
    // A Todo made from it on a board the reader is not on carries its title.
    if (todoId && !visibility.canReadTodo(todoId)) return { ...times, calendarId, eventId, calendarIgnored };
    return { ...times, calendarId, eventId, calendarIgnored, title, ...(todoId ? { todoId } : {}) };
  });
}

/** The last run, counting only what it changed of Todos this reader may read, as the run's own record does. */
function lastRunReply(db: DatabaseType, visibility: Visibility, lastRun: CalendarView["lastRun"]) {
  const changes = lastRun && readRun(db, lastRun.id)?.changes;
  return changes ? { ...lastRun, changeCount: changes.filter((change) => visibility.canReadTodo(change.todoId)).length } : lastRun;
}

export function calendarReply(db: DatabaseType, visibility: Visibility, calendar: CalendarView) {
  const view = { ...calendar, external: externalReply(db, visibility, calendar.owner, calendar.external) };
  if (!visibility.active) return view;
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  const heard = new Set<string>();
  const blocks = view.blocks.map((block) => blockReply(db, visibility, block, heard));
  const changedSinceSeen = view.changedSinceSeen.filter(readable).map((entry) => {
    const runId = entry.reason && entry.actor.startsWith(RUN_ACTOR) ? entry.actor.slice(RUN_ACTOR.length) : undefined;
    return runId && !hearRunSession(db, visibility, readRun(db, runId)?.sessionId, heard)
      ? { ...entry, reason: null, reasonWithheld: true } : entry;
  });
  return {
    ...runNotice(db, heard),
    ...view,
    blocks,
    deadlines: view.deadlines.filter(readable),
    unscheduled: view.unscheduled.filter(readable),
    atRisk: atRiskReply(db, visibility, view.atRisk),
    lastRun: lastRunReply(db, visibility, view.lastRun),
    changedSinceSeen,
  };
}

/** What lightening a day answers: the moves of the Todos the reader may see. */
export function deferReply(visibility: Visibility, done: Deferred): Deferred {
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  return { ...done, moved: done.moved.filter(readable), added: done.added.filter(readable) };
}
