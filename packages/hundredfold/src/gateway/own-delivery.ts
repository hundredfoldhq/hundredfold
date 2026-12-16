import { getSessionDelivery } from "../sessions/registry.js";

/** The header a send of the gateway's own carries: the id of the delivery it is making. */
export const DELIVERY_ID_HEADER = "x-hundredfold-delivery";

/**
 * Whether this request is the gateway making a delivery it claimed into exactly this chat. The ledger is asked, never the
 * request: the delivery must exist, be addressed to this very session, still be pending, and hold a lease on an attempt that
 * is in flight now (the lease is what `claimSessionDeliveryAttempt` takes before the gateway sends). One already accepted,
 * given up on, or addressed to another chat is not enough, and neither is the gateway's token without one (call C78).
 */
export function claimedDeliveryInto(headers: Record<string, string | string[] | undefined>, sessionId: string, now = Date.now()): boolean {
  const given = headers[DELIVERY_ID_HEADER];
  const delivery = typeof given === "string" && given ? getSessionDelivery(given) : undefined;
  return !!delivery
    && delivery.targetSessionId === sessionId
    && delivery.status === "pending"
    && delivery.attemptCount > 0
    && delivery.nextAttemptAt !== null
    && delivery.nextAttemptAt > now;
}
