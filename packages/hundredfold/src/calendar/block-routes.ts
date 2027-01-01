import type { Database as DatabaseType } from "better-sqlite3";
import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import type { CalendarCaller } from "./caller.js";
import { lastChangeOf } from "./change-log.js";
import { closeForMark, finishesTodo, ownClose, type Closed } from "./mark-close.js";
import { commitChangeSet, type ChangeSet } from "./changes.js";
import { onlyFields, readInteger, readReason, readText, readTime, type Body } from "./input.js";
import { deleteBlock, insertBlock, readBlock, updateBlock, type WorkBlock } from "./placement-store.js";
import { blockReason, isPrivateTodo, runNotice } from "./privacy/calendar-replies.js";
import { runHearer } from "./privacy/run-words.js";
import { addProgress } from "./progress.js";
import {
  authorOf, CalendarError, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, requireTodoWrite, type CalendarRequest, type CalendarRoute,
} from "./request.js";
import { ownerTimeZone } from "./store.js";
import { GRID_MIN, isOnGrid, MINUTE_MS } from "./time.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/** Work blocks a person places, moves, marks done and deletes, and marking "what moved" as seen. */

const MAX_BLOCK_MIN = 24 * 60;
const GRID_MS = GRID_MIN * MINUTE_MS;

const minutesBetween = (start: string, end: string): number => (Date.parse(end) - Date.parse(start)) / MINUTE_MS;

interface Write {
  r: CalendarRequest;
  db: DatabaseType;
  caller: CalendarCaller;
  body: Body;
}

async function writeOf(r: CalendarRequest, optional = false): Promise<Write | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const body = await (optional ? readOptionalBody : readCalendarBody)(r.req, r.res);
  return body && { r, db: initDb(), caller, body };
}

function blockView({ db, r }: Write, block: WorkBlock, heard: Set<string>) {
  const { id, todoId, start, end, source, pinned, doneMin, reason } = block;
  const state = db.prepare("SELECT state FROM calendar_deadline_states WHERE todo_id = ?").pluck().get(todoId) as string | undefined;
  const title = getWorkItem(todoId)?.title ?? null;
  const { estimateMin, estimateKind } = readScheduleFields(db, todoId);
  const visibility = r.deps.visibility();
  return {
    id, todoId, title, start, end, source, pinned, doneMin, deadlineState: state ?? null, estimateMin, estimateKind,
    private: isPrivateTodo(db, visibility, todoId), ...blockReason(db, visibility, id, reason, runHearer(db, visibility, heard)),
  };
}

/** What a write of a block answers. */
function written(write: Write, block: WorkBlock) {
  const heard = new Set<string>();
  const view = blockView(write, block, heard);
  return { ...runNotice(write.db, heard), owner: block.owner, block: view, version: block.version };
}

/** A block's times, checked: on the 5-minute grid, in order and no longer than a day. */
function checkSpan(start: string, end: string): void {
  if (!isOnGrid(Date.parse(start)) || !isOnGrid(Date.parse(end))) throw invalid("start and end must be on 5-minute steps");
  const length = minutesBetween(start, end);
  if (length <= 0) throw invalid("end must be after start");
  if (length > MAX_BLOCK_MIN) throw invalid("a work block may last at most a day");
}

function readAt(write: Write, value: unknown, field: string, owner: string): string {
  const zone = ownerTimeZone(write.db, write.caller.kind === "person" ? write.caller.slot : owner, write.r.deps.getConfig());
  return new Date(readTime(value, field, zone)).toISOString();
}

/** The open Todo a new block is for, which must be on this calendar. */
function todoForBlock({ db, r, body }: Write, owner: string): WorkItem {
  const id = readText(body.todoId, "todoId", 64);
  const item = isTodoId(id) ? getWorkItem(id) : undefined;
  // A Todo the caller may not read is answered as one that does not exist (FR-073).
  if (!item || !r.deps.visibility().canReadTodo(item.id)) throw missing("Todo");
  if (scheduleOwnerOf(readScheduleFields(db, item.id), item) !== owner) {
    throw new CalendarError(400, "calendar_todo_elsewhere", "That Todo is on another calendar");
  }
  if (item.status === "done" || item.status === "cancelled") {
    throw new CalendarError(409, "calendar_todo_closed", "That Todo is closed");
  }
  return item;
}

/** A person-placed block is pinned: nothing but its person moves it. */
async function createBlock(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const owner = write && ownerFor(r, write.caller, write.body.owner);
  if (!write || !owner) return;
  onlyFields(write.body, ["owner", "todoId", "start", "end", "reason"]);
  const item = todoForBlock(write, owner);
  if (r.deps.refuseDetached(item.id)) return;
  const start = readAt(write, write.body.start, "start", owner);
  const end = readAt(write, write.body.end, "end", owner);
  checkSpan(start, end);
  const author = authorOf(write.caller, owner, readReason(write.body.reason));
  const block = commitChangeSet(write.db, owner, author, (set) => insertBlock(write.db, set,
    { todoId: item.id, start, end, source: "person", pinned: true, doneMin: 0, runId: null, reason: "Placed by hand" }));
  json(r.res, written(write, block), 201);
}

/** The stored block a route names, if this caller may use its calendar and was not detached from its Todo. */
function namedBlock(write: Write): WorkBlock | undefined {
  const block = readBlock(write.db, write.r.params.id!);
  if (!block || !write.r.deps.visibility().canReadTodo(block.todoId)) throw missing("work block");
  if (!ownerFor(write.r, write.caller, block.owner)) return undefined;
  return write.r.deps.refuseDetached(block.todoId) ? undefined : block;
}

/** A fixed block is its Todo's fixed time: placed by repair, so only the Todo's own field moves it. */
function refuseFixedMove(block: WorkBlock): void {
  if (block.source === "fixed") {
    throw new CalendarError(409, "calendar_fixed_block", "That block is the Todo's fixed time: change fixedStart on the Todo");
  }
}

/**
 * Removing a fixed block is refused only while it is the block of the Todo's current fixed time. One the Todo no longer
 * stands on (its fixed time was cleared or moved on) is a leftover, and a person may remove it.
 */
function refuseFixedRemoval(db: DatabaseType, block: WorkBlock): void {
  if (block.source !== "fixed") return;
  const { fixedStart } = readScheduleFields(db, block.todoId);
  if (fixedStart === null || Date.parse(fixedStart) !== Date.parse(block.start)) return;
  refuseFixedMove(block);
}

/** Where the body puts the block: a start alone keeps the length, an end alone resizes. */
function newSpan(write: Write, block: WorkBlock): { start: string; end: string; moved: boolean } {
  const { body } = write;
  if (body.start === undefined && body.end === undefined) return { start: block.start, end: block.end, moved: false };
  const start = body.start === undefined ? block.start : readAt(write, body.start, "start", block.owner);
  const length = minutesBetween(block.start, block.end) * MINUTE_MS;
  const end = body.end === undefined ? new Date(Date.parse(start) + length).toISOString() : readAt(write, body.end, "end", block.owner);
  checkSpan(start, end);
  return { start, end, moved: true };
}

/** The minutes done the block will hold. One cut short when it was marked done holds more than its length, and keeps them. */
function doneAfter(write: Write, block: WorkBlock, length: number): number {
  const { doneMin } = write.body;
  const done = doneMin === undefined ? block.doneMin : readInteger(doneMin, "doneMin", 0, Math.max(length, block.doneMin));
  if (done > length && length < minutesBetween(block.start, block.end)) throw invalid("the block would be shorter than what is marked done on it");
  return done;
}

function patchedBlock(write: Write, block: WorkBlock): WorkBlock {
  onlyFields(write.body, ["start", "end", "pinned", "doneMin", "reason"]);
  const { pinned } = write.body;
  if (pinned !== undefined && typeof pinned !== "boolean") throw invalid("pinned must be a boolean");
  const { start, end, moved } = newSpan(write, block);
  if (moved || pinned === false) refuseFixedMove(block);
  const done = doneAfter(write, block, minutesBetween(start, end));
  // Moving a block pins it, unless the same request says otherwise.
  const words = moved ? { reason: "Moved by hand", runId: null } : {};
  return { ...block, start, end, doneMin: done, pinned: pinned ?? (moved || block.pinned), ...words };
}

/** What marking all of a block done does to it while its end is still ahead. */
type DoneEarly = { cut: WorkBlock } | "gone" | undefined;

/**
 * A block marked done before its end gives up the time it has left, for the work after it. One under way ends now, with all of its
 * length counted: what stays is when it was worked on. One that has not begun was worked on at no time the calendar knows of, so it
 * goes, and its progress stays on the Todo, unless that finishes the Todo: then it stays, as what was done (done-ahead.ts). A fixed
 * time still ahead stays where it is: that is the Todo's to change.
 */
function doneEarly(before: WorkBlock, next: WorkBlock, now: number): DoneEarly {
  const length = minutesBetween(next.start, next.end);
  const moved = before.start !== next.start || before.end !== next.end;
  if (moved || next.doneMin <= before.doneMin || next.doneMin < length) return undefined;
  const end = Math.ceil(now / GRID_MS) * GRID_MS;
  if (Date.parse(next.end) <= end) return undefined;
  if (Date.parse(next.start) < end) return { cut: { ...next, end: new Date(end).toISOString() } };
  return next.source === "fixed" ? undefined : "gone";
}

const DONE_AHEAD = "Done before it began";

function storePatched(db: DatabaseType, set: ChangeSet, block: WorkBlock, next: WorkBlock, early: DoneEarly): WorkBlock {
  if (early !== "gone") return updateBlock(db, set, block, early?.cut ?? next);
  deleteBlock(db, set, block, DONE_AHEAD);
  return next;
}

const marked = (block: WorkBlock) => ({ todoId: block.todoId, blockId: block.id, now: Date.now() });

/** A person's mark that finishes the block closes the Todo where nothing of it is left (mark-close.ts). An agent's never does. */
function finishesByMark({ db, caller }: Write, before: WorkBlock, next: WorkBlock): boolean {
  const counted = next.doneMin - before.doneMin;
  // A write that also moves the block is saying where the work goes, which is not saying that it is over.
  const moved = next.start !== before.start || next.end !== before.end;
  return caller.kind === "person" && !moved && counted > 0 && next.doneMin >= minutesBetween(next.start, next.end) && finishesTodo(db, marked(before), counted);
}

/** What a patch's mark comes to: whether it finishes the Todo, and what the block then does with time it has left. */
function markOf(write: Write, block: WorkBlock, next: WorkBlock): { finishing: boolean; early: DoneEarly } {
  const finishing = finishesByMark(write, block, next);
  const early = doneEarly(block, next, Date.now());
  // Finishing its Todo, or done with it already, the block stays as the record of it, though the Todo may turn out not to close.
  const stays = finishing || getWorkItem(block.todoId)?.status === "done";
  return { finishing, early: early === "gone" && stays ? undefined : early };
}

const closeAfter = ({ r, db, caller }: Write, block: WorkBlock, changeId: string, finishing: boolean): Closed =>
  finishing ? closeForMark(db, r.deps.markClose ?? ownClose(caller.actor), { ...marked(block), changeId }) : {};

async function patchBlock(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r);
  const block = write && namedBlock(write);
  if (!write || !block) return;
  const next = patchedBlock(write, block);
  // Time done is the Todo's own field: it takes the role a scheduling change does.
  if (write.body.doneMin !== undefined) requireTodoWrite(r, { id: block.todoId }, "fields");
  const author = authorOf(write.caller, block.owner, readReason(write.body.reason));
  const delta = next.doneMin - block.doneMin;
  const { finishing, early } = markOf(write, block, next);
  const { stored, changeId } = commitChangeSet(write.db, block.owner, author, (set) => {
    const row = storePatched(write.db, set, block, next, early);
    addProgress(write.db, set, block.todoId, delta, write.caller.actor);
    return { stored: row, changeId: lastChangeOf(write.db, block.id) };
  });
  // Moved and not pinned: its new time was chosen, and the time it left is not for it to slide back into.
  if (stored.start !== block.start && !stored.pinned) r.deps.repair().settle(block.owner);
  const closed = closeAfter(write, block, changeId, finishing);
  const item = delta === 0 ? undefined : getWorkItem(block.todoId);
  if (item) r.deps.announce(item);
  json(r.res, { ...written(write, stored), changeId, ...(early === "gone" ? { removed: true } : {}), ...closed });
}

async function removeBlock(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  const block = write && namedBlock(write);
  if (!write || !block) return;
  refuseFixedRemoval(write.db, block);
  const reason = readReason(write.body.reason ?? r.route.url.searchParams.get("reason"));
  commitChangeSet(write.db, block.owner, authorOf(write.caller, block.owner, reason), (set) => deleteBlock(write.db, set, block));
  json(r.res, { deleted: true, version: block.version + 1 });
}

/** The owner has looked at what moved (FR-034). Only a person can say so: a session reading it has not shown them. */
async function markSeen(r: CalendarRequest): Promise<void> {
  const write = await writeOf(r, true);
  if (!write) return;
  if (write.caller.kind !== "person") {
    throw new CalendarError(403, "calendar_owner_forbidden", "Only the calendar's owner marks its changes as seen");
  }
  const owner = ownerFor(r, write.caller, write.body.owner);
  if (!owner) return;
  const seenAt = new Date().toISOString();
  write.db.prepare(
    `INSERT INTO calendar_owners (owner, enabled, changes_seen_at, created_at, updated_at) VALUES (?, 0, ?, ?, ?)
     ON CONFLICT(owner) DO UPDATE SET changes_seen_at = excluded.changes_seen_at`,
  ).run(owner, seenAt, seenAt, seenAt);
  json(r.res, { owner, seenAt });
}

export const BLOCK_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: "/api/calendar/blocks", run: createBlock },
  { method: "PATCH", pattern: "/api/calendar/blocks/:id", run: patchBlock },
  { method: "DELETE", pattern: "/api/calendar/blocks/:id", run: removeBlock },
  { method: "POST", pattern: "/api/calendar/changes/seen", run: markSeen },
];
