import { logger } from "../../shared/logger.js";
import { insertMessage } from "../registry.js";
import { notifyOperatorChannel } from "../operator-notification.js";
import { closeHold } from "./held-sessions.js";
import { writeGate } from "./version-gate.js";

/**
 * A request or a permission list that was not the session's: the hold failed, on this engine and version.
 *
 *   loose   the chat is closed for good, its person is told it was stopped, and the owners are told that the hold
 *           failed, on which engine and version, and nothing of what was said. The version stops running held turns.
 *   missing only the gateway's tools did not arrive, or opencode had not loaded the agent yet: an engine that is slow, not
 *           one that is loose. The message is tried again, and after that its person is told to try later. Nothing closes.
 */

export interface HeldViolation {
  kind: "missing" | "loose";
  /** Names what was found, never what was said. */
  reason: string;
  engine: string;
  version?: string;
}

export const CHAT_STOPPED = "This chat was stopped. Start a new one.";
export const TRY_LATER = "The assistant could not start this turn. Try again later.";

export function ownersAreTold(violation: HeldViolation): string {
  return `A held chat was stopped: the hold failed on ${violation.engine} ${violation.version ?? "(version unknown)"}: ${violation.reason}.`;
}

/** Closes the chat, tells its person and the owners, and stops the version. */
export function closeHeldChat(sessionId: string, violation: HeldViolation, notify: (message: string) => void = (message) => notifyOperatorChannel(message)): void {
  closeHold(sessionId, violation.reason);
  try {
    insertMessage(sessionId, "notification", CHAT_STOPPED, undefined, undefined, undefined, { kind: "held-stopped" });
  } catch (err) {
    logger.warn(`Held session ${sessionId}: could not tell its person that the chat was stopped: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (violation.version) writeGate(violation.engine, violation.version, "failed", violation.reason);
  notify(ownersAreTold(violation));
  logger.warn(`Held session ${sessionId} closed: ${violation.reason} (${violation.engine} ${violation.version ?? "?"})`);
}
