import { randomUUID } from "node:crypto";
import { NOTE_UNRECORDED, UNKNOWN_BEHIND } from "../calendar/privacy/session-people.js";
import { CALLBACK_REPLY_MAX_CHARS, deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { claimSessionDelivery, getSession, getSessionDelivery } from "../sessions/registry.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { isTerminalSession } from "../terminals/session.js";
import { frameAppMessage, type AppSender } from "./app-message-frame.js";

/** `ctx.sessions.message` (contract §6): through the gateway's durable delivery, as a callback is. It arrives as a
 *  notification, so it never starts a turn that counts as the operator's. */

/** The ledger's table fixes its source kinds and has none for apps. This one has no other writer and none of the others'
 *  rules, so app messages use it; the source id is the app's. */
const LEDGER_SOURCE_KIND = "workflow-run";

export interface MessageResult {
  delivered: boolean;
  reason?: "ended" | "not-found";
}

function textOf(text: unknown): string {
  if (typeof text !== "string" || !text.trim()) throw new TypeError("a message must be some text");
  if (text.length > CALLBACK_REPLY_MAX_CHARS) throw new TypeError(`a message is at most ${CALLBACK_REPLY_MAX_CHARS} characters`);
  return text;
}

export async function messageSession(app: AppSender, sessionId: unknown, text: unknown): Promise<MessageResult> {
  const message = textOf(text);
  const session = typeof sessionId === "string" ? getSession(sessionId) : undefined;
  if (!session) return { delivered: false, reason: "not-found" };
  // Stopped, or a terminal: nothing sent to it would ever be read.
  if (isTerminalSession(session) || isStoppedByUser(session)) return { delivered: false, reason: "ended" };
  const { delivery } = claimSessionDelivery({
    targetSessionId: session.id,
    sourceKind: LEDGER_SOURCE_KIND,
    sourceId: app.id,
    sourceAttempt: randomUUID(),
    sourceOutcome: "message",
    sourceVersion: 1,
    deliveryKind: "app-message",
    // An app is nobody the gateway can name, so it is judged as anybody.
    behind: UNKNOWN_BEHIND,
    noteBehind: NOTE_UNRECORDED,
    payload: frameAppMessage(app, message),
  });
  await deliverClaimedSessionDelivery(delivery.id);
  // Still pending is delivered: the ledger retries it until the session has it.
  return getSessionDelivery(delivery.id)?.status === "dead_letter" ? { delivered: false, reason: "ended" } : { delivered: true };
}
