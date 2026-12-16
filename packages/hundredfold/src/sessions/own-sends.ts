import crypto from "node:crypto";

/**
 * The gateway's own sends into a chat: a delivery it claimed (a child's reply, a Todo's mention), the compaction turn, and the like.
 * They reach the message route over the gateway's own connection, which holds only the operator's slots, so the private-board
 * gate could not tell them from the operator typing into a chat the operator may not read (a second owner's employee, or an
 * ordinary employee on a board the operator is not on). A send that the gateway itself is making names its target chat with a
 * short-lived token made in this process and told to nobody else, so the gate lets exactly that send into exactly that chat, and
 * the gateway's token as a whole is exempt from nothing (call C78).
 */

export const OWN_SEND_HEADER = "x-hundredfold-own-send";

const LIFE_MS = 60_000;
const live = new Map<string, { sessionId: string; until: number }>();

/** The header that makes one send into `sessionId` the gateway's own. */
export function ownSendHeader(sessionId: string): Record<string, string> {
  const now = Date.now();
  for (const [token, made] of live) if (made.until < now) live.delete(token);
  const token = crypto.randomBytes(24).toString("hex");
  live.set(token, { sessionId, until: now + LIFE_MS });
  return { [OWN_SEND_HEADER]: token };
}

/** Whether this request carries a token made for a send into `sessionId` and not yet out of date. */
export function isOwnSend(headers: Record<string, string | string[] | undefined>, sessionId: string): boolean {
  const given = headers[OWN_SEND_HEADER];
  const made = typeof given === "string" ? live.get(given) : undefined;
  return made !== undefined && made.sessionId === sessionId && made.until >= Date.now();
}
