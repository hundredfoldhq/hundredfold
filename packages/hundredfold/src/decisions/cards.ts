import { logger } from "../shared/logger.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { ChatBlockEnvelope, JsonObject } from "../shared/types.js";
import { applyBlockEnvelope, getSession } from "../sessions/registry.js";
import { decisionBlockFallback } from "./text.js";
import type { DecisionWire } from "./types.js";

/**
 * The decision card in the asker's chat: a `decision` block put when it is asked, patched when it
 * resolves. The block carries the operator's wire shape, since chat is the operator's surface.
 *
 * The block's version is the row's version, so a patch never loses to an earlier put and a replay
 * of an older state is ignored by the transcript's own version rule.
 */

let emitter: GatewayEmit | null = null;

/** The gateway registers its broadcast once at boot; without one (tests, a CLI run) a card is only persisted. */
export function setDecisionCardEmitter(next: GatewayEmit | null): void {
  emitter = next;
}

export function cardEnvelope(op: "put" | "patch", wire: DecisionWire, version: number): ChatBlockEnvelope {
  return {
    op,
    block: {
      id: wire.id,
      type: "decision",
      version,
      status: wire.state === "open" ? "waiting" : "done",
      title: wire.question.slice(0, 160),
      payload: wire as unknown as JsonObject,
    },
  };
}

/** Put or patch the card in the asker's chat, and tell open clients. Best effort: the decision is already durable. */
export function writeCard(op: "put" | "patch", wire: DecisionWire, version: number): void {
  // Only the operator's wire reaches here (the card is the operator's surface), so the key is there.
  const sessionId = wire.asker.sessionId ?? "";
  try {
    if (!sessionId || !getSession(sessionId)) return;
    const envelope = cardEnvelope(op, wire, version);
    const fallback = decisionBlockFallback(envelope.block.payload);
    applyBlockEnvelope(sessionId, envelope, fallback);
    emitter?.("session:delta", { sessionId, type: "block", content: fallback, block: envelope });
  } catch (error) {
    logger.warn(`decision ${wire.id}: the card could not be written to session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
