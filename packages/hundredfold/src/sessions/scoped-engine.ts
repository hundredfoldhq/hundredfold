import { SCOPED_ENGINES_PHRASE, scopedEngineAllowed, scopedEngineUnusableReason, type ScopedEngineConfig } from "../shared/scoped-engines.js";
import { scopedDepartmentOf } from "../work-items/department-scope.js";
import { sessionScopeDepartment, type SessionView } from "./session-scope.js";

/**
 * A department-scoped employee's sessions run only on claude or opencode (FR-026): the turn
 * gate in `turn/scoped-turn.ts` refuses every other engine. These are the same
 * rule asked up front: at creation, so a new session is never put on an engine whose
 * first turn is bound to be refused, and on a mid-chat engine switch, so an existing
 * session is never moved onto one.
 */

/**
 * Whether `employee` is confined to a department. Its sessions start on the engine it prefers whatever the engine
 * health says: an allowance reroute at creation never moves it, so it cannot land on an engine a scoped session
 * may not use. A rate limit then walks its chain on the allowed engines only (`engineAllowedAsSubstitute`).
 */
export function isDepartmentScopedEmployee(employee: string | null | undefined): boolean {
  return scopedDepartmentOf(employee) !== null;
}

/** Why a new session of `employee` cannot start on `engine`, or null when it can. */
export function scopedEngineRefusal(employee: string | null | undefined, engine: string, config: ScopedEngineConfig): string | null {
  const department = scopedDepartmentOf(employee);
  if (!department) return null;
  const mode = scopedEngineUnusableReason(engine, config);
  if (mode) return `agent "${employee}" is confined to department "${department}", and ${mode}, so it cannot start on "${engine}" while \`engines.opencode.mode\` is not \`server\`.`;
  if (scopedEngineAllowed(engine)) return null;
  return `agent "${employee}" is confined to department "${department}", whose sessions run only on ${SCOPED_ENGINES_PHRASE}, `
    + `so it cannot start on "${engine}". Name "claude", "opencode" or no engine (a Todo's own engine override counts as naming one).`;
}

/**
 * Why an existing session cannot be switched to `engine`, or null when it can. The department is
 * the turn gate's own answer (`sessionScopeDepartment`: the session's binding, else its employee's
 * department), so the switch is refused exactly when the next turn would be. Switching to claude
 * is always allowed, which is how a session stranded on another engine gets back.
 */
export function scopedSwitchRefusal(session: SessionView, engine: string, config: ScopedEngineConfig): string | null {
  const department = sessionScopeDepartment(session);
  if (!department) return null;
  const mode = scopedEngineUnusableReason(engine, config);
  if (mode) return `this session is confined to department "${department}", and ${mode}, so it cannot switch to "${engine}" while \`engines.opencode.mode\` is not \`server\`.`;
  if (scopedEngineAllowed(engine)) return null;
  return `this session is confined to department "${department}", whose sessions run only on ${SCOPED_ENGINES_PHRASE}, `
    + `so it cannot switch to "${engine}".`;
}
