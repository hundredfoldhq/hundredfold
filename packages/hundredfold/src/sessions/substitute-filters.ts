import { declaredAccountByKey } from "../shared/claude-accounts-config.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "../shared/engine-account.js";
import { logger } from "../shared/logger.js";
import { engineSupportsRemote, type EngineName } from "../shared/models.js";
import { isSpellableModelId } from "../shared/model-id.js";
import { isKnownClaudeModelId, normalizeModelId } from "../shared/model-pricing.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { Employee, HundredfoldConfig, ModelRegistry, Session } from "../shared/types.js";
import { scopedEngineUsable, type ScopedEngineConfig } from "../shared/scoped-engines.js";
import { sessionAtOwnTarget } from "./fallback-run.js";
import { rateLimitRemoteTarget } from "./rate-limit-remote-target.js";
import { ownClaudeAccountOf } from "./session-account.js";
import { sessionScopeDepartment } from "./session-scope.js";

/**
 * What decides which fallback entries a session may use, shared by the turn
 * that picks a substitute (`rate-limit-substitute.ts`) and the display that
 * says what it would pick (`session-fallback.ts`), so the two cannot drift.
 */

/** Whether a session is department-scoped (FR-026a): it must stay on claude or opencode, so only
 *  entries on those engines apply. `sessionScopeDepartment` is the one answer; a remote
 *  target's department counts too, for a session whose binding was lost. */
export function substituteScoped(session: Session, remoteTarget: { remoteDepartment?: string | null }): boolean {
  return Boolean(sessionScopeDepartment(session) ?? remoteTarget.remoteDepartment);
}

/** The structural half of "can this engine stand in": a scoped session takes claude, or opencode in server mode,
 *  and a remote one an engine that can also run on its host. A session that is both takes either, with
 *  the same conditions (a scoped opencode session on a host is staged and read back there, engines/opencode-server.ts).
 *  A Windows gateway's own opencode is no stand-in either; one on a host is.
 *  Opencode in `run` mode is no stand-in for a scoped session: every turn on it is refused, so the chain would stop
 *  there instead of reaching the links after it. Availability is the caller's. */
export function engineAllowedAsSubstitute(scope: { scoped: boolean; remote: boolean }, candidate: EngineName, config: ScopedEngineConfig): boolean {
  return (!scope.scoped || scopedEngineUsable(candidate, config, { remote: scope.remote })) && (!scope.remote || engineSupportsRemote(candidate));
}

/** An account's `fallbackModelMap`: the default account's lives under `engines.claude`. */
export function fallbackModelMapOf(config: HundredfoldConfig, account: string): Record<string, string> | undefined {
  return account === DEFAULT_CLAUDE_ACCOUNT ? config.engines.claude?.fallbackModelMap : declaredAccountByKey(config, account)?.fallbackModelMap;
}

/**
 * The `fallbackModelMap` an account swap reads: the session's own account's, however many targets it has been through. A
 * link that names no model runs the session's own model, so a new chat that starts there and one that hops there agree.
 * None for a session of another engine, which has no Claude model of its own to map.
 */
export function ownSwapMap(config: HundredfoldConfig, session: Session, employee: Employee | undefined): Record<string, string> | undefined {
  return sessionAtOwnTarget(session).engine === "claude" ? fallbackModelMapOf(config, ownClaudeAccountOf(session, employee)) : undefined;
}

/**
 * Whether Claude runs the model: one its catalogue lists, or an alias or concrete Claude id the CLI takes though it does
 * not offer it, each with or without the `[1m]` of its extended context. An id with a provider in front is another engine's.
 */
function claudeServes(registry: ModelRegistry, model: string): boolean {
  const base = model.replace(/\[1m\]$/i, "");
  if (registry.claude?.models.some((listed) => listed.id === model || listed.id === base)) return true;
  return !base.includes(":") && isKnownClaudeModelId(normalizeModelId(base));
}

/** Whether an engine other than Claude lists the model. */
function servedElsewhere(registry: ModelRegistry, model: string): boolean {
  return Object.entries(registry).some(([engine, entry]) => engine !== "claude" && entry.models.some((listed) => listed.id === model));
}

/** Whether a map entry applies to another Claude account. One naming another engine's model is meant for the chain's links there; one no engine serves is a mistake, and is logged. */
function mapsOntoClaude(registry: ModelRegistry, pin: string, mapped: string): boolean {
  if (claudeServes(registry, mapped)) return true;
  if (servedElsewhere(registry, mapped)) return false;
  // With no catalogue to judge it by, the entry stands, as a chain link's model does.
  if (!registry.claude?.models.length) return true;
  logger.warn(`fallbackModelMap turns ${pin} into ${mapped}, which no engine here serves; another Claude account keeps ${pin}`);
  return false;
}

/** A Claude session's pin carried onto another Claude account: through `map` (`ownSwapMap`) when it maps it to a model for Claude, else as it is. */
export function accountSwapPin(registry: ModelRegistry, map: Record<string, string> | undefined, pin: string | null | undefined): string | undefined {
  if (!pin) return undefined;
  const mapped = map?.[pin];
  return typeof mapped === "string" && isSpellableModelId(mapped) && mapsOntoClaude(registry, pin, mapped) ? mapped : pin;
}

/** The scope a session's substitutes are filtered by: department-scoped, and/or running on a remote host. */
export function sessionSubstituteScope(
  session: Session, employee: Employee | undefined, config: HundredfoldConfig,
): { scoped: boolean; remote: boolean; host?: string } {
  const remoteTarget = rateLimitRemoteTarget({ session, employee, config });
  const host = isRemoteTarget(remoteTarget) ? sshDestination(remoteTarget) : undefined;
  return { scoped: substituteScoped(session, remoteTarget), remote: host !== undefined, ...(host ? { host } : {}) };
}
