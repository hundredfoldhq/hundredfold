import { asNoteBehind, behindRequest, behindSession, NOTE_UNRECORDED } from "../calendar/privacy/session-people.js";
import { peopleBehindChat } from "../notes/human/chat-people.js";
import { MarkedSession } from "../calendar/privacy/mark-readers.js";
import { boardsHeldBack } from "../calendar/privacy/marks.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { Visibility } from "../calendar/privacy/readable.js";
import { NO_ACCOUNT_MARK, personRecorded, slotsOfPerson } from "../calendar/privacy/request-person.js";
import { initDb } from "../shared/db.js";
import type { Session } from "../shared/types.js";
import { boardOfTodo } from "../work-items/board-of.js";
import { hundredfoldAttachVerdictPending } from "../mcp/attachment.js";
import { logger } from "../shared/logger.js";
import { getSession } from "../sessions/registry.js";
import {
  claimDispatchSchedule,
  dropOrphanDispatchSchedules,
  listDueDispatchSchedules,
  type DueDispatchSchedule,
  armMarksSession,
} from "../work-items/dispatch-schedule.js";
import { seriesOfArm } from "../calendar/series-start.js";
import { orgRegistry } from "./org-registry.js";
import { readSeries } from "../calendar/series.js";
import { seriesStartOptions, seriesStartRefusal } from "./series-start.js";
import { starterOfSession } from "./starter.js";
import { openTodoDetachmentByAncestor } from "../work-items/todo-detachments.js";
import type { WorkItemEventKind } from "../work-items/event-log.js";
import { appendWorkItemEvent, getWorkItem, type WorkItem } from "../work-items/store.js";
import type { ApiContext } from "./api.js";
import { authorizeDispatch } from "./dispatch-standing.js";
import { startTodoDispatcher, type StartTodoDispatcherResult } from "./todo-dispatch.js";
import { DISPATCH_PRESSED_BY_META_KEY } from "./work-item-authority.js";
import type { WorkItemCaller } from "./work-item-arming.js";

/**
 * Firing a scheduled dispatch: starting the Todo Dispatcher on a Todo whose armed start date has arrived.
 *
 * Every dispatch is claimed by deleting its arm row (`claimDispatchSchedule`), so it fires at most once however many
 * passes race for it, and a failure is recorded rather than retried: a retry loop on a Todo that cannot start is how a
 * scheduled start becomes a flood. The one refusal that is not lasting is the company toolset's own check still running (a
 * config reload re-runs it, and until it answers no session may start): that is waited out before anything is claimed, so
 * the dispatch stays armed and fires once the check has answered. A check that then fails refuses the start for a lasting
 * reason, which is recorded like any other. What is checked is checked now, not when the dispatch was armed: the Todo must still
 * be in `backlog`, and a session that armed it must still exist, still be attached, and still have standing over the Todo.
 * A gateway that was down at the time fires on its first pass after boot, however late; the event says how late.
 */

/** The actor the clock's own events carry. */
export const DISPATCH_SCHEDULE_ACTOR = "dispatch-schedule";

/** `deferred`: due, but left armed because the company toolset's check has not answered yet. */
export type DispatchScheduleOutcome = "fired" | "skipped" | "failed" | "lost" | "deferred";

type Start = (item: WorkItem, context: ApiContext, opts: Parameters<typeof startTodoDispatcher>[2]) => StartTodoDispatcherResult;

export interface FireOptions {
  now?: Date;
  /** The start recipe; the route's own by default. A test swaps it to count starts. */
  start?: Start;
  /** Change signal for the Todo's projections. */
  emitProjectionEvent?: (workItemId: string, action: string) => void;
}

/** How late a time was started. Never said of a whole day: less that, the event's own time is when the day began, which tells what
 *  time zone its calendar keeps (call C43). */
const lateness = (row: DueDispatchSchedule, now: Date): { lateMs?: number } =>
  row.named === row.at ? { lateMs: Math.max(0, now.getTime() - Date.parse(row.at)) } : {};

function record(item: WorkItem, kind: WorkItemEventKind, row: DueDispatchSchedule, extra: Record<string, unknown>, now: Date): void {
  appendWorkItemEvent({
    workItemId: item.id,
    kind,
    actor: DISPATCH_SCHEDULE_ACTOR,
    detail: { at: row.named, by: row.armedBy, ...lateness(row, now), ...extra },
    versionEffect: "state",
  });
}

type ArmingCaller = { ok: true; caller: WorkItemCaller } | { ok: false; reason: string };

/** The operator, while they may still read the Todo: it may have moved to a private board they are not on (FR-073). */
function armingOperator(row: DueDispatchSchedule, item: WorkItem): ArmingCaller {
  const db = initDb();
  // No record is the gateway's own token, which stands for the operator as it does when they press Dispatch. One set from a
  // browser with no account, or by an account since deleted, stands for the operator only until theirs is confirmed.
  const seen = new Visibility(db, { kind: "person", slots: slotsOfPerson(db, personRecorded(db, row.userId)), owner: true });
  return seen.canReadTodo(item.id) ? { ok: true, caller: { kind: "operator" } } : { ok: false, reason: OFF_BOARD };
}

const OFF_BOARD = "whoever armed it is not on the private board the Todo is now on";

/** Why private boards would refuse this session's press now, or undefined. It is recorded on a Todo others may read, so it names no board. */
function privacyRefusal(session: Session, item: WorkItem, employees: () => Iterable<string>): string | undefined {
  const db = initDb();
  const reader = { kind: "session" as const, sessionId: session.id, employee: session.employee ?? null };
  if (!new Visibility(db, reader).canReadTodo(item.id)) return OFF_BOARD;
  // Only a held session (a scheduler run, a member's chat) is held to what it carries; an ordinary session that has read something
  // private writes as it could before, so its press is judged by who it is and what it may read, not by what it has read.
  const marks = isHeldSession(session.id) ? boardsHeldBack(db, session.id) : [];
  if (marks.length === 0 || new MarkedSession(db, session.id, marks, employees).mayWrite(boardOfTodo(item))) return undefined;
  return `the session that armed it (${session.id}) may no longer write to this Todo's board`;
}

/** The caller a dispatch stands for now, or why it stands for nobody. */
function armingCaller(row: DueDispatchSchedule, item: WorkItem, employees: () => Iterable<string>): ArmingCaller {
  if (row.armedBy === "operator") return armingOperator(row, item);
  const sessionId = /^session:(.+)$/.exec(row.armedBy)?.[1];
  if (!sessionId) return { ok: false, reason: `the dispatch was armed by "${row.armedBy}", which is not an identity that can start a Todo` };
  const session = getSession(sessionId);
  if (!session) return { ok: false, reason: `the session that armed it (${sessionId}) no longer exists` };
  if (openTodoDetachmentByAncestor(sessionId, item.id)) return { ok: false, reason: `the session that armed it (${sessionId}) has since been detached from the Todo` };
  const caller: WorkItemCaller = { kind: "session", session, callerId: sessionId };
  const standing = authorizeDispatch(caller, item);
  if (!standing.ok) return { ok: false, reason: `the session that armed it (${sessionId}) no longer has standing to dispatch it: ${standing.error}` };
  const barred = privacyRefusal(session, item, employees);
  return barred ? { ok: false, reason: barred } : { ok: true, caller };
}

/** Who is behind a scheduled start for notes, and the chat whose private marks go with it. */
function notesAndMarks(row: DueDispatchSchedule, caller: WorkItemCaller) {
  const db = initDb();
  if (caller.kind === "session") return { noteBehind: peopleBehindChat(db, caller.session.id), wordsOf: caller.session.id };
  // A session named beside the gateway's token is nobody we can name, as where that token presses now (`starter.ts`).
  const named = armMarksSession(db, row);
  return { noteBehind: named ? NOTE_UNRECORDED : asNoteBehind(behindRequest(personRecorded(db, row.userId))), wordsOf: named };
}

/** How the Dispatcher is started for a claimed dispatch: as the arming caller's start, carrying the account behind it. */
function startOptions(row: DueDispatchSchedule, caller: WorkItemCaller, emitProjectionEvent: FireOptions["emitProjectionEvent"]): Parameters<typeof startTodoDispatcher>[2] {
  return {
    actor: row.armedBy,
    // Who armed it: a personal employee is started only for that person or their other employees, judged now (call C83).
    // Whoever armed it is behind the Dispatcher it starts: the session's own people, or the person the operator armed it as.
    behind: caller.kind === "session" ? behindSession(initDb(), caller.session.id) : behindRequest(personRecorded(initDb(), row.userId)),
    // The chat started carries the arming session's private marks, as they stand now (FR-078).
    ...notesAndMarks(row, caller),
    by: caller.kind === "session" ? starterOfSession(initDb(), caller.session) : { kind: "person", slots: slotsOfPerson(initDb(), personRecorded(initDb(), row.userId)) },
    // The Dispatcher is a root: it carries the arming session's own account, or the one the operator armed it under.
    userId: (caller.kind === "session" ? getSession(caller.callerId)?.userId : undefined) ?? (row.userId === NO_ACCOUNT_MARK ? undefined : row.userId) ?? undefined,
    // The Dispatcher hands the Todo on with the presser's standing.
    ...(caller.kind === "session" ? { transportMeta: { [DISPATCH_PRESSED_BY_META_KEY]: caller.callerId } } : {}),
    promptSuffix: `This start was scheduled for ${row.named}.`,
    emitProjectionEvent,
  };
}

/** Fire one claimed dispatch: re-check what can have changed since it was armed, then start the Dispatcher. */
function fireClaimed(row: DueDispatchSchedule, context: ApiContext, opts: Required<Pick<FireOptions, "now" | "start">> & FireOptions): DispatchScheduleOutcome {
  const { now } = opts;
  const item = getWorkItem(row.workItemId);
  if (!item) return "lost";
  if (item.status !== "backlog") {
    record(item, "dispatch_schedule_skipped", row, { status: item.status, reason: `the Todo is ${item.status}, not backlog, so nothing was started` }, now);
    return "skipped";
  }
  const seriesId = seriesOfArm(row.armedBy);
  if (seriesId !== undefined) return fireSeriesStart(row, item, seriesId, context, opts);
  const arming = armingCaller(row, item, () => orgRegistry(context.getConfig()).keys());
  if (!arming.ok) {
    record(item, "dispatch_schedule_skipped", row, { reason: arming.reason }, now);
    return "skipped";
  }
  const started = opts.start(item, context, startOptions(row, arming.caller, opts.emitProjectionEvent));
  if (!started.ok) {
    record(item, "dispatch_schedule_failed", row, { error: started.body.error, httpStatus: started.status, ...(started.body.code ? { code: started.body.code } : {}) }, now);
    return "failed";
  }
  record(item, "dispatch_schedule_fired", row, { sessionId: started.body.sessionId }, now);
  return "fired";
}

/**
 * A dispatch a repeating Todo armed (call C89): judged as it is now (`gateway/series-start.ts`), and started for nobody. When
 * something no longer holds the Todo is left as it was made, with the reason on it.
 */
function fireSeriesStart(row: DueDispatchSchedule, item: WorkItem, seriesId: string, context: ApiContext, opts: Required<Pick<FireOptions, "now" | "start">> & FireOptions): DispatchScheduleOutcome {
  const refused = seriesStartRefusal(initDb(), context.getConfig(), item, seriesId);
  if (refused) {
    record(item, "dispatch_schedule_skipped", row, { reason: refused }, opts.now);
    return "skipped";
  }
  const started = opts.start(item, context, seriesStartOptions(row.armedBy, row.named, readSeries(initDb(), seriesId)!.owner, opts.emitProjectionEvent));
  if (!started.ok) {
    record(item, "dispatch_schedule_failed", row, { error: started.body.error, httpStatus: started.status, ...(started.body.code ? { code: started.body.code } : {}) }, opts.now);
    return "failed";
  }
  record(item, "dispatch_schedule_fired", row, { sessionId: started.body.sessionId }, opts.now);
  return "fired";
}

/** Claim and fire each of `rows`. Taking the rows as an argument is what lets two passes that listed the same dispatches
 *  (two tickers, two gateway processes) race for them: only the one that claims a row fires it. */
export function fireDispatchSchedules(rows: readonly DueDispatchSchedule[], context: ApiContext, opts: FireOptions = {}): Record<DispatchScheduleOutcome, number> {
  const now = opts.now ?? new Date();
  const start = opts.start ?? startTodoDispatcher;
  const tally: Record<DispatchScheduleOutcome, number> = { fired: 0, skipped: 0, failed: 0, lost: 0, deferred: 0 };
  // Looked at before any claim, in the same synchronous run as the starts below, so no reload can land between the look and
  // the start. The arms stay, and the ticker comes back when the check has answered.
  if (rows.length > 0 && hundredfoldAttachVerdictPending()) {
    tally.deferred = rows.length;
    return tally;
  }
  const db = initDb();
  for (const listed of rows) {
    const row = claimDispatchSchedule(db, listed.workItemId, now);
    tally[row ? fireOneClaimed(row, context, { ...opts, now, start }) : "lost"] += 1;
  }
  return tally;
}

/** Fire a claimed dispatch, a throw included: claimed, so never retried; it is said on the Todo and the next goes on. */
function fireOneClaimed(row: DueDispatchSchedule, context: ApiContext, opts: Required<Pick<FireOptions, "now" | "start">> & FireOptions): DispatchScheduleOutcome {
  try {
    return fireClaimed(row, context, opts);
  } catch (error) {
    logger.error(`Scheduled dispatch of ${row.workItemId} failed: ${error instanceof Error ? error.message : String(error)}`);
    const item = getWorkItem(row.workItemId);
    if (item) record(item, "dispatch_schedule_failed", row, { error: error instanceof Error ? error.message : String(error) }, opts.now);
    return "failed";
  }
}

/** One pass: drop arms with no start date behind them, then fire every dispatch that is due. */
export function fireDueDispatchSchedules(context: ApiContext, opts: FireOptions = {}): Record<DispatchScheduleOutcome, number> {
  const db = initDb();
  const now = opts.now ?? new Date();
  const dropped = dropOrphanDispatchSchedules(db);
  if (dropped > 0) logger.info(`Dropped ${dropped} scheduled dispatch(es) with no start date`);
  return fireDispatchSchedules(listDueDispatchSchedules(db, now), context, { ...opts, now });
}
