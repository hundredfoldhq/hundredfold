import { randomUUID } from "node:crypto";
import { UNKNOWN_BEHIND } from "../calendar/privacy/session-people.js";
import { CALLBACK_REPLY_MAX_CHARS, deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { claimSessionDelivery, getSession, getSessionDelivery } from "../sessions/registry.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { isTerminalSession } from "../terminals/session.js";

/** `ctx.sessions.message` (contract §6): through the gateway's durable delivery, as a callback is. */

export interface MessageResult {
  delivered: boolean;
  reason?: "ended" | "not-found";
}

const PREVIEW_CHARS = 200;

function textOf(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new TypeError("a message must be some text");
  if (text.length > CALLBACK_REPLY_MAX_CHARS) throw new TypeError(`a message is at most ${CALLBACK_REPLY_MAX_CHARS} characters`);
  return text;
}

export async function messageSession(appId: string, sessionId: unknown, text: unknown): Promise<MessageResult> {
  const message = textOf(text);
  const session = typeof sessionId === "string" ? getSession(sessionId) : undefined;
  if (!session) return { delivered: false, reason: "not-found" };
  // Stopped, or a terminal: nothing sent to it would ever be read.
  if (isTerminalSession(session) || isStoppedByUser(session)) return { delivered: false, reason: "ended" };
  const preview = message.length > PREVIEW_CHARS ? `${message.slice(0, PREVIEW_CHARS)}…` : message;
  const { delivery } = claimSessionDelivery({
    targetSessionId: session.id,
    // The ledger's kinds are fixed by its table; this one has no other writer, and none of the others' rules.
    sourceKind: "workflow-run",
    sourceId: appId,
    sourceAttempt: randomUUID(),
    sourceOutcome: "message",
    sourceVersion: 1,
    deliveryKind: "app-message",
    // An app is nobody the gateway can name, so it is judged as anybody.
    behind: UNKNOWN_BEHIND,
    payload: { message, displayMessage: `📦 ${appId}: ${preview}`, meta: { kind: "app-message", appId } },
  });
  await deliverClaimedSessionDelivery(delivery.id);
  // Still pending is delivered: the ledger retries it until the session has it.
  return getSessionDelivery(delivery.id)?.status === "dead_letter" ? { delivered: false, reason: "ended" } : { delivered: true };
}
