import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../accounts/users.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { writeWorkItemStartAt, startsAfterDue } from "../work-items/start-date.js";
import { actorSession, onBehalfOf } from "../work-items/origin.js";
import { appendWorkItemEvent, getWorkItem, type WorkItem } from "../work-items/store.js";
import { dateOnlyChanges, readDateOnly, writeDateOnly, type DateField } from "./precision.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSource } from "./changes.js";
import { followsGoogle } from "./google/events-store.js";
import { parseOrderOps, type OrderOp } from "./orders/ops.js";
import { markHeard, ownerReadsEndOf, type ReadsEnd } from "./orders/readers.js";
import { announceOrderEnds, applyOrders, OrderRefusal, recordOrderChanges, type OrderChange } from "./orders/store.js";
import { sessionActor } from "./request.js";
import { deleteBlock, listBlocks, type WorkBlock } from "./placement-store.js";
import { ANY_TIME_CLOCK, ANY_TIME_FLEX, DEFAULT_FLEX_MIN, isFlexChoice, isPreferredClock } from "./preferred-time.js";
import { ownerSettings } from "./runs/config.js";
import { ownsSchedule } from "./store.js";
import { GRID_MIN, isOnGrid, localDate, readDateInput } from "./time.js";
import {
  readScheduleFields, SCHEDULE_COLUMNS, scheduleOwnerOf, writeScheduleFields, type ScheduleFields,
} from "./todo-schedule.js";

/** The write behind `PATCH /api/work-items/:id/schedule`: its body, its rules and its transaction. */

export interface Refusal { ok: false; status: 400 | 403 | 404 | 409; error: string; code: string; currentVersion?: number }

const invalid = (error: string): Refusal => ({ ok: false, status: 400, code: "todo_invalid_patch", error });
const forbidden = (error: string): Refusal => ({ ok: false, status: 403, code: "calendar_owner_forbidden", error });

export interface SchedulePatch extends Partial<Omit<ScheduleFields, "seriesId">> {
  dueDateOnly?: boolean;
  startDateOnly?: boolean;
  /** Take the Todo off the calendar: every block that has not started goes, pinned ones too, and Auto-schedule goes off (C63). */
  removeFromCalendar?: true;
  /** Changes to what the Todo comes after (orders/ops.ts). */
  orders?: OrderOp[];
  reason?: string;
}

/** More minutes than any Todo takes, and small enough to add up safely. */
const MAX_MINUTES = 1_000_000;

const minutes = (min: number) => (value: unknown): boolean =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= MAX_MINUTES;
const orNull = (ok: (value: unknown) => boolean) => (value: unknown): boolean => value === null || ok(value);
const oneOf = (...values: string[]) => (value: unknown): boolean => values.includes(value as string);
const isBoolean = (value: unknown): boolean => typeof value === "boolean";
const isText = (value: unknown): boolean => typeof value === "string" && value.trim() !== "" && value.length <= 500;

/** Each field a body may carry: what it accepts, and how to say so. */
const FIELDS: Readonly<Record<keyof SchedulePatch, readonly [(value: unknown) => boolean, string]>> = {
  owner: [orNull(isText), "@operator, user:<id> or null"],
  estimateMin: [orNull(minutes(1)), "a whole number of minutes of at least 1, or null"],
  estimateKind: [oneOf("confirmed", "suggested", "default"), "confirmed, suggested or default"],
  progressMin: [minutes(0), "a whole number of minutes of at least 0"],
  autoSchedule: [isBoolean, "a boolean"],
  minChunkMin: [orNull(minutes(5)), "a whole number of minutes of at least 5, or null"],
  noChunks: [isBoolean, "a boolean"],
  dailyCapMin: [orNull(minutes(1)), "a whole number of minutes of at least 1, or null"],
  scheduleId: [orNull(isText), "a schedule id or null"],
  deadlineKind: [oneOf("soft", "hard"), "soft or hard"],
  fixedStart: [orNull(isText), "an ISO 8601 date and time, or null"],
  fixedDurationMin: [orNull(minutes(5)), "a whole number of minutes of at least 5, or null"],
  preferredTime: [orNull(isPreferredClock), "a time of day as HH:MM on a 5-minute step, or null"],
  preferredFlexMin: [orNull(isFlexChoice), "30, 60, 120 or 1440 (any time that day), or null"],
  dueDateOnly: [isBoolean, "a boolean"],
  startDateOnly: [isBoolean, "a boolean"],
  removeFromCalendar: [(value) => value === true, "true"],
  // `parseSchedulePatch` says what is wrong with a list in words of its own.
  orders: [(value) => Array.isArray(parseOrderOps(value)), "a list of order operations"],
  reason: [isText, "a non-empty string of at most 500 characters"],
};

export const SCHEDULE_PATCH_FIELDS: ReadonlySet<string> = new Set(Object.keys(FIELDS));

/** Check a body's fields; `expectedVersion` is read by the route and skipped here. */
export function parseSchedulePatch(body: Record<string, unknown>): { ok: true; patch: SchedulePatch } | Refusal {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "expectedVersion") continue;
    if (!SCHEDULE_PATCH_FIELDS.has(key)) return invalid(`Unsupported field: ${key}`);
    const [accepts, wanted] = FIELDS[key as keyof SchedulePatch];
    if (!accepts(value)) return invalid(key === "orders" ? String(parseOrderOps(value)) : `${key} must be ${wanted}`);
    patch[key] = value;
  }
  if (Object.keys(patch).every((key) => key === "reason")) return invalid("The request must name at least one scheduling field.");
  if (patch.removeFromCalendar !== undefined && Object.keys(patch).some((key) => key !== "removeFromCalendar" && key !== "reason")) {
    return invalid("removeFromCalendar takes the Todo off the calendar and turns Auto-schedule off: send it with nothing else");
  }
  return { ok: true, patch: patch as SchedulePatch };
}

export interface ScheduleWriteContext {
  expectedVersion: number;
  actor: string;
  /** The session that made it, when one did. */
  sessionId?: string;
  /** The session marked with what a refusal names: that one, or the one the gateway's token came with. */
  hearer?: string;
  /** Whose Google account it came from, when it did. */
  onBehalfOf?: string;
  /** A person's estimate is confirmed by giving it; a tool call's is a suggestion unless it says otherwise. */
  person: boolean;
  /** The zone a `fixedStart` without an offset is read in, given the calendar the Todo is on. */
  zone(owner: string): string;
  /** Whether this caller may put the Todo on that calendar. */
  mayChooseOwner(owner: string): boolean;
  /** Which earlier ends of an order this caller reads. Required, as nothing else judges the other end of one. */
  readsEnd: ReadsEnd;
  /** The caller's own person slot; a session has none. */
  self: string | undefined;
  /** The moment "not started" is judged at; now when it is left out. */
  now?: number;
  /** The Todo was just made from an external event, and this is its time: recorded as it being made, not as an edit. */
  fromEvent?: boolean;
  /** `sync` when the write follows Google, which may move a time nobody here may (FR-064). */
  source?: ChangeSource;
  /** Read again inside the transaction, for a caller whose authority can be withdrawn. */
  refuse?(item: WorkItem): Refusal | undefined;
}

/** A step of the write: the fields as the body would leave them, or why it may not. */
interface Draft {
  db: DatabaseType;
  item: WorkItem;
  patch: SchedulePatch;
  current: ScheduleFields;
  next: ScheduleFields;
  /** Dates a date-only flag moves. */
  dates: { dueAt?: string; startAt?: string };
  ctx: ScheduleWriteContext;
}

type Rule = (draft: Draft) => Refusal | undefined;

function isAvailablePerson(db: DatabaseType, owner: string): boolean {
  if (owner === OPERATOR_ASSIGNEE) return true;
  const id = memberIdOf(owner);
  return id !== undefined && getUserById(db, id)?.status === "active";
}

/** The Todo's person bringing it back to their own calendar: by naming it, or by clearing the choice so it follows them. */
function takesBack(item: WorkItem, owner: string | null, self: string | undefined): boolean {
  return self !== undefined && self === item.humanAssignee && (owner === null || owner === self);
}

/**
 * Taking a Todo off the calendar is for someone who may use that calendar, as taking its pinned blocks away is, and not
 * for a Todo at a fixed time, which is where its time is changed (C63).
 */
const removeRule: Rule = ({ item, patch, current, next, ctx }) => {
  if (patch.removeFromCalendar === undefined) return undefined;
  if (next.fixedStart !== null) {
    return { ok: false, status: 409, code: "calendar_fixed_time", error: "That Todo is at a fixed time: change or clear the fixed time instead" };
  }
  if (!ctx.mayChooseOwner(scheduleOwnerOf(current, item))) return forbidden("You may not take blocks off that calendar");
  next.autoSchedule = false;
  return undefined;
};

/** A stored choice of calendar is changed only by someone who could have made it, or by the Todo's person taking it back. */
const ownerRule: Rule = ({ db, item, patch, current, ctx }) => {
  const owner = patch.owner;
  if (owner === undefined || owner === current.owner) return undefined;
  if (current.owner !== null && !takesBack(item, owner, ctx.self) && !ctx.mayChooseOwner(current.owner)) {
    return forbidden("You may not take a Todo off that calendar");
  }
  if (owner === null) return undefined;
  if (!isAvailablePerson(db, owner)) return invalid("owner is not an available person");
  return ctx.mayChooseOwner(owner) ? undefined : forbidden("You may not put a Todo on that calendar");
};

const estimateRule: Rule = ({ item, patch, current, next, ctx }) => {
  if (next.estimateMin === null) {
    if (patch.estimateKind) return invalid("estimateKind needs an estimateMin");
    // An auto-scheduled Todo is never left without a length: it falls back to its calendar's default (FR-013).
    next.estimateMin = next.autoSchedule ? ownerSettings(scheduleOwnerOf(next, item)).defaultEstimateMin : null;
    next.estimateKind = next.autoSchedule ? "default" : null;
    return undefined;
  }
  // A new estimate takes its mark from who gave it; repeating the stored one leaves the mark alone.
  if (patch.estimateKind === undefined && next.estimateMin !== current.estimateMin) {
    next.estimateKind = ctx.person ? "confirmed" : "suggested";
  }
  return undefined;
};

/** `fixedStart` as the store keeps it, or why it cannot be one. */
function readFixedStart(raw: string, zone: () => string): { ok: true; value: string } | Refusal {
  const read = readDateInput(raw.trim(), zone);
  if (!read || read.dateOnly) return invalid("fixedStart must be an ISO 8601 date and time");
  if (!isOnGrid(Date.parse(read.instant))) return invalid("fixedStart must be on a 5-minute step");
  return { ok: true, value: read.instant };
}

/** Put the body's `fixedStart` into the draft, read and checked. */
const fixedStartRule: Rule = ({ patch, next, item, ctx }) => {
  if (typeof patch.fixedStart !== "string") {
    // Clearing the time clears the duration with it, unless the body says otherwise.
    if (patch.fixedStart === null && patch.fixedDurationMin === undefined) next.fixedDurationMin = null;
    return undefined;
  }
  const read = readFixedStart(patch.fixedStart, () => ctx.zone(scheduleOwnerOf(next, item)));
  if (!read.ok) return read;
  next.fixedStart = read.value;
  return undefined;
};

/** A fixed time is a start and a duration together. */
const fixedPairRule: Rule = ({ next }) => {
  if (next.fixedStart !== null && next.fixedDurationMin === null) return invalid("fixedStart requires fixedDurationMin");
  if (next.fixedStart === null && next.fixedDurationMin !== null) return invalid("fixedDurationMin requires fixedStart");
  return (next.fixedDurationMin ?? 0) % GRID_MIN === 0 ? undefined : invalid(`fixedDurationMin must be a multiple of ${GRID_MIN}`);
};

/** A body that sets both a fixed time and a preferred time is refused: it is not clear which it means. */
const preferredBothRule: Rule = ({ patch }) =>
  typeof patch.preferredTime === "string" && typeof patch.fixedStart === "string"
    ? invalid("A Todo has a fixed time or a preferred time, not both: send one of them")
    : undefined;

/**
 * A Todo has a fixed time or a preferred time, never both: the one a body sets clears the other. A preferred time carries how far
 * it may move, which is an hour unless said, and goes with it when it is cleared.
 */
const preferredRule: Rule = ({ patch, current, next }) => {
  if (typeof patch.preferredTime === "string") {
    next.fixedStart = null;
    next.fixedDurationMin = null;
    next.preferredFlexMin = patch.preferredFlexMin ?? current.preferredFlexMin ?? DEFAULT_FLEX_MIN;
  } else if (patch.preferredFlexMin === ANY_TIME_FLEX && patch.preferredTime === undefined && next.preferredTime === null && typeof patch.fixedStart !== "string") {
    // Any time that day needs no time of day: a Todo with none is given the neutral clock, and a fixed time is let go as for any preferred time.
    next.fixedStart = null;
    next.fixedDurationMin = null;
    next.preferredTime = ANY_TIME_CLOCK;
  } else if (patch.preferredTime === null || typeof patch.fixedStart === "string") {
    next.preferredTime = null;
    next.preferredFlexMin = null;
  }
  return undefined;
};

/** How far a preferred time may move is said of a Todo that has one, and is not cleared alone. */
const preferredFlexRule: Rule = ({ patch, current, next }) => {
  // Any time that day holds a clock that is not a time of day: narrowing it alone would make it one.
  if (typeof patch.preferredFlexMin === "number" && patch.preferredFlexMin !== ANY_TIME_FLEX && patch.preferredTime === undefined
    && current.preferredTime === ANY_TIME_CLOCK && current.preferredFlexMin === ANY_TIME_FLEX) return invalid("preferredFlexMin needs a preferredTime: any time that day has none");
  if (typeof patch.preferredFlexMin === "number" && next.preferredTime === null) return invalid("preferredFlexMin needs a preferredTime");
  return patch.preferredFlexMin === null && patch.preferredTime === undefined ? invalid("preferredFlexMin is cleared with preferredTime") : undefined;
};

const scheduleRule: Rule = ({ db, patch, next, item }) => {
  if (next.scheduleId === null || ownsSchedule(db, scheduleOwnerOf(next, item), next.scheduleId)) return undefined;
  if (patch.scheduleId !== undefined) return invalid("scheduleId is not one of that calendar's schedules");
  // The Todo moved calendar, leaving its old calendar's schedule behind.
  next.scheduleId = null;
  return undefined;
};

/** The instant a date keeps as a whole day: the day `zone` reads it as, which is the UTC date a date-only value is read by. */
export function wholeDayInstant(instant: string, zone: string): string {
  const day = localDate(Date.parse(instant), zone);
  return instant.startsWith(day) ? instant : `${day}T00:00:00.000Z`;
}

/** Whether the dates, once moved or read by their new flags, would have the start after the due date. */
function movedOutOfOrder({ db, item, patch, next, dates, ctx }: Draft): boolean {
  if (patch.dueDateOnly === undefined && patch.startDateOnly === undefined) return false;
  const stored = readDateOnly(db, item.id);
  return startsAfterDue({
    startAt: dates.startAt ?? item.startAt,
    startDateOnly: patch.startDateOnly ?? stored.start,
    dueAt: dates.dueAt ?? item.dueAt,
    dueDateOnly: patch.dueDateOnly ?? stored.due,
  }, ctx.zone(scheduleOwnerOf(next, item)));
}

/** Turning a flag on keeps the day the caller saw, moving the instant if it must. */
function keepDays({ db, patch, item, next, dates, ctx }: Draft): void {
  const flagged = readDateOnly(db, item.id);
  const zone = () => ctx.zone(scheduleOwnerOf(next, item));
  if (patch.dueDateOnly && !flagged.due) dates.dueAt = wholeDayInstant(item.dueAt!, zone());
  if (patch.startDateOnly && !flagged.start) dates.startAt = wholeDayInstant(item.startAt!, zone());
}

const dateRule: Rule = (draft) => {
  const { patch, item } = draft;
  if (patch.dueDateOnly !== undefined && item.dueAt === null) return invalid("dueDateOnly needs a due date");
  if (patch.startDateOnly !== undefined && item.startAt === null) return invalid("startDateOnly needs a start date");
  keepDays(draft);
  return movedOutOfOrder(draft) ? invalid("The start date would fall after the due date") : undefined;
};

/** The time of a meeting the owner may not change is Google's: it is followed, never set here (FR-064). */
const linkedRule: Rule = ({ db, item, current, next, ctx }) => {
  const moved = next.fixedStart !== current.fixedStart || next.fixedDurationMin !== current.fixedDurationMin;
  if (!moved || ctx.source === "sync" || !followsGoogle(db, item.id)) return undefined;
  return { ok: false, status: 409, code: "calendar_linked_event", error: "This time follows its event in Google Calendar" };
};

/** In order: the calendar is settled first, because the zone and the schedules are that calendar's. */
const RULES: readonly Rule[] = [ownerRule, removeRule, estimateRule, preferredBothRule, preferredRule, preferredFlexRule, fixedStartRule, fixedPairRule, linkedRule, scheduleRule, dateRule];

/** The date flags the body changes, as `[field, value]`. */
function precisionChanges({ db, item, patch }: Draft): Array<[DateField, boolean, string]> {
  const stored: Array<[DateField, boolean | undefined, string]> = [
    ["due", patch.dueDateOnly, "dueDateOnly"], ["start", patch.startDateOnly, "startDateOnly"],
  ];
  return stored.flatMap(([field, value, name]) => {
    if (value === undefined) return [];
    const write = field === "due" ? { dueAt: item.dueAt, dueDateOnly: value } : { startAt: item.startAt, startDateOnly: value };
    return dateOnlyChanges(db, item.id, write) ? [[field, value, name] as [DateField, boolean, string]] : [];
  });
}

function writeMovedDates({ db, item, dates }: Draft): void {
  if (dates.startAt !== undefined) writeWorkItemStartAt(db, item.id, dates.startAt);
  if (dates.dueAt !== undefined) db.prepare("UPDATE work_items SET due_at = ? WHERE id = ?").run(dates.dueAt, item.id);
}

/**
 * The blocks that go with a Todo being taken off the calendar (C63): Auto-schedule turned off takes the unpinned ones that
 * have not started, and Remove from calendar every one that has not started, pinned or not. A block under way or over is
 * a record and stays, as does a fixed time's block and a block that follows an event in Google.
 */
function blocksTaken({ db, item, patch, current, next, ctx }: Draft): WorkBlock[] {
  const off = current.autoSchedule && !next.autoSchedule;
  if (!off && patch.removeFromCalendar === undefined) return [];
  const now = ctx.now ?? Date.now();
  // A Todo that moves to another calendar in the same write is let go of there by the calendar itself.
  if (scheduleOwnerOf(current, item) !== scheduleOwnerOf(next, item)) return [];
  // Blocks are on a calendar, and a caller takes them off one only as Remove from calendar lets them (removeRule).
  if (!ctx.mayChooseOwner(scheduleOwnerOf(current, item))) return [];
  return listBlocks(db, scheduleOwnerOf(current, item)).filter((block) =>
    block.todoId === item.id && Date.parse(block.start) > now && block.source !== "fixed" && block.source !== "google"
    && (patch.removeFromCalendar !== undefined || !block.pinned));
}

/** Who the calendar records a write as. */
function authorOfWrite(ctx: ScheduleWriteContext, reason: string | undefined): ChangeAuthor {
  const actor = ctx.actor === "operator" ? "@operator" : ctx.person ? ctx.actor : sessionActor(ctx.actor);
  return { actor, source: ctx.source ?? (ctx.person ? "web" : "tool"), reason, sessionId: ctx.sessionId };
}

/** Do the body's order operations; a refusal is thrown, and takes the whole write with it. */
function orderTodo({ db, item, patch, next, ctx }: Draft): OrderChange[] {
  if (!patch.orders) return [];
  return applyOrders(db, {
    actor: authorOfWrite(ctx, patch.reason).actor,
    reads: ctx.readsEnd,
    ownerReads: ownerReadsEndOf(db, scheduleOwnerOf(next, item)),
    invalidCode: "todo_invalid_patch",
  }, item.id, patch.orders);
}

/** The scheduling fields are on the calendar's record too (FR-072), so the owner sees who changed them. */
function recordScheduleChange(
  { db, item, patch, current, next, ctx }: Draft, fields: ReadonlyArray<keyof ScheduleFields>, taken: readonly WorkBlock[],
): void {
  const owner = scheduleOwnerOf(next, item);
  const author = authorOfWrite(ctx, patch.reason);
  // Blocks taken off a Todo that was not auto-scheduled change no field: the change that says so names Auto-schedule, which
  // is the one Undo puts back with them.
  const named = fields.length > 0 ? fields : (["autoSchedule"] as const);
  const pick = (values: ScheduleFields) => Object.fromEntries(named.map((key) => [key, values[key]]));
  const [before, after] = ctx.fromEvent ? [null, { ...pick(next), fromEvent: true }] : [pick(current), pick(next)];
  // One change set: one Undo puts back the fields and the blocks that went with them (undo-change.ts).
  const why = patch.removeFromCalendar === undefined ? "Auto-schedule turned off" : "Taken off the calendar";
  commitChangeSet(db, owner, author, (set) => {
    set.record("todo_schedule", item.id, before, after);
    for (const block of taken) deleteBlock(db, set, block, why);
  });
}

/** After the fields' own set, so that an order's rows fall outside what one Undo of the fields takes back. */
function recordOrders({ db, item, patch, next, ctx }: Draft, ordered: readonly OrderChange[]): void {
  if (ordered.length === 0) return;
  commitChangeSet(db, scheduleOwnerOf(next, item), authorOfWrite(ctx, patch.reason), (set) =>
    recordOrderChanges(set, { entity: "todo_schedule", id: item.id }, ordered));
}

/** `name`, where a write has something of its kind to say it changed. */
const named = (name: string, changes: readonly unknown[]): string[] => (changes.length > 0 ? [name] : []);

/** Store what differs, and record it on the Todo, which advances its version. */
function commit(draft: Draft, ordered: readonly OrderChange[]): { item: WorkItem; updatedFields: string[] } {
  const { db, item, patch, current, next, ctx } = draft;
  const taken = blocksTaken(draft);
  const fields = SCHEDULE_COLUMNS.filter((key) => next[key] !== current[key]);
  const flags = precisionChanges(draft);
  const moved = (["dueAt", "startAt"] as const).filter((key) => draft.dates[key] !== undefined && draft.dates[key] !== item[key]);
  const updatedFields: string[] = [...fields, ...flags.map(([, , name]) => name), ...moved, ...named("blocks", taken), ...named("orders", ordered)];
  if (updatedFields.length === 0) return { item, updatedFields };
  if (fields.length > 0) writeScheduleFields(db, item.id, next, new Date().toISOString());
  for (const [field, value] of flags) writeDateOnly(db, item.id, field, value);
  writeMovedDates(draft);
  if (fields.length > 0 || taken.length > 0) recordScheduleChange(draft, fields, taken);
  recordOrders(draft, ordered);
  // The Todo's history says where its time came from; the calendar's record gives only a reason somebody gave.
  const reason = patch.reason ?? (ctx.fromEvent ? "Turned into a Todo from Google Calendar" : undefined);
  appendWorkItemEvent({
    workItemId: item.id,
    kind: "metadata_edited",
    actor: ctx.actor,
    detail: { updatedFields, ...actorSession(ctx.sessionId), ...onBehalfOf(ctx.onBehalfOf), ...(reason ? { reason } : {}) },
    versionEffect: "state",
  });
  return { item: getWorkItem(item.id)!, updatedFields };
}

export type ScheduleWrite = { ok: true; item: WorkItem; updatedFields: string[]; ordered: readonly OrderChange[] } | Refusal;

function draftFor(db: DatabaseType, item: WorkItem, patch: SchedulePatch, ctx: ScheduleWriteContext): Draft {
  const current = readScheduleFields(db, item.id);
  const { dueDateOnly: _due, startDateOnly: _start, reason: _reason, fixedStart: _fixed, removeFromCalendar: _remove, orders: _orders, ...fields } = patch;
  const next: ScheduleFields = { ...current, ...fields, ...(patch.fixedStart === null ? { fixedStart: null } : {}) };
  return { db, item, patch, current, next, dates: {}, ctx };
}

function writeInTransaction(db: DatabaseType, todoId: string, patch: SchedulePatch, ctx: ScheduleWriteContext): ScheduleWrite {
  const item = getWorkItem(todoId);
  if (!item) return { ok: false, status: 404, code: "todo_not_found", error: "Not found" };
  const refused = ctx.refuse?.(item);
  if (refused) return refused;
  if (item.version !== ctx.expectedVersion) {
    return { ok: false, status: 409, code: "todo_version_conflict", error: "Todo changed since it was loaded.", currentVersion: item.version };
  }
  const draft = draftFor(db, item, patch, ctx);
  for (const rule of RULES) {
    const problem = rule(draft);
    if (problem) return problem;
  }
  // Before anything else is written or announced, as a refused order leaves the whole body undone.
  const ordered = orderTodo(draft);
  return { ok: true, ...commit(draft, ordered), ordered };
}

export function writeSchedule(db: DatabaseType, todoId: string, patch: SchedulePatch, ctx: ScheduleWriteContext): ScheduleWrite {
  try {
    const written = db.transaction(() => writeInTransaction(db, todoId, patch, ctx)).immediate();
    if (written.ok) announceOrderEnds(written.ordered);
    return written;
  } catch (error) {
    if (!(error instanceof OrderRefusal)) throw error;
    // Marked once the write is rolled back, or the mark would go with it.
    markHeard(db, ctx.hearer, error.boards);
    return { ok: false, status: error.status as Refusal["status"], code: error.code, error: error.message };
  }
}
