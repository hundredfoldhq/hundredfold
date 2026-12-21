import { appQuickRanPlain } from "../apps/side-session-hook.js";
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

/** Whether this turn of a quick session runs without tools. On an engine that cannot, it is a plain one, and its app's
 *  row is told. */
export function runsQuick(session: Session, engine: Engine, name: string): boolean {
  if (!isQuickSession(session)) return false;
  if (!engine.supportsQuick) appQuickRanPlain(session, name);
  return engine.supportsQuick === true;
}

/** The plan of a quick session's turn; any other's is returned as it is, as is one on an engine that cannot drop tools. */
export function quickPlan(session: Session, engine: Engine, plan: TurnPlan): TurnPlan {
  if (!runsQuick(session, engine, engine.name)) return plan;
  return {
    ...plan,
    quick: true,
    mcpConfigPath: undefined,
    resolvedMcp: undefined,
    boardReminder: undefined,
    prepareContext: () => ({ fingerprint: "", refresh: undefined, systemPrompt: QUICK_SYSTEM_PROMPT }),
  };
}
