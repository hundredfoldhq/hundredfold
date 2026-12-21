import type { Engine, Session } from "../shared/types.js";
import type { TurnPlan } from "./turn/types.js";

/**
 * The quick preset of a side session (research R11): a short system prompt and no tools, on an engine whose CLI can run
 * that way. Spawning marks the session; each of its turns is then planned without the platform context.
 */

export const QUICK_PRESET_META_KEY = "quickPreset";

export const QUICK_SYSTEM_PROMPT = "You answer one request made by an app. You have no tools. Reply with the answer only, as plain text.";

export function isQuickSession(session: Pick<Session, "transportMeta">): boolean {
  return session.transportMeta?.[QUICK_PRESET_META_KEY] === true;
}

/** The plan of a quick session's turn; any other session's is returned as it is, as is a turn moved to an engine that
 *  cannot drop its tools. */
export function quickPlan(session: Session, engine: Engine, plan: TurnPlan): TurnPlan {
  if (!isQuickSession(session) || !engine.supportsQuick) return plan;
  return {
    ...plan,
    quick: true,
    mcpConfigPath: undefined,
    resolvedMcp: undefined,
    boardReminder: undefined,
    prepareContext: () => ({ fingerprint: "", refresh: undefined, systemPrompt: QUICK_SYSTEM_PROMPT }),
  };
}
