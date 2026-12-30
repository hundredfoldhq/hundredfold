import type { Database as DatabaseType } from "better-sqlite3";
import { json, notFound } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { startsAfterDue } from "../work-items/start-date.js";
import { getWorkItem, updateWorkItemConditional, WorkItemVersionConflictError, type UpdateWorkItemInput, type WorkItem } from "../work-items/store.js";
import { deferDay, releaseUnfinished } from "./actions.js";
import { isPlaced } from "./apply.js";
import type { CalendarCaller } from "./caller.js";
import { commitChangeSet } from "./changes.js";
import { keptBusy, quickFixes, type FixKind } from "./fixes.js";
import { onlyFields, readDay, readInteger, readReason, readText, type Body } from "./input.js";
import { deleteBusy, listBusy, readBlock, readBusy, updateBlock } from "./placement-store.js";
import { readDateOnly } from "./precision.js";
import { deferReply } from "./privacy/calendar-replies.js";
import {
  authorOf, CalendarError, causeOf, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "./request.js";
import { holdingBack } from "./orders/between.js";
import { setAsideOrders } from "./orders/fix.js";
import { ownerReadsEndOf, readsEndOf } from "./orders/readers.js";
import { parseSchedulePatch, wholeDayInstant, writeSchedule } from "./schedule-patch.js";
import { occurrenceOfTodo, settleAfterChange } from "./series.js";
import { buildSnapshot } from "./snapshot.js";
import { ownerTimeZone } from "./store.js";
import { readDateInput } from "./time.js";
import { readScheduleFields, scheduleOwnerOf, scheduleView } from "./todo-schedule.js";

/** Re-plan from now, lighten a day, and the quick fixes of a deadline at risk (FR-033, FR-035, FR-036). */

interface Write {
  r: CalendarRequest;
  db: DatabaseType;
  caller: CalendarCaller;
  body: Body;
  owner: string;
}

/** A write on a calendar the placer keeps: nothing is let go of on one it would not place again. */
async function placedWrite(r: CalendarRequest): Promise<Write | undefined> {
  const caller = r.deps.caller();
  const body = caller && await readOptionalBody(r.req, r.res);
  const owner = body && caller && ownerFor(r, caller, body.owner);
  if (!caller || !body || !owner) return undefined;
  const db = initDb();
  if (!isPlaced(db, owner, r.deps.getConfig())) {
    throw new CalendarError(409, "calendar_not_enabled", "That calendar is not turned on");
  }
  return { r, db, caller, body, owner };
}

async function replanFromNow(r: CalendarRequest): Promise<void> {
  const write = await placedWrite(r);
  if (!write) return;
  const { db, owner, body } = write;
  onlyFields(body, ["owner", "reason"]);
  const author = authorOf(write.caller, owner, readReason(body.reason));
  const released = commitChangeSet(db, owner, author, (set) => releaseUnfinished(db, set, Date.now()));
  const applied = r.deps.repair().run(owner);
  r.deps.runs().request(owner, "manual", causeOf(write.caller, owner));
  json(r.res, { owner, released, added: applied?.added ?? 0, moved: applied?.moved ?? 0, removed: applied?.removed ?? 0 });
}

async function deferLoad(r: CalendarRequest): Promise<void> {
  const write = await placedWrite(r);
  if (!write) return;
  const { db, owner, body } = write;
  onlyFields(body, ["owner", "reason"]);
  const date = readDay(r.params.date, "date");
  r.deps.repair().flush(owner);
  const author = authorOf(write.caller, owner, readReason(body.reason));
  const done = commitChangeSet(db, owner, author, (set) => deferDay(db, set, { date, config: r.deps.getConfig(), now: Date.now() }));
  // The time it left on the day is what was asked for: no other work slides into it.
  r.deps.repair().settle(owner);
  json(r.res, deferReply(r.deps.visibility(), done));
}

/* ── Quick fixes ────────────────────────────────────────────────────────────── */

interface NamedTodo { item: WorkItem; owner: string }

/** The Todo a fix route names, if this caller may use the calendar it is on. */
function namedTodo(r: CalendarRequest, caller: CalendarCaller, db: DatabaseType): NamedTodo | undefined {
  const id = r.params.id!;
  const item = isTodoId(id) ? getWorkItem(id) : undefined;
  if (!item) return void notFound(r.res);
  const owner = scheduleOwnerOf(readScheduleFields(db, item.id), item);
  return ownerFor(r, caller, owner) ? { item, owner } : undefined;
}

function fixesBody(r: CalendarRequest, db: DatabaseType, { item, owner }: NamedTodo) {
  const config = r.deps.getConfig();
  const view = scheduleView(db, getWorkItem(item.id)!);
  const { snapshot } = buildSnapshot(db, owner, config);
  const placed = isPlaced(db, owner, config);
  const visibility = r.deps.visibility();
  const holding = holdingBack(db, snapshot, item.id, readsEndOf(db, r.deps.caller()!, visibility));
  const input = { snapshot, now: new Date().toISOString(), todoId: item.id, busyTitles: listBusy(db, owner), holding };
  const fixes = placed ? quickFixes({ ...input, mayUnpin: (todoId) => visibility.canReadTodo(todoId) }) : [];
  const shortfallMin = db.prepare("SELECT shortfall_min FROM calendar_deadline_states WHERE todo_id = ?").pluck().get(item.id) as number | undefined;
  return { todoId: item.id, owner, deadlineState: view.deadlineState, riskReason: view.riskReason, shortfallMin: shortfallMin ?? 0, fixes, version: view.version };
}

function listFixes(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const db = initDb();
  const todo = namedTodo(r, caller, db);
  if (!todo) return;
  r.deps.repair().flush(todo.owner);
  json(r.res, fixesBody(r, db, todo));
}

interface FixWrite extends Write { item: WorkItem }

/** Change the Todo's own fields, as the same change through the Todo routes would. */
function editTodo({ item, r, caller }: FixWrite, input: UpdateWorkItemInput, dateZone?: () => string): void {
  let updated: WorkItem | undefined;
  try {
    updated = updateWorkItemConditional(item.id, input, { expectedVersion: item.version, actor: caller.actor, dateZone })?.item;
  } catch (error) {
    if (error instanceof WorkItemVersionConflictError) throw new CalendarError(409, "todo_version_conflict", error.message);
    throw error;
  }
  if (updated) r.deps.announce(updated);
}

function editSchedule({ db, item, r, caller, owner }: FixWrite, fields: Body): void {
  const parsed = parseSchedulePatch(fields);
  if (!parsed.ok) throw new CalendarError(parsed.status, parsed.code, parsed.error);
  const written = writeSchedule(db, item.id, parsed.patch, {
    expectedVersion: item.version, actor: caller.actor, person: true,
    zone: () => ownerTimeZone(db, owner, r.deps.getConfig()), mayChooseOwner: () => false, self: caller.kind === "person" ? caller.slot : undefined,
    readsEnd: readsEndOf(db, caller, r.deps.visibility()),
  });
  if (!written.ok) throw new CalendarError(written.status, written.code, written.error);
  if (written.updatedFields.length > 0) r.deps.announce(written.item);
}

function moveDeadline(write: FixWrite): void {
  const { db, body, item, owner, r } = write;
  const zone = () => ownerTimeZone(db, owner, r.deps.getConfig());
  const read = readDateInput(readText(body.dueAt, "dueAt", 40), zone);
  if (!read) throw invalid("dueAt must be an ISO 8601 date or date and time");
  const dueDateOnly = read.dateOnly || body.dateOnly === true;
  // A time made a whole day keeps the owner's day of it; a bare date is that day already.
  const dueAt = dueDateOnly && !read.dateOnly ? wholeDayInstant(read.instant, zone()) : read.instant;
  const dates = { startAt: item.startAt, startDateOnly: readDateOnly(db, item.id).start, dueAt, dueDateOnly };
  if (startsAfterDue(dates, zone())) throw invalid("dueAt must not be before the start date");
  editTodo(write, { dueAt, dueDateOnly }, zone);
}

function unpinBlock({ db, body, owner, caller, r }: FixWrite): void {
  const block = readBlock(db, readText(body.blockId, "blockId", 64));
  const usable = block && block.owner === owner && block.source !== "fixed" && r.deps.visibility().canReadTodo(block.todoId);
  if (!usable) throw missing("pinned work block on this calendar");
  commitChangeSet(db, owner, authorOf(caller, owner, "Quick fix"), (set) => updateBlock(db, set, block, { ...block, pinned: false }));
}

function removeBusyTime({ db, body, owner, caller }: FixWrite): void {
  const busy = readBusy(db, readText(body.busyId, "busyId", 64));
  if (!busy || busy.owner !== owner) throw missing("busy block on this calendar");
  // What is never offered is refused: the block may also have changed since the fix was read.
  const kept = keptBusy(busy, busy.kind);
  if (kept) throw new CalendarError(409, "calendar_fix_not_offered", kept);
  commitChangeSet(db, owner, authorOf(caller, owner, "Quick fix"), (set) => deleteBusy(db, set, busy));
}

const FIXES: Record<FixKind, (write: FixWrite) => void> = {
  move_deadline: moveDeadline,
  make_hard: (write) => editSchedule(write, { deadlineKind: "hard" }),
  shorten_estimate: (write) => editSchedule(write, { estimateMin: readInteger(write.body.estimateMin, "estimateMin", 1, 1_000_000) }),
  raise_priority: (write) => editTodo(write, { priority: readInteger(write.body.priority, "priority", 0, 3) }),
  free_block: (write) => (write.body.busyId === undefined ? unpinBlock(write) : removeBusyTime(write)),
  set_aside_order: setAsideOrder,
};

/** "Set the order aside": every order between the two, as the fix offered them. */
function setAsideOrder({ db, body, item, owner, caller, r }: FixWrite): void {
  const reads = readsEndOf(db, caller, r.deps.visibility());
  const { snapshot } = buildSnapshot(db, owner, r.deps.getConfig());
  const author = authorOf(caller, owner, "Quick fix");
  setAsideOrders({
    db, owner, author, reads, ownerReads: ownerReadsEndOf(db, owner),
    offered: holdingBack(db, snapshot, item.id, reads),
  }, body.orderIds);
  // An order set aside for the whole repeat may be what still held an earlier day of it.
  const repeat = occurrenceOfTodo(db, item.id)?.seriesId;
  if (repeat) settleAfterChange({ db, config: r.deps.getConfig(), now: Date.now() }, repeat, author);
}

/** A fix is its person's choice: it changes what they set, so a session does not make it. */
async function applyFix(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  if (!caller) return;
  if (caller.kind !== "person") throw new CalendarError(403, "calendar_fix_forbidden", "A quick fix is the calendar owner's to choose");
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const db = initDb();
  const todo = namedTodo(r, caller, db);
  if (!todo) return;
  onlyFields(body, ["kind", "dueAt", "dateOnly", "estimateMin", "priority", "blockId", "busyId", "orderIds"]);
  const kind = body.kind as FixKind;
  if (!Object.hasOwn(FIXES, kind as string)) throw invalid(`kind must be one of ${Object.keys(FIXES).join(", ")}`);
  FIXES[kind]({ r, db, caller, body, ...todo });
  // "Choosing a fix applies it and plans again": the states above were read from a re-plan, so that is what is applied.
  r.deps.repair().run(todo.owner, "replan");
  json(r.res, fixesBody(r, db, todo));
}

export const PLAN_ROUTES: readonly CalendarRoute[] = [
  { method: "POST", pattern: "/api/calendar/replan-from-now", run: replanFromNow },
  { method: "POST", pattern: "/api/calendar/day-load/:date/defer", run: deferLoad },
  { method: "GET", pattern: "/api/work-items/:id/deadline-fixes", run: listFixes },
  { method: "POST", pattern: "/api/work-items/:id/deadline-fixes", run: applyFix },
];
