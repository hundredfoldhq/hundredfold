import { createHash } from "node:crypto";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { SessionDeliveryPayload } from "../shared/types.js";
import { claimSessionDelivery, getSession } from "../sessions/registry.js";
import { LATERAL_STALL_DELIVERY_KIND } from "../sessions/lateral-notice-staleness.js";
import { deliverClaimedSessionDelivery } from "../sessions/callbacks.js";
import { isStoppedByUser } from "../sessions/stopped-marker.js";
import { parseLateralSendKey } from "../sessions/queued-send-supersede.js";
import type { QueueItem } from "../sessions/queue-item-registry.js";
import { relayedWords } from "./session-comm-guards.js";

/**
 * The agent-to-agent messages a stop dropped. A stop keeps nothing parked, so whoever sent one is told:
 * the session that asked for the stop in its own answer, any other by a notice.
 */

/** A dropped message, as given back to the one who wrote it. */
export interface DroppedSend {
  id: string;
  message: string;
}

const PREVIEW_CHARS = 200;

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS)}…` : line;
}

/** The withdrawn rows that are agent-to-agent sends, by the session that sent them. */
function bySender(withdrawn: QueueItem[]): Map<string, DroppedSend[]> {
  const keyOf = initDb().prepare("SELECT dedupe_key FROM queue_items WHERE id = ?").pluck();
  const senders = new Map<string, DroppedSend[]>();
  for (const item of withdrawn) {
    const sender = parseLateralSendKey(String(keyOf.get(item.id) ?? ""))?.callerSessionId;
    if (!sender) continue;
    senders.set(sender, [...(senders.get(sender) ?? []), { id: item.id, message: relayedWords(item.prompt) }]);
  }
  return senders;
}

function droppedPayload(targetSessionId: string, sends: DroppedSend[]): SessionDeliveryPayload {
  const one = sends.length === 1;
  const ids = sends.map((send) => send.id);
  const listed = sends.map((send) => `- ${send.id}: ${preview(send.message)}`).join("\n");
  return {
    message: `${one ? "A message" : `${sends.length} messages`} you sent to session ${targetSessionId} ${one ? "was" : "were"} dropped unrun `
      + `when that session was stopped, and will not be delivered:\n${listed}\nSend again if still needed, once the session has been started again.`,
    displayMessage: `${one ? "A message" : `${sends.length} messages`} to ${targetSessionId.slice(0, 8)} dropped by a stop`,
    // Nothing named as waiting: the notice stays news however late it runs (lateral-notice-staleness.ts).
    meta: { kind: LATERAL_STALL_DELIVERY_KIND, targetSessionId, queueItemIds: ids, waitingQueueItemIds: [], state: "dropped" },
  };
}

function tellSender(senderId: string, targetSessionId: string, sends: DroppedSend[]): void {
  const sender = getSession(senderId);
  // A sender stopped on purpose would refuse the notice.
  if (!sender || isStoppedByUser(sender)) return;
  const { delivery, claimed } = claimSessionDelivery({
    targetSessionId: senderId,
    sourceKind: "session",
    sourceId: targetSessionId,
    sourceAttempt: `dropped:${createHash("sha256").update(sends.map((send) => send.id).join(",")).digest("hex").slice(0, 16)}`,
    sourceOutcome: "stalled",
    sourceVersion: 1,
    deliveryKind: LATERAL_STALL_DELIVERY_KIND,
    payload: droppedPayload(targetSessionId, sends),
  });
  if (!claimed) return;
  deliverClaimedSessionDelivery(delivery.id).catch((error) => {
    logger.warn(`Notice of dropped messages ${delivery.id} to session ${senderId} failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * Account for the rows a stop of `targetSessionId` withdrew. Returns those `stoppedBy` sent itself, to go in
 * the stop's answer; every other sender gets a notice. Never fails the stop.
 */
export function reportDroppedSends(targetSessionId: string, withdrawn: QueueItem[], stoppedBy?: string): DroppedSend[] {
  try {
    const senders = bySender(withdrawn);
    const own = (stoppedBy ? senders.get(stoppedBy) : undefined) ?? [];
    for (const [senderId, sends] of senders) {
      if (senderId !== stoppedBy) tellSender(senderId, targetSessionId, sends);
    }
    return own;
  } catch (error) {
    logger.warn(`Could not report the messages a stop of ${targetSessionId} dropped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
