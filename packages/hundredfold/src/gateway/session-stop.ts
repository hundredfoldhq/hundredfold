// `POST /api/sessions/:id/stop`, made durable: a stop cancels the messages
// parked for the session as well as the turn, and a session stopped on purpose
// then takes no message from anyone but the operator or whoever may stop it.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { JsonObject, Session } from "../shared/types.js";
import type { BackgroundTaskWait } from "../shared/session-waits.js";
import { USER_STOP_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import type { QueueItem } from "../sessions/queue-item-registry.js";
import { withdrawPendingQueueItemsForStop } from "../sessions/queue-stop.js";
import { clearSessionStopped, hasStoppedMark, isStoppedByUser, markSessionStopped } from "../sessions/stopped-marker.js";
import { getSession, listReleasableParentCompletionQueuesForSource, RESTART_RESUME_META_KEY, RESTART_RESUME_REASON_META_KEY, updateSession } from "../sessions/registry.js";
import { removePendingSwitch } from "../sessions/pending-switch.js";
import { hasOpenTypedTurn, interruptSessionTurn, killSessionEngines, sessionBackgroundTasks, sessionServerSettled } from "./session-interrupt.js";
import { endSessionAllowance } from "../work-grants/end-session.js";
import type { ApiContext } from "./api.js";
import { announceRemovedMessages } from "./announce-withdrawn.js";
import { droppedSendsOf, type DroppedSends } from "./stopped-sends.js";
import { recordMessageEvent } from "../sessions/message-events.js";
import { isScheduledReplay } from "../sessions/message-events-schema.js";

export { isStoppedByUser } from "../sessions/stopped-marker.js";

export const STOPPED_SESSION_NOT_DELIVERED =
  "not delivered: this session was stopped and is not running. Its owner or the operator must start it again " +
  "deliberately; a message sent to a stopped session is dropped, never held for later.";

/**
 * A message the route accepted after every refusal above has passed is a
 * deliberate start, so the stop ends now rather than when its turn begins. A
 * replay before then (a reload while the lane is paused) would otherwise read
 * the session as stopped and withdraw the message it had just accepted.
 */
export function endStopOnDeliberateSend(session: Pick<Session, "id">): void {
  if (isStoppedByUser(session)) clearSessionStopped(session.id);
}

/** Refuse a message that would silently restart a stopped session. True when it refused. */
export function refuseStoppedSession(res: ServerResponse, session: Session, headers?: IncomingMessage["headers"]): boolean {
  if (!isScheduledReplay(headers)) recordMessageEvent(session.id, "notDelivered");
  res.writeHead(409, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ status: "not_delivered", sessionId: session.id, error: STOPPED_SESSION_NOT_DELIVERED }));
  return true;
}

export interface SessionStopResult {
  /** A turn was running (or waiting on a limit) and was cut short. */
  wasRunning: boolean;
  /** False when it was already stopped, nothing ran (background tasks included) and nothing was parked: the stop changed nothing. */
  changed: boolean;
  /** Parked messages dropped by this stop, delivery-owned ones and those folded into another included. */
  cancelled: number;
  /** The agent-to-agent ones among them, by who sent them. */
  dropped: DroppedSends;
  /** Background tasks the engine was tracking for it, told to end with its process. That takes it a moment, so one may still be running when this returns. */
  endingTasks: BackgroundTaskWait[];
  /** Tracked tasks the stop left running, in a process it left up. */
  runningTasks: BackgroundTaskWait[];
  /** The stop left the engine's process up: it is serving a turn the operator typed into the terminal. */
  processLeftRunning: boolean;
}

/** What tells one task from another and nothing of what it does: its command, description and output are the session's. */
const unnamed = ({ id, kind, startedAt }: BackgroundTaskWait): Partial<BackgroundTaskWait> => ({ id, kind, startedAt });

/** A stop's answer. Someone may stop a session they may not read (FR-078, call C38), and is told nothing of what it was running. */
export function stopReply(sessionId: string, stopped: SessionStopResult, mayRead: boolean): Record<string, unknown> {
  const told = (tasks: BackgroundTaskWait[]) => (mayRead ? tasks : tasks.map(unnamed));
  return {
    status: "stopped", sessionId, noop: !stopped.changed, wasRunning: stopped.wasRunning, cancelledMessages: stopped.cancelled,
    endingBackgroundTasks: told(stopped.endingTasks), runningBackgroundTasks: told(stopped.runningTasks), processLeftRunning: stopped.processLeftRunning,
    // The caller's own words, so a stopper that may not read the session still gets them back.
    ...(stopped.dropped.own.length > 0 ? { droppedSends: stopped.dropped.own } : {}),
  };
}

/** A restart's resume mark would nudge the session at the next boot, against the stop. Read from the row as it stands: the
 *  whole meta is written back, and ending the engine's process has just recorded there the tasks it held. */
function withoutRestartResumeMark(session: Session): JsonObject | undefined {
  const meta: JsonObject = { ...((getSession(session.id) ?? session).transportMeta ?? {}) };
  if (!(RESTART_RESUME_META_KEY in meta) && !(RESTART_RESUME_REASON_META_KEY in meta)) return undefined;
  delete meta[RESTART_RESUME_META_KEY];
  delete meta[RESTART_RESUME_REASON_META_KEY];
  return meta;
}

/** Tell every view the parked messages are gone, bubbles included, and those of any notice that will now never run. */
function announceWithdrawn(context: ApiContext, session: Session, withdrawn: QueueItem[], removedNoticeMessageIds: string[]): void {
  const messageIds = [...withdrawn.flatMap((item) => (item.messageId ? [item.messageId] : [])), ...removedNoticeMessageIds];
  if (withdrawn.length === 0 && messageIds.length === 0) return;
  announceRemovedMessages(context, session, messageIds, { depth: 0 });
}

/** Let a parent's completion batch held behind this session's queue go on its way. */
function releaseHeldParentCompletions(context: ApiContext, session: Session): void {
  for (const held of listReleasableParentCompletionQueuesForSource(session.id)) {
    context.sessionManager.getQueue().releaseCallbackDrain(held.sessionKey, held.queueItemId);
  }
}

/** End the session's engine processes, cutting short the turn one was running, and say which background tasks go with
 *  them. An engine keeps the process of a turn the operator is typing in its terminal. */
function endEngines(context: ApiContext, session: Session, turnRunning: boolean): Pick<SessionStopResult, "endingTasks" | "runningTasks" | "processLeftRunning"> {
  const held = sessionBackgroundTasks(context, session);
  if (turnRunning) interruptSessionTurn(context, session, USER_STOP_INTERRUPTION_REASON, USER_STOP_INTERRUPTION_REASON);
  else killSessionEngines(context, session, USER_STOP_INTERRUPTION_REASON);
  const runningTasks = sessionBackgroundTasks(context, session);
  const left = new Set(runningTasks.map((task) => task.id));
  const processLeftRunning = hasOpenTypedTurn(context, session);
  // Its scope goes too, unless a turn the operator is typing keeps a process in it.
  if (!processLeftRunning) endSessionAllowance(session, sessionServerSettled(context, session));
  return { endingTasks: held.filter((task) => !left.has(task.id)), runningTasks, processLeftRunning };
}

/** Who asked for a stop, and what it is for: decides how the senders of the messages it drops are told (stopped-sends.ts). */
export interface StopOrigin {
  /** The session asking, when one is. */
  stoppedBy?: string;
  /** Another session is about to take this one's place. The caller tells the senders itself, through `dropped.tell`, once it can name it. */
  replacing?: boolean;
}

function accountForDropped(sessionId: string, withdrawn: QueueItem[], { stoppedBy, replacing }: StopOrigin = {}): DroppedSends {
  const dropped = droppedSendsOf(sessionId, withdrawn, stoppedBy);
  if (!replacing) dropped.tell();
  return dropped;
}

/**
 * Stop a session. `effectiveStatus` is the status readers see: a turn that
 * ended with background work still going is `running` there, though stored `idle`.
 *
 * Whatever its status, the session is left stopped: a running turn is cut short,
 * everything parked is dropped, and the stop mark makes every later wake but a
 * deliberate start get `not_delivered`. A session stopped while idle keeps its
 * status (nothing ran to interrupt). Stopping a stopped session changes nothing.
 *
 * Its engine process ends even when it is idle. Claude Code keeps one warm
 * between turns and opens a turn of its own when a background command or Monitor
 * in it reports, which no check on messages sees: a stopped session worked on
 * that way, in a worktree already handed to its successor.
 */
export function stopSession(context: ApiContext, session: Session, effectiveStatus: Session["status"], origin?: StopOrigin): SessionStopResult {
  // Rows first: the turn's slot settles as soon as the kill lands, and the next
  // slot must find nothing `pending` left to claim.
  const { withdrawn, cancelledDeliveries, removedNoticeMessageIds } = withdrawPendingQueueItemsForStop(session.id);
  const wasRunning = effectiveStatus === "running" || effectiveStatus === "waiting";
  const alreadyStopped = hasStoppedMark(session.id);
  const ended = endEngines(context, session, wasRunning);
  markSessionStopped(session.id);
  const transportMeta = !wasRunning && session.status === "interrupted" ? withoutRestartResumeMark(session) : undefined;
  if (transportMeta) updateSession(session.id, { transportMeta });
  // A stop between a session's own switch request and its resume withdraws the switch: the resume, if it runs at all, is a plain one.
  // After the write above, which was built from the row as it stood and would bring the switch back.
  const withdrewSwitch = removePendingSwitch(session.id);
  announceWithdrawn(context, session, withdrawn, removedNoticeMessageIds);
  const dropped = accountForDropped(session.id, withdrawn, origin);
  releaseHeldParentCompletions(context, session);
  const cancelled = withdrawn.length + cancelledDeliveries + dropped.folded;
  const changed = wasRunning || !alreadyStopped || cancelled > 0 || ended.endingTasks.length > 0 || transportMeta !== undefined || withdrewSwitch;
  return { wasRunning, changed, cancelled, dropped, ...ended };
}
