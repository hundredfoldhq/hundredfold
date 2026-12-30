import { addressedSessionKey, labelLine } from "../connectors/shared/address.js";
import { orgRegistry } from "../gateway/org-registry.js";
import type { IncomingMessage, Target } from "../shared/types.js";

/** What of a session says whose its messages into a chat are. */
export interface Speaking {
  employee?: string | null;
  /** The chat it was opened for. Its key says so too, until `/new` keeps the session under another or it is duplicated. */
  sourceRef?: string;
  source: string;
}

/**
 * Mark an answer as its employee's, so that a reply to it goes back to them. An employee addressed in the chat also has
 * their name head it; a cron delivery is its own words and does not. A chat's own session is marked as nobody's, though it
 * may still carry the employee its connector was once bound to: a reply to it belongs in that session, not in another.
 */
export function markSender(target: Target, session: Speaking, displayName?: string): void {
  const { employee, sourceRef, source } = session;
  if (!employee) return;
  const addressed = !!sourceRef?.endsWith(addressedSessionKey("", employee));
  if (!addressed && source !== "cron") return;
  target.sentBy = employee;
  if (addressed) target.label = labelLine(displayName || orgRegistry().get(employee)?.displayName || "") || employee;
}

/** The message with the words it replies to ahead of its own. Applied after the chat is titled from what was written. */
export function withQuote(msg: IncomingMessage): IncomingMessage {
  return msg.quote ? { ...msg, text: msg.quote + msg.text } : msg;
}
