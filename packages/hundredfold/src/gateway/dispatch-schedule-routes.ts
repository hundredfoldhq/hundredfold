import { initDb } from "../shared/db.js";
import {
  armDispatchSchedule,
  disarmDispatchSchedule,
  notifyDispatchScheduleChanged,
  scheduledDispatchOf,
  type ScheduledDispatchView,
} from "../work-items/dispatch-schedule.js";
import { assertTodoDateOrder, startAtInstant, TodoDateOrderError, writeWorkItemStartAt } from "../work-items/start-date.js";
import { appendWorkItemEvent, type WorkItem } from "../work-items/store.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest } from "./route-helpers.js";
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

export type DispatchAtVerdict =
  | { kind: "now" }
  | { kind: "later"; at: string }
  | { kind: "refused"; status: 400 | 409; error: string };

function refused(status: 400 | 409, error: string): DispatchAtVerdict {
  return { kind: "refused", status, error };
}

/** What a request's `at` means for this Todo: start now, schedule for an instant, or refuse. */
export function judgeDispatchAt(item: WorkItem, at: string, now = Date.now()): DispatchAtVerdict {
  let instant: string;
  try {
    if (HAS_TIME_WITHOUT_OFFSET.test(at.trim())) throw new Error("no offset");
    instant = startAtInstant(at.trim());
  } catch {
    return refused(400, "at must be an ISO 8601 timestamp with a time zone offset, such as 2026-03-02T09:00:00Z or 2026-03-02T09:00:00+01:00");
  }
  const ahead = Date.parse(instant) - now;
  if (ahead <= DISPATCH_NOW_SLACK_MS) return { kind: "now" };
  if (ahead > DISPATCH_AT_MAX_DAYS * 86_400_000) return refused(400, `at is more than ${DISPATCH_AT_MAX_DAYS} days ahead; schedule a nearer time`);
  try {
    assertTodoDateOrder({ startAt: instant, dueAt: item.dueAt });
  } catch (error) {
    if (error instanceof TodoDateOrderError) return refused(400, error.message);
    throw error;
  }
  if (item.status !== "backlog") return refused(409, `Todo ${item.id} is ${item.status}, not backlog: only a backlog Todo can have its dispatch scheduled`);
  return { kind: "later", at: instant };
}

/** Arm the dispatch for `at`: the start date and the arm in one transaction, with the event. A repeat reschedules. */
export function scheduleDispatch(item: WorkItem, at: string, armedBy: string, userId: string | undefined): { scheduled: true; workItemId: string; at: string } {
  const db = initDb();
  db.transaction(() => {
    const previous = scheduledDispatchOf(db, item.id);
    writeWorkItemStartAt(db, item.id, at);
    armDispatchSchedule(db, item.id, armedBy, userId ?? null);
    appendWorkItemEvent({
      workItemId: item.id,
      kind: "dispatch_scheduled",
      actor: armedBy,
      detail: { at, by: armedBy, ...(previous ? { previousAt: previous.at } : {}) },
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
  const armed = scheduledDispatchOf(initDb(), item.id);
  const dateAhead = !!armed && Date.parse(armed.at) > now;
  return { item: dateAhead ? { ...item, startAt: null } : item, armed, dateAhead };
}

/** After a press started the Dispatcher on an armed Todo: take the arm, and the start date if it was still ahead. */
export function settleArmedPress(item: WorkItem, armed: ScheduledDispatchView, dateAhead: boolean, actor: string): void {
  const db = initDb();
  db.transaction(() => {
    if (!disarmDispatchSchedule(db, item.id)) return;
    if (dateAhead) writeWorkItemStartAt(db, item.id, null);
    appendWorkItemEvent({
      workItemId: item.id,
      kind: "dispatch_schedule_cancelled",
      actor,
      detail: { at: armed.at, by: armed.by, reason: "dispatched now" },
      versionEffect: "companion",
    });
  }).immediate();
}
