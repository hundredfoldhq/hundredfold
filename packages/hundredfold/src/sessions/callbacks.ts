import { internalGatewayConnection, internalGatewayHeaders } from "./callback-connection.js";
import {
  getSession,
  getSessionDelivery,
  claimSessionDelivery,
  claimSessionDeliveryAttempt,
  consumeChildReportedToParent,
  lastMessageFromChild,
  recordSessionDeliveryFailure,
  ensureCallbackAttemptToken,
  listDelegationCompletionNudgedSessions,
  listPendingSessionDeliveries,
  markDelegationCompletionSurfaced,
} from "./registry.js";
import { appSessionSettled } from "../apps/side-session-hook.js";
import { logger } from "../shared/logger.js";
import type { Session } from "../shared/types.js";
import { fullMessageDigest, fullMessageMeta } from "../shared/full-message.js";
import type { ChatBlockEnvelope, JsonObject } from "../shared/types.js";
import { enforceDelegationCompletionContract } from "./delegation-completion-contract.js";
import { DETACHED_DELIVERY_REASON } from "./detachments.js";
import { TODO_DETACHED_DELIVERY_REASON } from "../work-items/todo-detachments-schema.js";
import { isRemoteMcpSession } from "./remote-mcp-session.js";
import { __resetHeldRepliesForTest, holdsInterimRelay, recoverHeldInterimReplies, releaseHeldReply, reviewHeldInterimReply, setHeldReplyRelay } from "./held-replies.js";
import { withReportingParent } from "../work-items/employee-session-delegation.js";
import { withNoticeTarget } from "./turn-requester.js";
import type { SessionDeliveryPayload } from "../shared/types.js";
import { releaseChildWatchIfSettled } from "../heartbeats/child-watch.js";
import { isHeartbeatTurn, isNoChangeReply } from "../heartbeats/turn-origin.js";
import { isSettledSessionReplyToChildReport } from "./settled-session-reply.js";
import { endCronAnswer } from "./cron-fire.js";
import { RESTART_RESUME_DELIVERY_KIND } from "./restart-resume-window.js";
import { isSpentDispatcher } from "../gateway/work-item-authority.js";

export const CALLBACK_DELIVERY_RETRY_DELAYS_MS = [1_000, 5_000, 30_000] as const;
export const CALLBACK_DELIVERY_MAX_ATTEMPTS = CALLBACK_DELIVERY_RETRY_DELAYS_MS.length + 1;
// Parent wakes travel through argv on cold spawns and bracketed paste on warm PTYs.
// This is a transport ceiling with headroom under macOS ARG_MAX, not a preview budget.
export const CALLBACK_REPLY_MAX_CHARS = 128_000;
export const CALLBACK_DELIVERY_ATTEMPT_LEASE_MS = 60_000;
setHeldReplyRelay({
  send: (child, text, attemptQualifier) => _sendNotification(child, { result: text }, {
    skipCompletionContract: true,
    callbackKind: "parent-external-turn",
    attemptQualifier,
  }),
  maxChars: CALLBACK_REPLY_MAX_CHARS,
});

let callbackRetryTimer: ReturnType<typeof setTimeout> | undefined;
let callbackRetrySweepRunning: Promise<number> | undefined;

export interface ManagerVisibilityDetails {
  manager: string;
  managerDisplay: string;
  delegator: string | null;
  delegatorDisplay: string;
  employee: string;
  employeeDisplay: string;
  childSessionId: string;
  workItemId: string;
  title: string;
}

type CallbackSemantics = "terminal" | "nonterminal-lifecycle";

/**
 * Give a manager lightweight visibility into one skip-level delegation. The
 * session-message route persists this notification in the restart-safe internal
 * queue before its manager turn starts. Fire-and-forget, like parent callbacks.
 */
export function notifyManagerVisibility(
  managerSessionId: string,
  details: ManagerVisibilityDetails,
): void {
  const message =
    `👀 Skip-level visibility: ${details.delegatorDisplay} delegated directly to ${details.employeeDisplay}.\n\n` +
    `Task: ${details.title}\n` +
    `Todo: ${details.workItemId}\n` +
    `Child session: ${details.childSessionId}\n\n` +
    `You retain manager visibility; no action is required unless coordination or review is needed.`;
  const displayMessage =
    `👀 Skip-level visibility · ${details.employeeDisplay}\n${_clean(details.title, 220)}`;
  const meta: JsonObject = {
    kind: "manager-visibility",
    manager: details.manager,
    delegator: details.delegator ?? "operator",
    employee: details.employee,
    childSessionId: details.childSessionId,
    workItemId: details.workItemId,
  };

  const { delivery } = claimSessionDelivery({
    targetSessionId: managerSessionId,
    sourceKind: "session",
    sourceId: details.childSessionId,
    sourceAttempt: `manager-visibility:${details.workItemId}`,
    sourceOutcome: "manager-visibility",
    sourceVersion: 1,
    deliveryKind: "manager-visibility",
    payload: { message, displayMessage, meta },
  });
  if (delivery.status === "accepted") return;
  deliverClaimedSessionDelivery(delivery.id).catch((error) => {
    logger.warn(`[callbacks] Failed to notify manager session ${managerSessionId}: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/** Tell the parent a child replied, fire-and-forget. Turn settlement awaits the
 *  variant below, so a source-drain hold cannot release before the final
 *  durable callback is accepted. "The parent" is the session the child reports
 *  to: whoever sent the message this turn answers, when another session did;
 *  else the delegator of the last delegation that landed in it, if one did. */
export function notifyParentSession(
  childSession: Session,
  result: { result?: string | null; error?: string | null; cost?: number; durationMs?: number },
  options?: { alwaysNotify?: boolean },
): void {
  void notifyParentSessionAndWait(childSession, result, options);
}

/** Awaitable parent notification for completion paths that need durable ordering. */
export async function notifyParentSessionAndWait(
  childSession: Session,
  result: { result?: string | null; error?: string | null; cost?: number; durationMs?: number },
  options?: {
    alwaysNotify?: boolean;
    /** The turn was answered after a usage limit: on a fallback target, or on the same one once the limit lifted. */
    afterLimit?: boolean;
  },
): Promise<void> {
  appSessionSettled(childSession, result);
  childSession = withNoticeTarget(childSession);
  if (!childSession.parentSessionId) return;

  // The marker is consumed by the settle that matches it whether or not a
  // callback goes out: a relay followed by an empty or failed settle (engine
  // error, settleThrownTurn) must not leave it standing to swallow the next
  // external reply — that would re-create the loss on a side path.
  const relayed = consumeExplicitRelay(childSession);
  if (result.error || relayed) releaseHeldReply(childSession.id);
  if (!result.error && (!hasMeaningfulReply(result.result) || relayed || isQuietHeartbeatTurn(childSession, result.result))) {
    reviewHeldInterimReply(childSession.id);
    return;
  }
  if (!result.error && options?.afterLimit && repeatsDeliveredReply(childSession, result.result)) {
    logger.info(`[callbacks] Child ${childSession.id} answered after a usage limit with the reply it already gave parent ${childSession.parentSessionId}; sending a short note instead of the same text`);
    result = { ...result, result: REPEATED_REPLY_NOTE };
  }
  if (!result.error && holdsInterimRelay(childSession, result.result ?? "", { ...options, settledTurn: true })) return;
  if (!result.error && isSettledSessionReplyToChildReport(childSession, result.result)) {
    logger.info(`[callbacks] Session ${childSession.id} has finished its task and only answered a child's report; keeping its reply from parent ${childSession.parentSessionId}`);
    reviewHeldInterimReply(childSession.id);
    return;
  }

  await _sendNotification(childSession, result, options).catch((err) => {
    logger.warn(`[callbacks] Failed to notify parent session ${childSession.parentSessionId}: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/**
 * Wake the parent for a child reply that arrived OUTSIDE a gateway turn: a Stop
 * hook nobody claimed, which the external-turn sync has just persisted. Claude
 * Code produces these whenever a background subagent finishes after the child's
 * turn settled — it re-invokes the model with a task notification, and the
 * resulting reply (often the child's actual final report) ends in a Stop with no
 * run() in flight. The settle callback fired for the FIRST reply of the attempt
 * only; without this, every later reply is persisted to the child's chat and
 * the parent never hears about it.
 *
 * `turnKey` must be unique per persisted reply within the attempt (the sync's
 * transcript anchor) — it keys the durable delivery so a redelivered Stop is a
 * no-op while distinct replies each get their own wake. The delegation
 * completion contract is not applied: the child is already idle and its Todo
 * state was judged at settle; this is a follow-up reply, not a second settle.
 */
export async function notifyParentOfExternalTurn(
  childSession: Session,
  text: string,
  turnKey: string,
  options?: { alwaysNotify?: boolean },
): Promise<void> {
  // A background sub-agent's end wakes a session outside any turn, and that reply may be a side session's result.
  appSessionSettled(childSession, { result: text });
  childSession = withNoticeTarget(childSession);
  if (!childSession.parentSessionId) return;
  const relayed = consumeExplicitRelay(childSession);
  if (relayed) releaseHeldReply(childSession.id);
  if (!hasMeaningfulReply(text) || relayed) {
    reviewHeldInterimReply(childSession.id);
    return;
  }
  if (holdsInterimRelay(childSession, text, options)) return;

  await _sendNotification(childSession, { result: text }, {
    alwaysNotify: options?.alwaysNotify,
    skipCompletionContract: true,
    callbackKind: "parent-external-turn",
    attemptQualifier: `external:${turnKey}`,
  }).catch((err) => {
    logger.warn(`[callbacks] Failed to notify parent session ${childSession.parentSessionId} of external turn: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/**
 * Cross-channel de-duplication: if the child already reported UP to this parent
 * via send_to_session during the model turn that is now settling, that explicit
 * relay and this automatic callback are two injections of the SAME turn — the
 * operator sees the second as a spurious "duplicate callback" wake. Returns true
 * when the marker matched, and consumes it either way so it suppresses at most
 * one callback: a later reply in the same attempt (an external turn after a
 * background subagent) is new information, not a duplicate. A re-read sees the
 * marker written mid-turn; a NEW attempt mints a token that no longer matches,
 * so a stale marker never outlives its turn. Errors always surface (the explicit
 * report may predate the failure) — callers consume but do not suppress on them.
 */
function consumeExplicitRelay(childSession: Session): boolean {
  const fresh = getSession(childSession.id) ?? childSession;
  if (!fresh.attemptToken || fresh.transportMeta?.reportedToParentAttempt !== fresh.attemptToken) return false;
  consumeChildReportedToParent(fresh.id, fresh.attemptToken);
  return true;
}

/**
 * Post-listen restart recovery for a claim persisted before its continuation
 * notification reached the durable queue. Surface first; mark surfaced only
 * after the parent-message route accepts it. Failure leaves `nudged` intact so
 * the next restart retries instead of silently stranding the delegation.
 */
export async function recoverOrphanedDelegationCompletionClaims(): Promise<number> {
  let recovered = 0;
  for (const nudged of listDelegationCompletionNudgedSessions()) {
    const child = withReportingParent(nudged);
    if (!child.parentSessionId || !child.workItemId) continue;
    const parent = getSession(child.parentSessionId);
    if (!parent || parent.status === "error") continue;
    try {
      await _sendNotification(child, {
        error:
          "Delegation completion recovery: a restart occurred after the automatic continuation was claimed, " +
          "so completion could not be confirmed. The child was not nudged again; parent review is required.",
      }, {
        skipCompletionContract: true,
        callbackKind: "delegation-completion-recovery",
        terminalOutcome: child.attemptOutcome ?? "interrupted",
      });
      if (markDelegationCompletionSurfaced(child.id, child.workItemId)) recovered++;
    } catch (error) {
      logger.warn(
        `[delegation-contract] restart recovery could not surface child ${child.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return recovered;
}

/** Replay callback intents claimed before their parent route accepted the
 * queue/message transaction. Accepted rows are absent from this scan, so boot
 * recovery can never emit or wake an already delivered callback again. */
export async function recoverPendingSessionDeliveries(): Promise<number> {
  if (callbackRetrySweepRunning) return callbackRetrySweepRunning;
  callbackRetrySweepRunning = (async () => {
    const now = Date.now();
    const due = listPendingSessionDeliveries().filter(
      (delivery) => delivery.nextAttemptAt === null || delivery.nextAttemptAt <= now,
    );
    const results = await Promise.allSettled(due.map((delivery) => deliverClaimedSessionDelivery(delivery.id)));
    armCallbackRetrySweep();
    return results.filter((result) => result.status === "fulfilled" && result.value !== "deferred").length;
  })().finally(() => {
    callbackRetrySweepRunning = undefined;
  });
  return callbackRetrySweepRunning;
}

/** Startup owns callback recovery before orphan-guard recovery. Each phase is
 * caught independently so poison or transport failure cannot reject boot. */
export async function recoverSessionDeliveryStateOnStartup(): Promise<{
  pendingRecovered: number;
  orphanedRecovered: number;
}> {
  let pendingRecovered = 0;
  let orphanedRecovered = 0;
  try {
    pendingRecovered = await recoverPendingSessionDeliveries();
  } catch (error) {
    logger.error(`[callbacks] Startup callback recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    orphanedRecovered = await recoverOrphanedDelegationCompletionClaims();
  } catch (error) {
    logger.error(`[callbacks] Startup orphan recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    await recoverHeldInterimReplies();
  } catch (error) {
    logger.error(`[callbacks] Startup held-reply recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { pendingRecovered, orphanedRecovered };
}

/** Tell the parent a child is rate-limited and will auto-resume. Fire-and-forget. */
export function notifyRateLimited(
  childSession: Session,
  estimatedResumeTime?: string, // ISO timestamp or human-readable
): void {
  childSession = withNoticeTarget(childSession);
  if (!childSession.parentSessionId) return;

  _sendNotification(childSession, {
    error: null,
    result: `⏳ Session is rate-limited and will auto-resume${estimatedResumeTime ? ` around ${estimatedResumeTime}` : ' when the limit resets'}. No action needed.`,
  }, {
    semantics: "nonterminal-lifecycle",
    callbackKind: "rate-limited",
    terminalOutcome: "rate-limited",
    terminalVersion: Math.max(1, childSession.attemptTerminalVersion ?? 0),
  }).catch((err) => {
    logger.warn(`[callbacks] Failed to send rate-limit notification: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/** Tell the parent a rate-limited child has resumed. Fire-and-forget. */
export function notifyRateLimitResumed(
  childSession: Session,
): void {
  childSession = withNoticeTarget(childSession);
  if (!childSession.parentSessionId) return;

  if (isSpentDispatcher(getSession(childSession.parentSessionId))) return;

  const employeeName = childSession.employee || "Unknown";
  const message = `🔄 Agent "${employeeName}" (session ${childSession.id}) has resumed after rate limit cleared.`;

  const terminalVersion = Math.max(1, childSession.attemptTerminalVersion ?? 0);
  const attemptToken = childSession.attemptToken
    ?? ensureCallbackAttemptToken(childSession.id, "rate-limit-resumed", terminalVersion);
  if (!attemptToken) {
    logger.warn(`[callbacks] Failed to send resume notification: child ${childSession.id} has no immutable callback attempt token`);
    return;
  }
  const { delivery } = claimSessionDelivery({
    targetSessionId: childSession.parentSessionId,
    sourceKind: "session",
    sourceId: childSession.id,
    sourceAttempt: attemptToken,
    sourceOutcome: "rate-limit-resumed",
    sourceVersion: terminalVersion,
    deliveryKind: "rate-limit-resumed",
    payload: { message, displayMessage: message },
  });
  if (delivery.status === "accepted") return;
  deliverClaimedSessionDelivery(delivery.id).catch((err) => {
    logger.warn(`[callbacks] Failed to send resume notification: ${err instanceof Error ? err.message : String(err)}`);
  });
}

async function _sendNotification(
  childSession: Session,
  result: { result?: string | null; error?: string | null; cost?: number; durationMs?: number },
  options?: {
    alwaysNotify?: boolean;
    skipCompletionContract?: boolean;
    semantics?: CallbackSemantics;
    callbackKind?: string;
    terminalOutcome?: string;
    terminalVersion?: number;
    /** Distinguishes several callbacks within ONE attempt (external turns). The
     *  attempt token alone is the settle callback's identity; a second delivery
     *  keyed on it would collapse into that receipt and never be sent. */
    attemptQualifier?: string;
  },
): Promise<void> {
  const parent = getSession(childSession.parentSessionId!);
  if (!parent) return; // Parent gone or expired
  if (parent.status === "error" && !isRemoteMcpSession(parent)) return; // Parent already in error — skip; an anchor's inbox never is
  const isTerminal = options?.semantics !== "nonterminal-lifecycle";

  // Delegation completion contract: a narrowly-qualified progress-only idle
  // settlement gets one durable follow-up instead of prematurely waking the
  // parent. The next idle settlement is surfaced and can never nudge again.
  const contract = options?.skipCompletionContract || !isTerminal
    ? "pass"
    : await enforceDelegationCompletionContract(childSession, result, {
        postFollowUp: (sessionId, message, displayMessage) =>
          _sendCompletionContractNudge(childSession, sessionId, message, displayMessage),
      });
  if (contract === "nudged" || contract === "suppress") return;
  if (contract === "surface") {
    const latest = result.result?.trim() || "(no output)";
    result = {
      ...result,
      result:
        `⚠️ Delegation completion contract: the child settled idle again after its single automatic continuation nudge. ` +
        `No further nudge was sent; parent review is required.\n\nLatest reply:\n${latest}`,
    };
  }
  if (options?.alwaysNotify === false && contract !== "surface") return;
  // The Todo Dispatcher is done once it has handed the Todo on: the delegate's
  // replies belong to the operator and the delegate, and a Dispatcher woken by
  // each of them comes in over whatever they settled.
  if (isSpentDispatcher(parent)) return;

  const employeeName = childSession.employee || "Unknown";
  const childId = childSession.id;

  // Dual audience: `message` is what the parent ENGINE (e.g. the COO) reads —
  // it carries full context and the API hints it needs to follow up.
  // `displayMessage` is the clean, human-facing version shown in the web UI
  // notification banner.
  let message: string;
  let displayMessage: string;
  let notificationMeta: JsonObject | undefined;
  let notificationBlock: ChatBlockEnvelope | undefined;
  if (result.error) {
    message = `⚠️ Agent "${employeeName}" (child session ${childId}) hit an error and could not finish: ${result.error}`;
    displayMessage = `⚠️ ${employeeName} couldn't finish\n${_clean(result.error, 220)}`;
    if (isTerminal) {
      notificationMeta = childNotificationMeta("child-error", childSession, result.error);
    }
  } else {
    const raw = (result.result || "").trim() || "(no output)";
    if (raw.length > CALLBACK_REPLY_MAX_CHARS) {
      const inlineReply = raw.slice(0, CALLBACK_REPLY_MAX_CHARS) + "…";
      message =
        `📩 Agent "${employeeName}" replied in child session ${childId}.\n\n` +
        `Reply (clipped to first ${CALLBACK_REPLY_MAX_CHARS.toLocaleString("en-US")} of ${raw.length.toLocaleString("en-US")} characters):\n${inlineReply}\n\n` +
        `The full reply is intact in child session ${childId}; nothing was lost. ` +
        `Read it with read_session { sessionId: "${childId}", last: N } rather than asking the child to resend, shorten, or compress it.`;
    } else {
      message =
        `📩 Agent "${employeeName}" replied in child session ${childId}.\n\n` +
        `Reply:\n${raw}\n\n` +
        `To read the reply in context: read_session { sessionId: "${childId}", last: N } · ` +
        `to follow up: send_to_session { sessionId: "${childId}", message: "<message>" }`;
    }
    displayMessage = `📩 ${employeeName} replied\n${_clean(raw, 220)}`;
    if (isTerminal) {
      notificationMeta = childNotificationMeta("child-reply", childSession, raw);
    }
  }

  if (isTerminal && childSession.workItemId) {
    notificationBlock = {
      op: "patch",
      block: {
        id: `dg-${childSession.workItemId}`,
        type: "delegation",
        version: 1,
        status: result.error ? "error" : "done",
        payload: { repliedAt: Date.now() },
      },
    };
  }

  const terminalOutcome = options?.terminalOutcome
    ?? childSession.attemptOutcome
    ?? (result.error ? "failed" : "succeeded");
  const terminalVersion = options?.terminalVersion
    ?? Math.max(1, childSession.attemptTerminalVersion ?? 0);
  const attemptToken = childSession.attemptToken
    ?? ensureCallbackAttemptToken(childSession.id, terminalOutcome, terminalVersion);
  if (!attemptToken) {
    throw new Error(`child ${childSession.id} has no immutable callback attempt token`);
  }
  const payload: SessionDeliveryPayload = {
    message,
    displayMessage,
    ...(notificationMeta ? { meta: notificationMeta } : {}),
    ...(notificationBlock ? { block: notificationBlock } : {}),
  };
  const { delivery } = claimSessionDelivery({
    targetSessionId: childSession.parentSessionId!,
    sourceKind: "session",
    sourceId: childSession.id,
    sourceAttempt: options?.attemptQualifier ? `${attemptToken}:${options.attemptQualifier}` : attemptToken,
    sourceOutcome: terminalOutcome,
    sourceVersion: terminalVersion,
    deliveryKind: options?.callbackKind ?? "parent-completion",
    payload,
  });
  if (delivery.status === "accepted") return;

  await deliverClaimedSessionDelivery(delivery.id);
}

async function _sendCompletionContractNudge(
  childSession: Session,
  targetSessionId: string,
  message: string,
  displayMessage: string,
): Promise<void> {
  const terminalOutcome = childSession.attemptOutcome ?? "idle-progress";
  const terminalVersion = Math.max(1, childSession.attemptTerminalVersion ?? 0);
  const attemptToken = childSession.attemptToken
    ?? ensureCallbackAttemptToken(childSession.id, terminalOutcome, terminalVersion);
  if (!attemptToken) throw new Error(`child ${childSession.id} has no immutable callback attempt token`);
  const { delivery } = claimSessionDelivery({
    targetSessionId,
    sourceKind: "session",
    sourceId: childSession.id,
    sourceAttempt: attemptToken,
    sourceOutcome: terminalOutcome,
    sourceVersion: terminalVersion,
    deliveryKind: "delegation-completion-nudge",
    payload: { message, displayMessage },
  });
  if (delivery.status === "accepted") return;
  await deliverClaimedSessionDelivery(delivery.id);
}

function childNotificationMeta(
  kind: "child-reply" | "child-error",
  childSession: Session,
  fullMessage: string,
): JsonObject {
  const employee = childSession.employee || "Unknown";
  const storedDisplay = childSession.transportMeta?.delegationEmployeeDisplay;
  const employeeDisplay = typeof storedDisplay === "string" && storedDisplay.trim()
    ? storedDisplay.trim()
    : employee
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
  return {
    kind,
    employee,
    employeeDisplay,
    childSessionId: childSession.id,
    ...fullMessageMeta(fullMessage),
  };
}

/** What the parent is sent in place of a reply that repeats, word for word, the one it already has. */
export const REPEATED_REPLY_NOTE =
  "↩️ No new reply: this session's answer is the same, word for word, as the reply it already sent you. The earlier reply stands; nothing here to act on.";

/**
 * Whether `text` is the reply this child last put in front of its parent, so
 * relaying it again would only make the parent check that it says nothing new.
 * A copy the parent stored whole is compared whole. A clipped copy is compared
 * by the digest of the whole message stored beside it; one without a digest
 * cannot say what was cut off, so the reply goes through.
 */
function repeatsDeliveredReply(childSession: Session, text: string | null | undefined): boolean {
  const parentId = childSession.parentSessionId;
  const reply = text?.trim();
  if (!parentId || !reply) return false;
  // The note sent in place of an earlier repeat is stored as the newest reply;
  // the reply it stood for is the one to compare against.
  const delivered = lastMessageFromChild(parentId, childSession.id, REPEATED_REPLY_NOTE);
  if (!delivered) return false;
  // Rule for "last told": the newest thing the child said to the parent. If that
  // was an error, the parent's picture is "it could not finish", and an earlier
  // reply no longer stands: a reply after an error is the first word of the
  // child's recovery, so it goes out in full, never as a note pointing back to a
  // reply from before the failure. (Rate-limit and resume notices are not
  // replies; the lookup passes over them, so the earlier reply still stands.)
  if (delivered.kind === "child-error") return false;
  if (delivered.fullMessageChars === undefined) return delivered.fullMessage.trim() === reply;
  return delivered.fullMessageSha256 === fullMessageDigest(reply);
}

/** A heartbeat's turn that found nothing (it replied `NO_CHANGE`): the reply stays in the child's own chat. */
function isQuietHeartbeatTurn(childSession: Session, result: string | null | undefined): boolean {
  if (!isNoChangeReply(result)) return false;
  return isHeartbeatTurn(getSession(childSession.id) ?? childSession);
}

function hasMeaningfulReply(result: string | null | undefined): boolean {
  return Boolean(result?.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim());
}

/** Trim to a word boundary for a tidy human-facing preview. */
function _clean(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  const cut = oneLine.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + "…";
}

export { notifyOperatorChannel } from "./operator-notification.js";

async function _sendRaw(
  parentSessionId: string,
  message: string,
  displayMessage?: string,
  structured?: { meta?: JsonObject; block?: ChatBlockEnvelope; callbackDeliveryId?: string },
): Promise<void> {
  const gateway = internalGatewayConnection();

  const response = await fetch(`${gateway.baseUrl}/api/sessions/${parentSessionId}/message`, {
    method: "POST",
    headers: internalGatewayHeaders(gateway, structured?.callbackDeliveryId),
    body: JSON.stringify({
      message,
      role: "notification",
      ...(displayMessage ? { displayMessage } : {}),
      ...(structured?.meta ? { meta: structured.meta } : {}),
      ...(structured?.block ? { block: structured.block } : {}),
      ...(structured?.callbackDeliveryId ? { callbackDeliveryId: structured.callbackDeliveryId } : {}),
    }),
  });
  if (!response.ok) throw new Error(`parent notification failed (${response.status})`);
}

type SessionDeliveryAttemptResult = "accepted" | "scheduled" | "deferred";

export async function deliverClaimedSessionDelivery(deliveryId: string): Promise<SessionDeliveryAttemptResult> {
  const delivery = getSessionDelivery(deliveryId);
  if (!delivery) return "deferred";
  const attempt = claimSessionDeliveryAttempt(deliveryId, Date.now(), CALLBACK_DELIVERY_ATTEMPT_LEASE_MS);
  if (!attempt) {
    armCallbackRetrySweep();
    return getSessionDelivery(deliveryId)?.status === "accepted" ? "accepted" : "deferred";
  }
  try {
    await _sendRaw(attempt.targetSessionId, attempt.payload.message, attempt.payload.displayMessage, {
      meta: attempt.payload.meta,
      block: attempt.payload.block,
      callbackDeliveryId: attempt.id,
    });
    const settled = getSessionDelivery(attempt.id)?.status;
    if (settled === "pending") armCallbackRetrySweep();
    else if (settled === "accepted") releaseChildWatchAfterCompletion(attempt);
    return "accepted";
  } catch (error) {
    if (getSessionDelivery(attempt.id)?.status === "accepted") {
      releaseChildWatchAfterCompletion(attempt);
      return "accepted";
    }
    const diagnostic = error instanceof Error ? error.message : String(error);
    if (getSessionDelivery(attempt.id)?.status === "dead_letter") {
      // The target refused it for good (it was stopped, or detached from the source) and dead-lettered it with the reason.
      // A detached update is routine, not a warning.
      const reason = getSessionDelivery(attempt.id)?.lastError;
      const detached = reason === DETACHED_DELIVERY_REASON || reason === TODO_DETACHED_DELIVERY_REASON;
      (detached ? logger.debug : logger.warn)(`[callbacks] Delivery ${attempt.id} refused by session ${attempt.targetSessionId}: ${diagnostic}`);
      return "scheduled";
    }
    const delayIndex = Math.min(attempt.attemptCount - 1, CALLBACK_DELIVERY_RETRY_DELAYS_MS.length - 1);
    const failed = recordSessionDeliveryFailure(attempt.id, diagnostic, {
      now: Date.now(),
      nextAttemptAt: Date.now() + CALLBACK_DELIVERY_RETRY_DELAYS_MS[Math.max(0, delayIndex)],
      maxAttempts: CALLBACK_DELIVERY_MAX_ATTEMPTS,
    });
    if (failed?.status === "pending") {
      armCallbackRetrySweep();
      logger.warn(`[callbacks] Delivery ${attempt.id} failed; retry ${attempt.attemptCount + 1} scheduled: ${diagnostic}`);
      return "scheduled";
    }
    // No later wake answers for the job either.
    if (attempt.deliveryKind === RESTART_RESUME_DELIVERY_KIND) endCronAnswer(attempt.targetSessionId);
    logger.error(`[callbacks] Delivery ${attempt.id} exhausted after ${attempt.attemptCount} attempts: ${diagnostic}`);
    return "scheduled";
  }
}

/** A child's completion reached its parent: if that was the last open child, the parent's child-watch has nothing left to watch. */
function releaseChildWatchAfterCompletion(delivery: { targetSessionId: string; deliveryKind: string }): void {
  if (delivery.deliveryKind === "parent-completion") releaseChildWatchIfSettled(delivery.targetSessionId);
}

function armCallbackRetrySweep(): void {
  const pending = listPendingSessionDeliveries();
  if (callbackRetryTimer) {
    clearTimeout(callbackRetryTimer);
    callbackRetryTimer = undefined;
  }
  if (pending.length === 0) return;
  const now = Date.now();
  const nextAt = Math.min(...pending.map((delivery) => delivery.nextAttemptAt ?? now));
  callbackRetryTimer = setTimeout(() => {
    callbackRetryTimer = undefined;
    void recoverPendingSessionDeliveries().catch((error) => {
      logger.error(`[callbacks] Live retry sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      armCallbackRetrySweep();
    });
  }, Math.max(0, nextAt - now));
  callbackRetryTimer.unref?.();
}

export function __resetCallbackRetrySweepForTest(): void {
  __resetHeldRepliesForTest();
  if (callbackRetryTimer) clearTimeout(callbackRetryTimer);
  callbackRetryTimer = undefined;
  callbackRetrySweepRunning = undefined;
}
