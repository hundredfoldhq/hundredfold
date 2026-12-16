import { getSessionDelivery } from "../sessions/registry.js";

/** The header a send of the gateway's own carries: the id of the delivery it is making. */
export const DELIVERY_ID_HEADER = "x-hundredfold-delivery";

/**
 * Whether this request is the gateway making a delivery it claimed into exactly this chat. The ledger is asked, never the
 * request: the delivery must exist, be addressed to this very session, still be pending, and hold a lease that has not run
 * out (the lease is what `claimSessionDeliveryAttempt` takes before the gateway sends; a delivery waiting for its retry
 * has a future `nextAttemptAt` too, so it passes as well). One already accepted, given up on, or addressed to another chat
 * is not enough, and neither is the gateway's token without one (call C78).
 *
 * This says only that the id names such a delivery. That the request carries *that delivery's message* is the message
 * route's to enforce: it takes the text from the ledger when the body names the same id, and refuses a body that does not
 * (`deliveryIdOf`), so the id cannot be used to send other words.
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

/** The delivery id a request names in its header, or "" when it names none. */
export function deliveryIdOf(headers: Record<string, string | string[] | undefined>): string {
  const given = headers[DELIVERY_ID_HEADER];
  return typeof given === "string" ? given : "";
}
