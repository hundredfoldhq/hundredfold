/**
 * A spoken message reaches a session the way a typed one does (FR-004): the
 * same durable claim, queue row and dispatch as `POST /api/sessions/:id/message`
 * for a user message, built from the same pieces rather than called over HTTP.
 * The one difference is who decides whether a running turn is cut: here the
 * barge-in policy has already decided, and this module only refuses to carry
 * out a kill the invariant forbids.
 */
import type { ApiContext } from "../gateway/api.js";
import { dispatchWebSessionRun } from "../gateway/web-session-dispatch.js";
import { sessionCommGuards } from "../gateway/session-comm-guards.js";
import { endStopOnDeliberateSend } from "../gateway/session-stop.js";
import { maybeRevertEngineOverride } from "../sessions/manager.js";
import { claimIncomingTurn } from "../sessions/incoming-turn.js";
import { clearDelegationCompletionContract } from "../sessions/delegation-completion-contract.js";
import { compactionInFlight } from "../sessions/compaction-in-flight.js";
import { USER_MESSAGE_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { enqueueQueueItem } from "../sessions/queue-item-registry.js";
import { mergePendingQueueItems } from "../sessions/queue-merge.js";
import { getSession, updateSession } from "../sessions/registry.js";
import { recordWriters } from "../calendar/privacy/people-writes.js";
import { initDb } from "../shared/db.js";
import { chatStandingRefusal } from "../gateway/own-delivery.js";
import { registerSteeredDelivery, steerInFlight } from "../sessions/steered-deliveries.js";
import { supersedeRunningTurn } from "../sessions/turn/superseded.js";
import { isCompactCommand } from "../shared/skill-commands.js";
import { isInterruptibleEngine, isSteerableEngine, type Engine, type Session } from "../shared/types.js";
import { isTerminalSession, TERMINAL_REFUSES_MESSAGES } from "../terminals/session.js";
import { foregroundWorkOf } from "./barge-in-policy.js";
import { withVoiceEnvelope } from "./envelope.js";
import type { VoiceDelivery, VoiceDeliveryMode, VoiceDeliveryResult, VoiceHubDeps } from "./hub-types.js";
import { incomingKindOf, recordMessageEvent } from "../sessions/message-events.js";

/** Whether a turn is running in the session now, as the message route reads it. */
export function turnRunningFor(session: Pick<Session, "status">, engine: Engine, sessionId: string): boolean {
  if (session.status !== "running" || !isInterruptibleEngine(engine)) return false;
  return "isTurnRunning" in engine ? (engine as { isTurnRunning(id: string): boolean }).isTurnRunning(sessionId) : engine.isAlive(sessionId);
}

/**
 * Whether something said earlier still waits for a turn of its own: queued because the running turn could not take it
 * then, or handed to it and given back. One still being handed over is ahead of anything handed over after it.
 */
export function speechWaiting(sessionId: string): boolean {
  const session = getSession(sessionId);
  if (!session) return false;
  const rows = initDb().prepare(
    "SELECT q.id FROM queue_items q JOIN messages m ON m.id = q.message_id"
    + " WHERE q.session_key = ? AND q.status = 'pending' AND q.session_id = ? AND json_extract(m.meta, '$.voice') IS NOT NULL",
  ).all(session.sessionKey || session.sourceRef || session.id, session.id) as Array<{ id: string }>;
  return rows.some((row) => steerInFlight(row.id) === undefined);
}

/**
 * Steering needs an engine that can take the input now, and nothing compacting. Nor may it take the words ahead of
 * earlier ones still waiting.
 */
function steerMode(session: Session, engine: Engine, delivery: VoiceDelivery): VoiceDeliveryMode {
  const compacting = compactionInFlight(session.id) || isCompactCommand(delivery.text);
  const able = isSteerableEngine(engine) && !compacting && engine.canSteer(session.id);
  return able && !speechWaiting(session.id) ? "steer" : "queue";
}

/**
 * A turn is cut only when nothing long runs in it, nothing is compacting, the message is no command and the
 * queue is not paused: the same guards a typed "send now" has, and the invariant on top of them.
 */
function interruptMode(context: ApiContext, session: Session, engine: Engine, delivery: VoiceDelivery): VoiceDeliveryMode {
  if (!isInterruptibleEngine(engine) || !turnRunningFor(session, engine, session.id)) return "queue";
  if (foregroundWorkOf(engine, session.id) !== null) return "queue";
  const key = session.sessionKey || session.sourceRef || session.id;
  const blocked = compactionInFlight(session.id) || isCompactCommand(delivery.text) || context.sessionManager.getQueue().isPaused(key);
  return blocked ? "queue" : "interrupt";
}

/** The mode actually carried out; anything the guards refuse waits its turn. */
function effectiveMode(context: ApiContext, session: Session, engine: Engine, delivery: VoiceDelivery): VoiceDeliveryMode {
  if (delivery.mode === "steer") return steerMode(session, engine, delivery);
  return delivery.mode === "interrupt" ? interruptMode(context, session, engine, delivery) : "queue";
}

/** What a typed message does to the session's status before it runs. */
function readyForMessage(session: Session): Session {
  if (session.status === "waiting") {
    // A new message on a limit-paused session is an explicit "retry now".
    updateSession(session.id, { status: "idle", lastActivity: new Date().toISOString(), lastError: null });
  } else if (session.status === "interrupted") {
    updateSession(session.id, { status: "running", lastActivity: new Date().toISOString(), lastError: null });
  }
  return getSession(session.id) ?? session;
}

/** The session and engine a message is for, set up as a typed message would find them. */
function sessionFor(context: ApiContext, delivery: VoiceDelivery): { session: Session; engine: Engine } {
  const found = getSession(delivery.sessionId);
  if (!found) throw new Error(`session ${delivery.sessionId} not found`);
  if (isTerminalSession(found)) throw new Error(TERMINAL_REFUSES_MESSAGES);
  const session = maybeRevertEngineOverride(found, undefined, context.getConfig());
  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine) throw new Error(`engine ${session.engine} is not available`);
  // A genuine message from the operator is a fresh start, not hop N of a relay.
  sessionCommGuards.clearInboundHop(session.id);
  return { session: clearDelegationCompletionContract(session), engine };
}

/** The message and its queue row, accepted together; the id of the message. */
function acceptMessage(session: Session, delivery: VoiceDelivery, mode: VoiceDeliveryMode): { messageId: string; queueItemId: string } {
  const sessionKey = session.sessionKey || session.sourceRef || session.id;
  const claim = claimIncomingTurn({
    sessionId: session.id, sessionKey, prompt: delivery.text, isNotification: false, role: "user",
    content: delivery.text, meta: delivery.meta,
  });
  if (!claim.messageId) throw new Error("the message could not be recorded");
  if (!claim.deduplicated) recordMessageEvent(session.id, incomingKindOf("user", undefined, "operator"));
  endStopOnDeliberateSend(session);
  const queueItemId = enqueueQueueItem(session.id, sessionKey, delivery.text, {
    messageId: claim.messageId,
    dispatch: { attachments: [], speechDerived: false, typed: delivery.operator, ...(delivery.envelope ? { voiceEnvelope: delivery.envelope } : {}) },
  });
  if (mode === "interrupt") mergePendingQueueItems(sessionKey, queueItemId);
  return { messageId: claim.messageId, queueItemId };
}

export async function deliverVoiceMessage(context: ApiContext, delivery: VoiceDelivery): Promise<VoiceDeliveryResult> {
  const { session: found, engine } = sessionFor(context, delivery);
  // What a person says into a chat is not on the delivery ledger, so the chat's standing is judged here as the ledger's are.
  const unstarted = chatStandingRefusal(found);
  if (unstarted) throw new Error(unstarted);
  // The person speaking is behind the chat from now on (call C85).
  recordWriters(initDb(), found.id, delivery.behind);
  const mode = effectiveMode(context, found, engine, delivery);
  const sessionKey = found.sessionKey || found.sourceRef || found.id;
  if (mode === "interrupt") supersedeRunningTurn(found);
  const { messageId, queueItemId } = acceptMessage(found, delivery, mode);
  // Nothing more at a shutdown: the pending row is run by the next boot, and the session stays as it was marked.
  if (delivery.afterRestart) return { messageId };
  const session = readyForMessage(found);
  if (mode === "interrupt" && isInterruptibleEngine(engine)) {
    engine.kill(session.id, USER_MESSAGE_INTERRUPTION_REASON);
    context.emit("session:interrupted", { sessionId: session.id, reason: "new message" });
  }
  context.sessionManager.getQueue().clearCancelled(sessionKey);
  context.emit("queue:updated", { sessionId: session.id, sessionKey });

  const enginePrompt = withVoiceEnvelope(delivery.text, delivery.envelope);
  if (mode === "steer" && isSteerableEngine(engine)) {
    registerSteeredDelivery(queueItemId, Promise.resolve().then(() => engine.steer(session.id, enginePrompt)));
  }
  dispatchWebSessionRun(session, enginePrompt, engine, context, { queueItemId, operatorTurn: delivery.operator, userTurn: true });
  return { messageId };
}

/** The hub's `deliver` port, bound to the gateway's context. */
export function voiceDeliveryFor(context: ApiContext): VoiceHubDeps["deliver"] {
  return (delivery) => deliverVoiceMessage(context, delivery);
}
