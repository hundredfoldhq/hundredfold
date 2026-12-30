import { addressedSessionKey, labelLine } from "../connectors/shared/address.js";
import { recordMarks } from "../calendar/privacy/marks.js";
import { orgRegistry } from "../gateway/org-registry.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { IncomingMessage, Target } from "../shared/types.js";

/** What of a session says whose its messages into a chat are. */
export interface Speaking {
  /** Null: there is none, and what is said is the gateway's own. */
  id: string | null;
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
  const { id, employee, sourceRef, source } = session;
  if (!employee) return;
  const addressed = !!sourceRef?.endsWith(addressedSessionKey("", employee));
  if (!addressed && source !== "cron") return;
  target.sentBy = { employee, session: id };
  if (addressed) target.label = labelLine(displayName || orgRegistry().get(employee)?.displayName || "") || employee;
}

/**
 * The message with the words it replies to ahead of its own, for the session that gets it. That is a hand-over like one chat
 * messaging another: the session is marked with the private boards those words carry first, and is not given them if it cannot be.
 */
export function withQuote(msg: IncomingMessage, sessionId: string): IncomingMessage {
  if (!msg.quote) return msg;
  try {
    recordMarks(initDb(), sessionId, msg.quote.boards);
  } catch (err) {
    logger.warn(`Left out what a message replies to, as session ${sessionId} could not be marked with its private boards: ${err instanceof Error ? err.message : err}`);
    return msg;
  }
  return { ...msg, text: msg.quote.text + msg.text };
}
