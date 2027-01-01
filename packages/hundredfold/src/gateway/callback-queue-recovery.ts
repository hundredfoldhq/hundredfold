import type { ApiContext } from "./api.js";
import type { Session } from "../shared/types.js";
import { announceRemovedMessages } from "./announce-withdrawn.js";
import { logger } from "../shared/logger.js";
import { maybeRevertEngineOverride } from "../sessions/manager.js";
import { runtimeSessionSource } from "../sessions/context.js";
import {
  type QueueItem, coalescePendingParentCompletionQueueItems, listAllPendingQueueItems, getSession,
  cancelQueueItem, listReleasableParentCompletionQueuesForSource,
  getSessionDeliveryByQueueItemId, shouldHoldParentCompletionQueueDispatch, updateSession,
} from "../sessions/registry.js";
import { dispatchWebSessionRun } from "./web-session-dispatch.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { withdrawPendingQueueItemsForStop } from "../sessions/queue-stop.js";
import { staleChildWatchWakeReason } from "../heartbeats/child-watch.js";
import { withdrawDetachedOnlyQueueItems } from "../sessions/detachments.js";
import { restartedTurn, type LoginStop } from "../sessions/login-stops.js";
import { retireStaleLateralNotice } from "../sessions/lateral-notice-staleness.js";
import { recordCutOffCronFires } from "../sessions/cron-fire.js";

/** Why a queued wake (a child-watch tick, an undelivered-messages notice) has nothing left to say, else null. A stale notice is retired as it is found. */
function staleQueuedWake(queueItemId: string, session: Session, context: ApiContext): string | null {
  const childWatch = staleChildWatchWakeReason(queueItemId);
  if (childWatch) return childWatch;
  if (withdrawDetachedOnlyQueueItems(session.id, { queueItemIds: [queueItemId] }).queueItemIds.length > 0) {
    return "its updates are from sessions this session detached from";
  }
  const notice = retireStaleLateralNotice(queueItemId);
  if (!notice) return null;
  announceRemovedMessages(context, session, notice.removedMessageIds);
  return notice.reason;
}

export function resumePendingWebQueueItems(context: ApiContext): void {
  // Before any replayed turn starts, and before the boot sweep takes the restart's marks.
  recordCutOffCronFires();
  coalescePendingParentCompletionQueueItems();
  const pending = listAllPendingQueueItems();
  if (pending.length === 0) return;

  let resumed = 0;
  for (const item of pending) {
    if (resumePendingQueueItem(item, context)) resumed++;
  }

  if (resumed > 0) {
    logger.info(`Re-dispatched ${resumed} pending web queue item(s) after gateway restart`);
  }
}

/** The session a replayed row may run on: not a deleted one, and not one stopped
 *  on purpose, since a replay is never a deliberate start. */
function replayableSession(sessionId: string) {
  const session = getSession(sessionId);
  return session && !isStoppedByUser(session) ? session : undefined;
}

/** Drop a row nothing may run: every row a stopped session still holds (one that
 *  raced the stop), or the row of a deleted session. Then let any parent batch
 *  held behind it go on. */
function dropUnreplayableRow(item: QueueItem, context: ApiContext): void {
  const session = getSession(item.sessionId);
  if (session) {
    // A notice withdrawn here never ran: its bubble goes, and its claim is released by the next report.
    const { removedNoticeMessageIds } = withdrawPendingQueueItemsForStop(session.id);
    if (removedNoticeMessageIds.length > 0) announceRemovedMessages(context, session, removedNoticeMessageIds);
  } else cancelQueueItem(item.id);
  for (const held of listReleasableParentCompletionQueuesForSource(item.sessionId)) {
    context.sessionManager.getQueue().releaseCallbackDrain(held.sessionKey, held.queueItemId);
  }
}

/** How the row's turn is dispatched. A restart after a sign-in runs as the turn it repeats did, which its row does not hold. */
function replayOptions(item: QueueItem, restarted: LoginStop | undefined): Parameters<typeof dispatchWebSessionRun>[4] {
  if (!restarted) return { queueItemId: item.id };
  const { attachments, operatorTurn } = restarted;
  return { queueItemId: item.id, operatorTurn, ...(attachments.length > 0 ? { attachments } : {}) };
}

/** An engine the gateway cannot run. An accepted callback keeps its row: acceptance committed it as part of the callback
 *  outbox, and availability is transient operational state, not a reason to destroy that intent, so a later config or
 *  engine reload replays the same durable id. Any other row is dropped. */
function settleWithoutEngine(item: QueueItem, session: Session, isCallback: boolean): void {
  const diagnostic = `Engine "${session.engine}" not available`;
  if (isCallback) {
    updateSession(session.id, { lastActivity: new Date().toISOString(), lastError: diagnostic });
    logger.warn(`Deferred accepted callback queue ${item.id}: ${diagnostic}`);
    return;
  }
  cancelQueueItem(item.id);
  updateSession(session.id, { status: "error", lastActivity: new Date().toISOString(), lastError: diagnostic });
}

/** Ordinary non-web queue ownership is connector-specific; an app's side session has no connector, and its turns are the
 *  gateway's as a web session's are. Two replays are the gateway's whatever the source: an accepted
 *  callback, whose internal turn is already committed, and a turn restarted after a sign-in, whose record is the gateway's. */
function replayableHere(session: Session, isCallback: boolean, restarted: LoginStop | undefined): boolean {
  return isCallback || restarted !== undefined || session.source === "app" || runtimeSessionSource(session.source) === "web";
}

export function resumePendingQueueItem(item: QueueItem, context: ApiContext): boolean {
  let session = replayableSession(item.sessionId);
  if (!session) {
    dropUnreplayableRow(item, context);
    return false;
  }
  const callbackDelivery = getSessionDeliveryByQueueItemId(item.id);
  const restarted = restartedTurn(item.id);
  if (!replayableHere(session, Boolean(callbackDelivery), restarted)) return false;
  if (callbackDelivery && shouldHoldParentCompletionQueueDispatch(item.id)) {
    context.sessionManager.getQueue().holdForCallbackDrain(item.sessionKey, item.id);
  }
  // Hot-reload calls this too: a row waiting its turn here is owned, not orphaned.
  if (context.sessionManager.getQueue().hasInFlightItem(item.id)) return false;
  // A child-watch wake that went stale while the gateway was down is dropped
  // here, before the session is marked running for a turn that will not happen.
  // A row the live queue already owns is judged when its turn starts instead.
  const staleWake = staleQueuedWake(item.id, session, context);
  if (staleWake) {
    cancelQueueItem(item.id);
    logger.info(`Dropped stale wake ${item.id} for session ${session.id} on replay: ${staleWake}`);
    return false;
  }
  session = maybeRevertEngineOverride(session, undefined, context.getConfig());

  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine) {
    settleWithoutEngine(item, session, Boolean(callbackDelivery));
    return false;
  }

  // Ensure the session is in a runnable state
  updateSession(session.id, { status: "running", lastActivity: new Date().toISOString(), lastError: null });

  dispatchWebSessionRun(session, item.prompt, engine, context, replayOptions(item, restarted));
  return true;
}
