import { NOBODY, type Starter } from "../calendar/privacy/personal-employees.js";
import { startRefusal } from "./todo-dispatch.js";
import { recordedPerson, type RequestPerson } from "../calendar/privacy/request-person.js";
import { readDateOnly, writeDateOnly } from "../calendar/precision.js";
import { startName, wholeDayStart } from "../calendar/start-instant.js";
import { isDate } from "../calendar/time.js";
import { initDb } from "../shared/db.js";
import {
  armDispatchSchedule,
  recordArmMarks,
  armedDispatchOf,
  disarmDispatchSchedule,
  dispatchViewOf,
  notifyDispatchScheduleChanged,
  scheduledDispatchOf,
  type ScheduledDispatchView,
} from "../work-items/dispatch-schedule.js";
import { startAtInstant, startsAfterDue, TodoDateOrderError, writeWorkItemStartAt } from "../work-items/start-date.js";
import { appendWorkItemEvent, getWorkItem, type WorkItem } from "../work-items/store.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest } from "./route-helpers.js";
import type { Database as DatabaseType } from "better-sqlite3";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The route half of scheduled dispatch: reading `at` off `POST /api/work-items/:id/dispatch`, scheduling and cancelling,
 * and what pressing Dispatch does to an armed Todo. The time is the Todo's start date; see `work-items/dispatch-schedule.ts`.
 */

/** An `at` this close to now (or past) is a request to start now. */
export const DISPATCH_NOW_SLACK_MS = 5_000;
/** The furthest ahead a dispatch can be scheduled. */
export const DISPATCH_AT_MAX_DAYS = 366;

const DISPATCH_BODY_MAX_BYTES = 4096;

/** A day with no time; 30 February is one that no calendar has. */
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An ISO date-time names an instant only with an offset; without one it would be read in the gateway host's zone. */
const HAS_TIME_WITHOUT_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

/** The optional JSON body of a Dispatch request. An empty body is the plain press; anything else must be an object whose
 *  `at`, when present, is a string. Answers 400 and returns `{ ok: false }` otherwise. */
export async function readDispatchBody(req: IncomingMessage, res: ServerResponse): Promise<{ ok: true; at?: string } | { ok: false }> {
  const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: DISPATCH_BODY_MAX_BYTES });
  if (!parsed.ok) return { ok: false };
  if (parsed.body === null) return { ok: true };
  if (typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
    badRequest(res, "request body must be a JSON object");
    return { ok: false };
  }
  const { at } = parsed.body as { at?: unknown };
  if (at === undefined) return { ok: true };
  if (typeof at !== "string") {
    badRequest(res, "at must be an ISO 8601 timestamp");
    return { ok: false };
  }
  return { ok: true, at };
}

/** A start date for a dispatch to be armed on: what is stored, the instant it begins, and how readers are told it. */
export interface DispatchStart {
  startAt: string;
  dateOnly: boolean;
  at: string;
  named: string;
}

export type DispatchAtVerdict =
  | { kind: "now" }
  | ({ kind: "later" } & DispatchStart)
  | { kind: "refused"; status: 400 | 409; error: string; code?: string };

function refused(status: 400 | 409, error: string, code?: string): DispatchAtVerdict {
  return { kind: "refused", status, error, ...(code ? { code } : {}) };
}

/** `at` as the start date it would leave: a bare date is the whole day, which begins at its midnight on the Todo's calendar. */
function readDispatchStart(item: WorkItem, raw: string): DispatchStart | undefined {
  const at = raw.trim();
  if (HAS_TIME_WITHOUT_OFFSET.test(at) || (BARE_DATE.test(at) && !isDate(at))) return undefined;
  try {
    const startAt = startAtInstant(at);
    const dateOnly = isDate(at);
    return { startAt, dateOnly, at: dateOnly ? wholeDayStart(initDb(), item, startAt) : startAt, named: startName({ startAt, dateOnly }) };
  } catch {
    return undefined;
  }
}

/** What a request's `at` means for this Todo: start now, schedule for an instant, or refuse. `zone` is the writer's, which
 *  a time is read as a day in where the due date is a whole day. */
export function judgeDispatchAt(item: WorkItem, at: string, zone: () => string, by: Starter = NOBODY, now = Date.now()): DispatchAtVerdict {
  const start = readDispatchStart(item, at);
  if (!start) {
    return refused(400, "at must be an ISO 8601 timestamp with a time zone offset, such as 2026-03-02T09:00:00Z or 2026-03-02T09:00:00+01:00");
  }
  const ahead = Date.parse(start.at) - now;
  if (ahead <= DISPATCH_NOW_SLACK_MS) return { kind: "now" };
  if (ahead > DISPATCH_AT_MAX_DAYS * 86_400_000) return refused(400, `at is more than ${DISPATCH_AT_MAX_DAYS} days ahead; schedule a nearer time`);
  const { startAt, dateOnly: startDateOnly } = start;
  if (startsAfterDue({ startAt, startDateOnly, dueAt: item.dueAt, dueDateOnly: readDateOnly(initDb(), item.id).due }, zone())) {
    return refused(400, new TodoDateOrderError(startAt, item.dueAt!).message);
  }
  if (item.status !== "backlog") return refused(409, `Todo ${item.id} is ${item.status}, not backlog: only a backlog Todo can have its dispatch scheduled`);
  // Refused now as a press would be (FR-070). It is asked again when the time comes: the board may have changed by then.
  const barred = startRefusal(item, by);
  if (barred) return refused(409, barred.message, barred.code);
  return { kind: "later", ...start };
}

/** Write the start date, and whether it is a whole day. Returns whether either changed. */
function writeStart(db: DatabaseType, id: string, startAt: string | null, dateOnly = false): boolean {
  const moved = (getWorkItem(id)?.startAt ?? null) !== startAt || readDateOnly(db, id).start !== dateOnly;
  writeWorkItemStartAt(db, id, startAt);
  writeDateOnly(db, id, "start", dateOnly);
  return moved;
}

/** Who a dispatch is armed by and for which account. */
export interface Armer {
  by: string;
  userId?: string | undefined;
  person?: RequestPerson | undefined;
  /** The session the gateway's token came with: its private marks go with the start when it comes (FR-078). */
  marksOf?: string | undefined;
}

/** Arm the dispatch for a start date: the date and the arm in one transaction, with the event. A repeat reschedules. */
export function scheduleDispatch(item: WorkItem, start: DispatchStart, { by: armedBy, userId, person, marksOf }: Armer): { scheduled: true; workItemId: string; at: string } {
  const db = initDb();
  const { named: at } = start;
  db.transaction(() => {
    const previous = scheduledDispatchOf(db, item.id);
    const startMoved = writeStart(db, item.id, start.startAt, start.dateOnly);
    const armedAt = new Date();
    armDispatchSchedule(db, item.id, armedBy, (person ? recordedPerson(person) : userId) ?? null, armedAt);
    if (marksOf) recordArmMarks(db, { workItemId: item.id, armedAt: armedAt.toISOString() }, marksOf);
    appendWorkItemEvent({
      workItemId: item.id,
      kind: "dispatch_scheduled",
      actor: armedBy,
      detail: { at, by: armedBy, ...(previous ? { previousAt: previous.at } : {}) },
      startMoved,
      versionEffect: "state",
    });
  }).immediate();
  notifyDispatchScheduleChanged();
  return { scheduled: true, workItemId: item.id, at };
}

/** Disarm the dispatch and keep the start date. Idempotent: nothing armed is still a success. */
export function cancelScheduledDispatch(item: WorkItem, actor: string): { scheduled: false } {
  const db = initDb();
  db.transaction(() => {
    const armed = scheduledDispatchOf(db, item.id);
    if (!armed || !disarmDispatchSchedule(db, item.id)) return;
    appendWorkItemEvent({
      workItemId: item.id,
      kind: "dispatch_schedule_cancelled",
      actor,
      detail: { at: armed.at, by: armed.by, reason: "cancelled" },
      versionEffect: "state",
    });
  }).immediate();
  return { scheduled: false };
}

/** The Todo as pressing Dispatch should start it. An armed dispatch whose date is still ahead is the one case where the
 *  press overrides the start date (an un-armed future start date still holds the Todo); the date is cleared when the
 *  start succeeds, not before, so a refused press leaves the schedule as it was. */
export function itemForPress(item: WorkItem, now = Date.now()): { item: WorkItem; armed: ScheduledDispatchView | undefined; dateAhead: boolean } {
  const armed = armedDispatchOf(initDb(), item.id);
  const dateAhead = !!armed && Date.parse(armed.at) > now;
  return { item: dateAhead ? { ...item, startAt: null } : item, armed: armed && dispatchViewOf(armed), dateAhead };
}

/** After a press started the Dispatcher on an armed Todo: take the arm, and the start date if it was still ahead. */
export function settleArmedPress(item: WorkItem, armed: ScheduledDispatchView, dateAhead: boolean, actor: string): void {
  const db = initDb();
  db.transaction(() => {
    if (!disarmDispatchSchedule(db, item.id)) return;
    const startMoved = dateAhead && writeStart(db, item.id, null);
    appendWorkItemEvent({
      workItemId: item.id,
      kind: "dispatch_schedule_cancelled",
      actor,
      detail: { at: armed.at, by: armed.by, reason: "dispatched now" },
      startMoved,
      versionEffect: "companion",
    });
  }).immediate();
}
