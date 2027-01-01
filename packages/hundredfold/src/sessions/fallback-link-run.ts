import { isClaudeAuthFailure, observeClaudeTurnOutcome, refuseClaudeLaunch } from "./claude-auth-watch.js";
import { QUICK_SYSTEM_PROMPT, runsQuick } from "./quick-preset.js";
import { verifyLocalClaudeProfile } from "../shared/claude-profile-signin.js";
import type { HundredfoldConfig } from "../shared/config-types.js";
import { linkHealthKey } from "../shared/fallback-chain-health.js";
import { isLoginRefusal } from "../shared/login-refusal.js";
import type { ResolvedFallbackLink } from "../shared/fallback-chain-wire.js";
import { logger } from "../shared/logger.js";
import type { EngineName } from "../shared/models.js";
import { detectRateLimit, rateLimitEngineLabel } from "../shared/rateLimit.js";
import type { Engine, EngineResult, Session } from "../shared/types.js";
import { limitReason, isInvalidModelFailure, type LinkFailure } from "./fallback-hop.js";
import type { WalkInput } from "./fallback-walk.js";
import { resolveEngineRunMcp } from "./engine-run-mcp.js";
import type { EngineSubstitution } from "./engine-override.js";
import { isRemoteClaudeAccount } from "../shared/engine-account.js";
import { RemoteProfileNotReadyError } from "../shared/remote-profile-error.js";
import { recordAccountRateLimit } from "./rate-limit-account.js";
import { timedEngine } from "./run-timed.js";
import type { SubstituteChoice } from "./rate-limit-substitute.js";

/**
 * Running one chain link and reading how it went: the launch gate for a Claude
 * profile, the engine call, and what a failed result means for the walk.
 */

/** The session as the auth ledger reads it for a launch on `choice`'s account: its override is the swap the link makes. */
function launchSession(choice: SubstituteChoice): Pick<Session, "transportMeta"> {
  const swap = choice.accounts;
  return { transportMeta: swap ? { engineOverride: { substituteAccount: swap.substitute, substituteConfigDir: swap.substituteConfigDir } } : null };
}

/**
 * Why a Claude link on a declared profile cannot be launched, or undefined: the
 * profile is missing or signed out, or the auth ledger says its login is down.
 * The same refusals a turn's preflight makes, asked before the session is moved
 * onto it. A link that runs as the employee's own account is not asked: that
 * account's turns have been through preflight already.
 */
export function claudeLinkRefusal(opts: WalkInput["opts"], choice: SubstituteChoice): string | undefined {
  if (choice.engine !== "claude" || !choice.accounts || !choice.claudeProfile) return undefined;
  const unsigned = verifyLocalClaudeProfile(choice.claudeProfile);
  if (unsigned) return unsigned;
  return refuseClaudeLaunch(opts.employee, new Date(), launchSession(choice));
}

/**
 * How a link's result moves the walk, or undefined when it does not (an answer,
 * or an ordinary failure, ends the walk there). A limit moves it on from any
 * link; a model the engine refuses and a Claude login that is down move it on
 * from a fallback link, which every link the walk runs is. A walk off a refused login (`signedOutWalk`) moves
 * on from a link of any engine that refuses its own, since the turn has still reached nobody.
 */
export function linkFailure(result: LinkResult, engine: string, signedOutWalk = false): LinkFailure | undefined {
  if (result.error?.startsWith("Interrupted")) return undefined;
  const limit = detectRateLimit(result);
  if (limit.limited) return limitFailure(result, limit.resetsAt);
  if (!result.error) return undefined;
  if (isLoginDown(result, engine, signedOutWalk)) return { reason: "auth", isLimit: false };
  return isInvalidModelFailure(result.error) ? { reason: "invalid-model", isLimit: false } : undefined;
}

/** Whether a link's failure is its own login: a Claude account that cannot serve, or, off a refused login, any engine's refusal. */
function isLoginDown(result: LinkResult, engine: string, signedOutWalk: boolean): boolean {
  if (engine === "claude" && (result.profileNotReady || isClaudeAuthFailure(result.error))) return true;
  return signedOutWalk && isLoginRefusal(result.error);
}

/** A limit as the walk reads it: why, when it reopens, and the error text an opencode failure is recorded from. */
function limitFailure(result: LinkResult, resetsAt: number | undefined): LinkFailure {
  return { reason: limitReason(result), ...(resetsAt === undefined ? {} : { resetsAt }), isLimit: true, ...(result.error ? { error: result.error } : {}) };
}

/** Hold a limit against the link's target: its provider for an opencode model, its account for Claude, its engine for the rest. Claude's own memory of the limit is kept as before. `ranModel` is the model the link's turn ran on. */
export function recordLinkLimit(
  link: Pick<ResolvedFallbackLink, "engine" | "model" | "account">, resetsAt: number | undefined, ranModel?: string,
  failed: { error?: string; config?: Pick<HundredfoldConfig, "engines">; host?: string } = {},
): void {
  recordAccountRateLimit(link.account, link.engine, rateLimitEngineLabel(link.engine), resetsAt, { healthKey: linkHealthKey(link), model: ranModel, ...failed });
}

/** A link's result. `profileNotReady`: the launch was refused because the profile it runs as cannot run unattended on its
 *  host (missing, signed out, no consent), which moves the walk on as a login that is down does. */
export type LinkResult = EngineResult & { profileNotReady?: true };

export interface RunLinkArgs {
  walk: WalkInput;
  choice: SubstituteChoice;
  engine: Engine;
  substitution: EngineSubstitution;
  prompt: string;
  cwd: string;
}

/** The profile directory on the host for a link that moves a remote session onto a remote account; the employee's own dir (already on the target) otherwise. */
function remoteAccountDir(choice: SubstituteChoice): { remoteClaudeConfigDir?: string } {
  const swap = choice.accounts;
  return choice.engine === "claude" && swap && isRemoteClaudeAccount(swap.substitute) && swap.substituteConfigDir
    ? { remoteClaudeConfigDir: swap.substituteConfigDir }
    : {};
}

/** What the link's engine is given to work with: a quick session stays without tools on an engine that can run so, and
 *  is a plain one on any other. */
function toolsOn(opts: WalkInput["opts"], engine: Engine, name: EngineName) {
  if (runsQuick(opts.session, engine, name)) return { quick: true, systemPrompt: QUICK_SYSTEM_PROMPT };
  return resolveEngineRunMcp({ config: opts.config, employee: opts.employee, engine: name, sessionId: opts.session.id });
}

/**
 * Run the turn on the link, turning a thrown spawn into the error result every
 * other engine failure already is.
 *
 * The catch is not defensive clutter: the session has ALREADY been flipped onto
 * the link, so a throw escaping here reaches the turn runner's catch, where
 * `claimSettleableSession` compares the live `session.engine` against the plan's,
 * finds them different and drops the error as stale. `settleThrownTurn` never
 * runs and the session is left at `running` with nothing reported. Engines are
 * entitled to throw (every CLI adapter rejects when its binary cannot be
 * spawned, and the remote adapters throw when the host is not ready), so the fix
 * belongs where the identity was changed. Reported as a result rather than
 * swallowed into Branch B: the operator was told a substitute is running, so the
 * honest outcome is that substitute failing, with its reason.
 */
export async function runLink(args: RunLinkArgs): Promise<LinkResult> {
  const { walk, choice, engine, substitution, prompt, cwd } = args;
  const { opts, remoteTarget } = walk;
  const name = choice.engine as EngineName;
  try {
    return await timedEngine(engine).run({
      prompt,
      typedText: opts.typedText,
      resumeSessionId: substitution.resumeSessionId,
      systemPrompt: opts.systemPrompt,
      cwd,
      // The substitute runs as itself: its own binary, the MCP payload resolved for it,
      // and a model it actually serves — the limited engine's would be meaningless here.
      bin: substitution.engineConfig.bin,
      model: substitution.model ?? substitution.engineConfig.model,
      effortLevel: substitution.effortLevel,
      cliFlags: opts.employee?.cliFlags ?? opts.cliFlags,
      // Where it runs. `cwd` above is the gateway's and means nothing on the other
      // machine; the substitute branches on `remoteHost` and uses `remoteCwd`
      // instead. Omit this and a remote employee's fallback turn comes back to the
      // gateway — the failure Branch A used to be skipped entirely to avoid.
      ...remoteTarget,
      ...remoteAccountDir(choice),
      ...toolsOn(opts, engine, name),
      claudeProfile: choice.claudeProfile,
      attachments: opts.attachments?.length ? opts.attachments : undefined,
      sessionId: opts.session.id,
      ...(opts.hooks.onFallbackStream ? { onStream: opts.hooks.onFallbackStream } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`Session ${opts.session.id}: ${rateLimitEngineLabel(name)} substitution failed to start: ${message}`);
    // A remote substitute account that is signed out must not hold the session for the window: the walk moves on (or back).
    const profileNotReady = err instanceof RemoteProfileNotReadyError ? { profileNotReady: true as const } : {};
    return { sessionId: "", result: "", error: `${rateLimitEngineLabel(name)} could not start: ${message}`, ...profileNotReady };
  }
}

/** A launch on a Claude link came back refused: the auth ledger opens or extends the outage, as it does for a turn. */
export function noteLinkAuthFailure(opts: WalkInput["opts"], choice: SubstituteChoice, error: string): void {
  observeClaudeTurnOutcome(opts.employee, error, new Date(), launchSession(choice));
}
