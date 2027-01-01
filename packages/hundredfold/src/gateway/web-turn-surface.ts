import type { Connector, HundredfoldConfig, JsonObject, StreamDelta } from "../shared/types.js";
import type { GatewayEmit, GatewayEventMap } from "../shared/gateway-events.js";
import type { CompactionStats } from "../shared/compaction-stats.js";
import { logger } from "../shared/logger.js";
import { getSession, insertMessage } from "../sessions/registry.js";
import type { TurnReceipt, TurnSurface } from "../sessions/turn/types.js";
import { redactToolDelta } from "../shared/tool-detail.js";
import { deliverConnectorReply, deliverCronAnswer } from "./connector-reply.js";
import { LEGACY_PORTAL_NAME } from "../shared/brand.js";

export interface WebTurnSurfaceOptions {
  sessionId: string;
  emit: GatewayEmit;
  connectors: Map<string, Connector>;
  getConfig: () => HundredfoldConfig;
  /** The turn is a scheduled job's fire, run again: its answer goes where the job delivers. */
  cronFire?: boolean;
  /** Takes the answer instead of sending it on, for a turn whose end decides where it goes. */
  holdAnswer?: (text: string) => void;
}

/**
 * Keep a notice in the transcript and show it live, not only on the next
 * reload: a notice can be all a turn shows (a `/compact` confirmation, or the
 * reason one was declined).
 */
function recordNotice(sessionId: string, emit: GatewayEmit, text: string, meta?: JsonObject): void {
  insertMessage(sessionId, "notification", text, undefined, undefined, undefined, meta);
  try {
    emit("session:notification", { sessionId, message: text, ...(meta ? { meta } : {}) });
  } catch (err) {
    logger.warn(`Failed to emit notice for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Tell the live chat a compaction was confirmed, with whichever sizes the engine gave. */
function emitCompacted(emit: GatewayEmit, sessionId: string, stats: CompactionStats): void {
  try {
    emit("session:compacted", {
      sessionId,
      ...(stats.preTokens !== undefined ? { preTokens: stats.preTokens } : {}),
      ...(stats.postTokens !== undefined ? { postTokens: stats.postTokens } : {}),
    });
  } catch (err) {
    logger.warn(`Failed to emit compaction for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** One stream delta as the live view receives it. */
function deltaPayload(sessionId: string, delta: StreamDelta): GatewayEventMap["session:delta"] {
  return {
    sessionId,
    type: delta.type,
    content: delta.content,
    toolName: delta.toolName,
    toolId: delta.toolId,
    activityReceiptId: delta.activityReceiptId,
    agentId: delta.agentId,
    input: delta.input,
    ...(delta.toolDetail ? { toolDetail: delta.toolDetail } : {}),
    ...(delta.sidechain ? { sidechain: true } : {}),
    block: delta.block,
    streamBlock: delta.streamBlock,
    offset: delta.offset,
  };
}

/**
 * Carry a turn over the dashboard: stream deltas to the live view, keep
 * lifecycle prose in the transcript, and relay the answer onward to a chat
 * channel when the session originally came from one.
 */
export function createWebTurnSurface(options: WebTurnSurfaceOptions): TurnSurface {
  const { sessionId, emit } = options;
  return {
    async started() {
      // `session:started` is emitted at dispatch, before the queue slot opens,
      // so the dashboard shows a spinner while the turn is still queued.
    },
    delta(delta: StreamDelta) {
      try {
        emit("session:delta", deltaPayload(sessionId, redactToolDelta(delta)));
      } catch (err) {
        logger.warn(`Failed to emit stream delta for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    compacted: (stats) => emitCompacted(emit, sessionId, stats),
    async notice(text: string, meta?: JsonObject) {
      recordNotice(sessionId, emit, text, meta);
    },
    async reply(text: string) {
      if (options.holdAnswer) return options.holdAnswer(text);
      const session = getSession(sessionId);
      if (!session) return;
      await (options.cronFire ? deliverCronAnswer : deliverConnectorReply)(session, text, options.connectors);
    },
    async waiting() {
      // The dashboard reads the waiting state off the session row directly. A screen that follows the socket and does not poll
      // (a board member's) is told it changed: a retry that fails again puts the row back to `waiting` after the last frame it was sent.
      emit("session:updated", { sessionId });
    },
    async settled(receipt: TurnReceipt) {
      emit("session:completed", {
        sessionId,
        employee: receipt.session.employee || options.getConfig().portal?.portalName || LEGACY_PORTAL_NAME,
        title: receipt.session.title,
        result: receipt.result,
        error: receipt.error,
        cost: receipt.cost,
        durationMs: receipt.durationMs,
      });
    },
  };
}
