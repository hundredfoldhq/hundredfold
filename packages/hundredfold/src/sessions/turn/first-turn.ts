import { getEngineSessionRef, getSession, updateSession, type UpdateSessionFields } from "../registry.js";
import { TOOLS_NOT_ATTACHED } from "../held/handover.js";
import { SESSION_RESET_INTERRUPTION_REASON } from "../interruption-reasons.js";
import { LOST_CONVERSATION_META_KEY, UNHEARD_CONVERSATION_META_KEY } from "../sync-markers.js";
import { owesCatchUp } from "./preflight.js";
import type { EngineResult, Session } from "../../shared/types.js";
import type { TurnVerdict } from "./settle.js";
import type { TurnRun } from "./types.js";

/**
 * What a turn that began a conversation leaves behind when it ended before the engine answered. Called once the turn
 * has settled, so what the session will resume is known. A reset asked for a clean start, so it leaves nothing.
 */
export function settleFirstTurn(run: TurnRun, verdict: TurnVerdict, result: EngineResult): void {
  const live = getSession(run.input.session.id);
  if (!live || live.engine !== run.plan.engineName) return;
  const cutOffUnread = verdict.quietPreempted && !verdict.enginePromptRead && !wasReset(live, result);
  noteUnheard(run, live, cutOffUnread);
  if (!verdict.superseded && (cutOffUnread || result.error === TOOLS_NOT_ATTACHED)) oweTheSession(run, live);
}

/**
 * Nothing was heard from the engine: should the conversation turn out not to exist, nothing was lost with it. A turn
 * that resumed the conversation and was cut off unread as well leaves that as it was; any other turn was heard.
 */
function noteUnheard(run: TurnRun, live: Session, cutOffUnread: boolean): void {
  const before = live.transportMeta?.[UNHEARD_CONVERSATION_META_KEY] === live.engine;
  const unheard = cutOffUnread && (!run.plan.resumeSessionId || before);
  if (unheard !== before) writeMarker(live.id, UNHEARD_CONVERSATION_META_KEY, unheard ? live.engine : undefined);
}

/**
 * The message was never read and there is nothing to resume: the next turn starts a conversation of its own, and must
 * know what was said, so it is marked as owed the session so far. Nobody asks for a stopped message to be answered, so
 * it is not carried as one to respond to; a message cut off by a newer one carries itself (`unseenInterruptedPrompts`).
 */
function oweTheSession(run: TurnRun, live: Session): void {
  if (run.plan.resumeSessionId || getEngineSessionRef(live, live.engine).id || owesCatchUp(live, live.engine)) return;
  writeMarker(live.id, LOST_CONVERSATION_META_KEY, live.engine);
}

/** Set one key of the row's meta as it is now, or remove it. */
function writeMarker(sessionId: string, key: string, engine: string | undefined): void {
  const meta = { ...getSession(sessionId)?.transportMeta } as Record<string, unknown>;
  if (engine) meta[key] = engine;
  else delete meta[key];
  updateSession(sessionId, { transportMeta: meta as UpdateSessionFields["transportMeta"] });
}

/** The reset may be read from the row, for an engine that reports its end in words of its own. */
function wasReset(live: Session, result: EngineResult): boolean {
  return result.error === SESSION_RESET_INTERRUPTION_REASON || live.lastError === SESSION_RESET_INTERRUPTION_REASON;
}
