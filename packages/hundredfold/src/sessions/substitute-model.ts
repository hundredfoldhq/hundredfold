import { resolveSubstituteModel } from "../shared/engine-fallback.js";
import { linkModelWritten } from "../shared/fallback-chain-links.js";
import type { ResolvedFallbackLink } from "../shared/fallback-chain-wire.js";
import { getModelRegistry } from "../shared/models.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import type { Employee, HundredfoldConfig, ModelRegistry, Session } from "../shared/types.js";
import { sessionAtOwnTarget } from "./fallback-run.js";
import { rateLimitAccount } from "./rate-limit-account.js";
import { rateLimitRemoteTarget } from "./rate-limit-remote-target.js";
import { accountSwapPin } from "./substitute-filters.js";
import { launchFor, type AccountSwap } from "./substitute-launch.js";

/**
 * The model a move onto a chain link runs: shared by the turn that makes the move
 * and the views that say what it would be (`session-fallback.ts`), so the two cannot drift.
 */

/**
 * The model the link itself settles: the one its entry wrote, or an opencode group member's. A member names no model
 * but stands for one, the session's own model key on the member's provider, which is the account the hop moves to.
 * Every other link leaves its model to the stand-in.
 */
export function namedLinkModel(link: ResolvedFallbackLink): string | undefined {
  return linkModelWritten(link) || (link.engine === "opencode" && link.group) ? link.model : undefined;
}

/**
 * The model a stand-in nobody chose a model for runs. On the session's own engine it keeps the session's own pin, which a
 * standing stand-in's row no longer carries (a model id belongs to one provider, and an account swap stays on it: through
 * the swap's `fallbackModelMap`, `ownSwapMap`, when it maps it). On another engine the pin is the session's own too,
 * through its own engine's map, never the model of a stand-in it is leaving.
 */
export function derivedSubstituteModel(
  config: HundredfoldConfig, session: Session, substitute: string, accounts: AccountSwap | undefined,
  registry: ModelRegistry = getModelRegistry(config),
): string | undefined {
  const own = sessionAtOwnTarget(session);
  const from = substitute === own.engine ? own : session;
  if (accounts && from.engine === substitute) return accountSwapPin(registry, accounts.fallbackModelMap, from.model);
  const mapped = resolveSubstituteModel(config, registry, { from: own.engine, to: substitute, model: own.model });
  return mapped ?? (substitute === own.engine ? own.model ?? undefined : undefined);
}

/** The model a move from where the session stands now onto `link` would run; undefined leaves it to the engine's default. */
export function linkRunModel(
  config: HundredfoldConfig, registry: ModelRegistry, session: Session, employee: Employee | undefined, link: ResolvedFallbackLink,
): string | undefined {
  const named = namedLinkModel(link);
  if (named !== undefined) return named;
  const remoteTarget = rateLimitRemoteTarget({ session, employee, config });
  const remote = isRemoteTarget(remoteTarget) ? remoteTarget : undefined;
  const { account } = rateLimitAccount(session.engine, employee, session);
  const accountMode = sessionAtOwnTarget(session).engine === "claude" && !remote;
  const { accounts } = launchFor({ config, session, employee, account, remote, remoteTarget }, accountMode, link);
  return derivedSubstituteModel(config, session, link.engine, accounts, registry);
}
