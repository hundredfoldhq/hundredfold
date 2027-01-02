import type { ApiContext } from "./api.js";
import type { Session } from "../shared/types.js";
import { announceRemovedMessages } from "./announce-withdrawn.js";
import { logger } from "../shared/logger.js";
import { maybeRevertEngineOverride } from "../sessions/manager.js";
import {
  type QueueItem, coalescePendingParentCompletionQueueItems, listAllPendingQueueItems, getSession,
  cancelQueueItem, listReleasableParentCompletionQueuesForSource,
  getSessionDeliveryByQueueItemId, shouldHoldParentCompletionQueueDispatch, updateSession,
} from "../sessions/registry.js";
import { runtimeSessionSource } from "../sessions/context.js";
import { SESSION_RESET_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { dispatchWebSessionRun } from "./web-session-dispatch.js";
import { isConfinedTurn } from "../calendar/runs/confine.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { closeQueueRows, withdrawPendingQueueItemsForStop } from "../sessions/queue-stop.js";
import { laneResumedAt } from "../sessions/queue-pause-store.js";
import { droppedSendsOf, type DropCause } from "./stopped-sends.js";
import { staleChildWatchWakeReason } from "../heartbeats/child-watch.js";
import { withdrawDetachedOnlyQueueItems } from "../sessions/detachments.js";
import { restartedTurn, type LoginStop } from "../sessions/login-stops.js";
import { retireStaleLateralNotice } from "../sessions/lateral-notice-staleness.js";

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
  coalescePendingParentCompletionQueueItems();
  const pending = listAllPendingQueueItems();
  if (pending.length === 0) return;

  let resumed = 0;
  const drops = new LateDrops();
  for (const item of pending) {
    if (resumePendingQueueItem(item, context, drops)) resumed++;
  }
  drops.tell();

  if (resumed > 0) {
    logger.info(`Re-dispatched ${resumed} pending queue item(s) after gateway restart`);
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

/** How long a message may have waited and still run in a chat other than a web or app one. */
const LATE_REPLAY_LIMIT_MS = 24 * 60 * 60_000;

function isWebOrApp(session: Session): boolean {
  return session.source === "app" || runtimeSessionSource(session.source) === "web";
}

/** `/new` moves a chat it keeps to an `archived:` lane. What waited before it still names the old lane; what was written
 *  after it does not. A reset from the web keeps the lane, and its mark goes with the next message. */
function discardedByReset(item: QueueItem, session: Session): boolean {
  if (session.lastError === SESSION_RESET_INTERRUPTION_REASON) return true;
  return session.sessionKey?.startsWith("archived:") === true && item.sessionKey !== session.sessionKey;
}

/** Why a replayed row is not run: `run-closed` is the gateway's own brief, the rest a message somebody sent. */
type TooLate = "run-closed" | DropCause;

const TOO_LATE_LOG: Record<TooLate, string> = {
  "run-closed": "the restart closed its run",
  reset: "its chat was reset",
  "new-chat": "its chat was reset",
  late: "it waited more than a day",
};

/** Why a row of a scheduled job's or a connector's chat is too late to run, else null. Its answer may be posted to a
 *  channel, so what a reset discarded, or what has waited more than a day, stays unrun. So does the brief of a turn the
 *  gateway drives for itself, which is the row nobody wrote a message for: the restart closed that run, and the next
 *  one starts afresh. An accepted callback and a sign-in restart are the gateway's own record, and run however long they
 *  waited. `waitingSince` is when the row could first have run, null while its lane is paused: age alone drops nothing
 *  from a paused lane. */
function tooLateToRun(item: QueueItem, session: Session, waitingSince: number | null, ownRecord: boolean): TooLate | null {
  if (isWebOrApp(session) || ownRecord) return null;
  if (isConfinedTurn(session) && !item.messageId) return "run-closed";
  if (discardedByReset(item, session)) return session.sessionKey?.startsWith("archived:") ? "new-chat" : "reset";
  return waitingSince !== null && Date.now() - waitingSince > LATE_REPLAY_LIMIT_MS ? "late" : null;
}

/** A row that a pause held has only been able to run since the resume. */
function waitingSinceOf(item: QueueItem, context: ApiContext): number | null {
  if (context.sessionManager.getQueue().isPaused(item.sessionKey)) return null;
  return Math.max(Date.parse(item.createdAt), laneResumedAt(item.sessionKey));
}

/** The rows one replay pass dropped as too late, gathered so that each sender is told once for all of them. */
export class LateDrops {
  private readonly groups = new Map<string, { sessionId: string; cause: DropCause; items: QueueItem[] }>();
  private readonly ids = new Set<string>();

  add(item: QueueItem, cause: DropCause): void {
    const key = `${item.sessionId} ${cause}`;
    const group = this.groups.get(key) ?? { sessionId: item.sessionId, cause, items: [] };
    group.items.push(item);
    this.groups.set(key, group);
    this.ids.add(item.id);
  }

  has(itemId: string): boolean {
    return this.ids.has(itemId);
  }

  tell(): void {
    for (const { sessionId, cause, items } of this.groups.values()) droppedSendsOf(sessionId, items).tell({ cause });
  }
}

/** Drop a row that went stale while the gateway was down. True when it was one. */
function dropStaleRow(item: QueueItem, session: Session, context: ApiContext, drops: LateDrops, ownRecord: boolean): boolean {
  const late = tooLateToRun(item, session, waitingSinceOf(item, context), ownRecord);
  const stale = late ? TOO_LATE_LOG[late] : staleQueuedWake(item.id, session, context);
  if (!stale) return false;
  if (cancelQueueItem(item.id) && late && late !== "run-closed") drops.add(item, late);
  logger.info(`Dropped stale queued turn ${item.id} for session ${session.id} on replay: ${stale}`);
  return true;
}

/** A reset ends the running turn and drops what waits in the live queue. Their rows are closed with them, so that
 *  nothing runs them later: not a restart, which would put the running one back to waiting if the gateway was killed
 *  before the ended run returned, and not the next message, which lets the lane run again. An accepted callback's row
 *  is closed like any other. The messages stay in the transcript, and whoever sent one that waited is told. */
export function closeQueueRowsOnReset(session: Session): void {
  droppedSendsOf(session.id, closeQueueRows(session.id)).tell({ cause: "reset" });
}

/** `drops` gathers what a pass over many rows finds too late, for it to tell of once; a caller with one row gives
 *  none, and its sender is told at once. */
export function resumePendingQueueItem(item: QueueItem, context: ApiContext, drops?: LateDrops): boolean {
  const pass = drops ?? new LateDrops();
  const dispatched = replayRow(item, context, pass);
  if (!drops) pass.tell();
  return dispatched;
}

/** Every queue row is a turn the gateway accepted to run itself, whatever the chat's source: a scheduled job's and a
 *  connector's chats take web messages and notices too, and a connector's own inbound messages queue without a row. */
function replayRow(item: QueueItem, context: ApiContext, drops: LateDrops): boolean {
  let session = replayableSession(item.sessionId);
  if (!session) {
    dropUnreplayableRow(item, context);
    return false;
  }
  const callbackDelivery = getSessionDeliveryByQueueItemId(item.id);
  const restarted = restartedTurn(item.id);
  if (callbackDelivery && shouldHoldParentCompletionQueueDispatch(item.id)) {
    context.sessionManager.getQueue().holdForCallbackDrain(item.sessionKey, item.id);
  }
  // Hot-reload calls this too: a row waiting its turn here is owned, not orphaned.
  if (context.sessionManager.getQueue().hasInFlightItem(item.id)) return false;
  // Before the session is marked running for a turn that will not happen. A row
  // the live queue already owns is judged when its turn starts instead.
  if (dropStaleRow(item, session, context, drops, Boolean(callbackDelivery) || restarted !== undefined)) return false;
  session = maybeRevertEngineOverride(session, undefined, context.getConfig());

  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine) {
    settleWithoutEngine(item, session, Boolean(callbackDelivery));
    return false;
  }

  // Ensure the session is in a runnable state. A paused lane only parks the row: the
  // session is not running until a resume lets its turn start.
  if (!context.sessionManager.getQueue().isPaused(item.sessionKey)) {
    updateSession(session.id, { status: "running", lastActivity: new Date().toISOString(), lastError: null });
  }

  dispatchWebSessionRun(session, item.prompt, engine, context, replayOptions(item, restarted));
  return true;
}
