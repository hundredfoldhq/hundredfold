import type { Database as DatabaseType } from "better-sqlite3";
import { isTodoId } from "../../work-items/id.js";
import { getWorkItem } from "../../work-items/store.js";
import type { Deferred } from "../actions.js";
import { doneAhead } from "../done-ahead.js";
import type { TellEnd } from "../orders/ends.js";
import type { calendarView } from "../range.js";
import { readRun } from "../runs/store.js";
import { privateBoardsCarried } from "./detect.js";
import { recordMarks } from "./marks.js";
import { PRIVATE_NOTICE_KEY, privateNotice } from "./notice.js";
import { readsExternalEvents, type Visibility } from "./readable.js";
import { heardBoards, hearWords, liveWords, liveWordsOf, type WordSet } from "./words.js";
import type { BusyBlock, DayOverride } from "../placement-store.js";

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

/**
 * What a reply that hands a session a run's words, or private words kept on a calendar, opens with: those carry private
 * content. `heard` holds the runs' sessions, and `hearWords` notes the boards of the words beside it.
 */
export function runNotice(db: DatabaseType, heard: ReadonlySet<string>): { [PRIVATE_NOTICE_KEY]?: string } {
  const notice = privateNotice(db, { sessions: [...heard].map((id) => ({ id })), boards: heardBoards(heard) });
  return notice ? { [PRIVATE_NOTICE_KEY]: notice } : {};
}

/** A field of a thing's private words as this reader may have it (C56.3), or undefined. */
const shown = (db: DatabaseType, visibility: Visibility, set: WordSet | undefined, field: string, heard: Set<string>): string | undefined =>
  hearWords(db, visibility, set?.get(field), heard);

/**
 * The busy time a write answers with, as its caller may have it: its title and note are the words the block holds, or
 * the private ones when the caller may read them (and then is marked with their boards, as a read marks it).
 */
export function busyReply(db: DatabaseType, visibility: Visibility, block: BusyBlock, version: number) {
  const heard = new Set<string>();
  const words = liveWords(db, "busy", block.id);
  const { createdBy: _createdBy, noted: _noted, ...row } = block;
  const busy = {
    ...row, title: shown(db, visibility, words, "title", heard) ?? row.title, note: shown(db, visibility, words, "note", heard) ?? row.note,
  };
  return { ...runNotice(db, heard), busy, version };
}

/** The same for a day's change. */
export function overrideReply(db: DatabaseType, visibility: Visibility, override: DayOverride, version: number) {
  const heard = new Set<string>();
  const words = liveWords(db, "override", `${override.owner}/${override.date}`);
  const { date, kind, ranges } = override;
  const reason = shown(db, visibility, words, "reason", heard) ?? override.reason;
  return { ...runNotice(db, heard), override: { date, kind, ranges, reason }, version };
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

type NamedBlock = ReturnType<typeof named>["blocks"][number];

function blockReply(db: DatabaseType, visibility: Visibility, block: NamedBlock, heard: Set<string>) {
  const marked = { ...block, private: isPrivateTodo(db, visibility, block.todoId) };
  if (visibility.canReadTodo(block.todoId)) return { ...marked, ...blockReason(db, visibility, block.id, block.reason, heard) };
  const { todoId: _todoId, title: _title, estimateMin: _estimateMin, estimateKind: _estimateKind, preferredTime: _preferredTime, todoDone: _todoDone,
    after: _after, outOfOrder: _outOfOrder, ...busy } = marked as typeof marked & { preferredTime?: string; after?: unknown; outOfOrder?: true };
  // The reason can name the deadline, so it goes with the rest.
  return { ...busy, doneMin: 0, deadlineState: null, reason: "" };
}

/** A block of `todoId` that overlaps the named one: a conflict pair carries only its first block. */
const OVERLAPPING_SQL = `
  SELECT mine.id FROM calendar_work_blocks other JOIN calendar_work_blocks mine
    ON mine.owner = other.owner AND mine.todo_id = ? AND mine."start" < other."end" AND mine."end" > other."start"
   WHERE other.id = ? ORDER BY mine."start" LIMIT 1`;

/**
 * A run's at-risk list as whoever `readable` answers for may have it: an item about a Todo they may not read is left out,
 * a conflict with one is a conflict with busy time, and an order with one for its earlier end names none, nor one with a
 * repeat there. The run is told its list through this, and its record is kept and read through it.
 */
export function runAtRisk<T extends { todoId: string }>(items: readonly T[], readable: (todoId: string) => boolean): T[] {
  return items.filter((item) => readable(item.todoId)).map((item) => {
    const { with: other, earlier } = item as { with?: { kind: string; id?: string }; earlier?: string };
    const kept = other?.kind === "todo" && !readable(other.id!) ? { ...item, with: { kind: "busy" } } : item;
    return earlier !== undefined && !(isTodoId(earlier) && readable(earlier)) ? { ...kept, earlier: null } : kept;
  });
}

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
  // A held repeat names no Todo, and `ofReadRepeats` has already left it out for whoever may not read the repeat.
  if (item.todoId === undefined) return item;
  return visibility.canReadTodo(item.todoId) ? item : undefined;
}

/**
 * A held repeat is shown to whoever may read the repeat and to nobody else. Asked of every reply, private boards or none:
 * a member can lose a board that is not private, and a session held to a department reads no repeat.
 */
const ofReadRepeats = (items: CalendarView["atRisk"], tell: TellEnd): CalendarView["atRisk"] =>
  items.filter((item) => item.todoId !== undefined || tell(item.seriesId!) !== null);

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
  return events.map(({ calendarId, eventId, title, todoId, blockId, doneMin, todoDone, calendarIgnored, ...times }) => {
    if (!mine) return times;
    // A Todo made from it on a board the reader is not on carries its title.
    if (todoId && !visibility.canReadTodo(todoId)) return { ...times, calendarId, eventId, calendarIgnored };
    // Which block holds a linked Todo's time, and how much is done, go with the Todo's id and no further.
    const todo = todoId ? { todoId, ...(blockId ? { blockId, doneMin } : {}), ...(todoDone ? { todoDone } : {}) } : {};
    return { ...times, calendarId, eventId, calendarIgnored, title, ...todo };
  });
}

/** The last run, counting only what it changed of Todos this reader may read, as the run's own record does. */
function lastRunReply(db: DatabaseType, visibility: Visibility, lastRun: CalendarView["lastRun"]) {
  const changes = lastRun && readRun(db, lastRun.id)?.changes;
  return changes ? { ...lastRun, changeCount: changes.filter((change) => visibility.canReadTodo(change.todoId)).length } : lastRun;
}

/** The busy time and day changes of a calendar, with the private words the reader may have put on them (C56). */
function withWords(db: DatabaseType, visibility: Visibility, view: CalendarView, heard: Set<string>) {
  const busyWords = liveWordsOf(db, view.owner, "busy");
  const dayWords = liveWordsOf(db, view.owner, "override");
  return {
    busy: view.busy.map((row) => ({
      ...row, title: shown(db, visibility, busyWords.get(row.id), "title", heard) ?? row.title,
      note: shown(db, visibility, busyWords.get(row.id), "note", heard) ?? row.note,
    })),
    overrides: view.overrides.map((row) => ({
      ...row, reason: shown(db, visibility, dayWords.get(`${view.owner}/${row.date}`), "reason", heard) ?? row.reason,
    })),
  };
}

/**
 * A repeat's occurrences to come, as this reader may have them. One on a board the reader may not read is there, and
 * what day and hour it takes is told, but not what it is: it has no title, as a repeat does for its owner who lost the
 * board (`withheldSeries`), and `private` says so. Nothing says which board it is on. A session that is given the title
 * of one on a private board takes the board's mark, as it does for a Todo's (FR-078).
 */
function previewsReply(db: DatabaseType, visibility: Visibility, previews: CalendarView["previews"]) {
  const shown = previews.filter(({ board }) => visibility.canReadBoard(board));
  if (visibility.reader.kind === "session" && shown.length > 0) {
    recordMarks(db, visibility.reader.sessionId, privateBoardsCarried(db, { boards: shown.map(({ board }) => board) }));
  }
  return previews.map(({ board, ...preview }) => {
    if (visibility.canReadBoard(board)) return { ...preview, private: false };
    // The instant a private repeat starts its employee is not told: it takes no time, so there is no busy hour to show.
    const { startsAt: _withheld, ...rest } = preview;
    return { ...rest, title: "", private: true };
  });
}

/**
 * The earlier ends the calendar's orders name, each as this reader may have it: by what it is, or null. A block the reader
 * may not open loses them with the rest.
 */
function named(view: CalendarView, tell: TellEnd) {
  const all = (ids: readonly string[]) => ids.map(tell);
  return {
    blocks: view.blocks.map(({ after, ...block }) => (after ? { ...block, after: all(after) } : block)),
    unscheduled: view.unscheduled.map(({ waitsFor, ...row }) => (waitsFor ? { ...row, waitsFor: all(waitsFor) } : row)),
  };
}

/** Without a `tell` no earlier end is named to anybody. */
export function calendarReply(db: DatabaseType, visibility: Visibility, calendar: CalendarView, tell: TellEnd = () => null) {
  const ends = named(calendar, tell);
  const risks = ofReadRepeats(calendar.atRisk, tell);
  const endsOfRisk = <T extends object>(items: readonly T[]) =>
    items.map((item) => ("earlier" in item ? { ...item, earlier: tell(item.earlier as string) } : item));
  const view = {
    ...calendar, external: externalReply(db, visibility, calendar.owner, calendar.external),
    previews: previewsReply(db, visibility, calendar.previews),
    blocks: ends.blocks, unscheduled: ends.unscheduled, atRisk: endsOfRisk(risks),
  };
  if (!visibility.active) return view;
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  const heard = new Set<string>();
  // Time that was done before it began is free, so to a reader who may not know what it was it is not there.
  const free = new Set(doneAhead(db, calendar.owner, Date.now()).map(({ id }) => id));
  const blocks = view.blocks.filter((block) => readable(block) || !free.has(block.id)).map((block) => blockReply(db, visibility, block, heard));
  const changedSinceSeen = view.changedSinceSeen.filter(readable).map((entry) => {
    const runId = entry.reason && entry.actor.startsWith(RUN_ACTOR) ? entry.actor.slice(RUN_ACTOR.length) : undefined;
    return runId && !hearRunSession(db, visibility, readRun(db, runId)?.sessionId, heard)
      ? { ...entry, reason: null, reasonWithheld: true } : entry;
  });
  return {
    ...view,
    ...withWords(db, visibility, calendar, heard),
    ...runNotice(db, heard),
    blocks,
    deadlines: view.deadlines.filter(readable),
    overdue: view.overdue.filter(readable),
    starts: view.starts.filter(readable),
    unscheduled: view.unscheduled.filter(readable),
    atRisk: endsOfRisk(atRiskReply(db, visibility, risks)),
    lastRun: lastRunReply(db, visibility, view.lastRun),
    changedSinceSeen,
  };
}

/** What lightening a day answers: the moves of the Todos the reader may see. */
export function deferReply(visibility: Visibility, done: Deferred): Deferred {
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  return { ...done, moved: done.moved.filter(readable), added: done.added.filter(readable) };
}
