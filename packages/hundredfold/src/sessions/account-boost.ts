import { declaredAccountByKey, declaredClaudeAccounts } from "../shared/claude-accounts-config.js";
import { resolveEmployeeClaudeProfile } from "../shared/claude-profile.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "../shared/engine-account.js";
import { resolveSubstituteModel } from "../shared/engine-fallback.js";
import { readEngineHealth, type EngineHealthReading } from "../shared/engine-health.js";
import { rankGroupAccounts } from "../shared/fallback-account-pick.js";
import { accountCandidate } from "../shared/fallback-chain-group.js";
import type { FallbackLimitReadings } from "../shared/fallback-chain-health.js";
import type { AccountHeadroom, AccountPick } from "../shared/fallback-chain-wire.js";
import { activeAccountBoost, type AccountBoost } from "../shared/account-boost-store.js";
import { isRemoteTarget } from "../shared/remote-target.js";
import type { Employee, HundredfoldConfig, ModelRegistry } from "../shared/types.js";

/**
 * The temporary account boost, applied where a session starts (docs/internals/fallback-chains.md, "Account boost").
 *
 * While a boost is on, a new session starts on the boosted Claude account instead of where its chains and its
 * agent would put it, and the configured routing is left exactly as it was: nothing here writes config or an
 * agent's file, and once the boost ends, or the account is at its limit, the very same code paths route as they
 * always did. It is one decision, asked by every start path before its own routing, and it answers nothing for a
 * session it must not touch:
 *
 * - one whose engine, model or profile the caller named (that choice stands);
 * - an agent on another host (the declared accounts are this machine's);
 * - an agent whose own login is a named profile when the boost is the default login (a session has no way to say
 *   "the default login" over a profile), and an agent that moves engine while carrying CLI flags written for its own;
 * - any session while the boosted account is at its limit, is no longer declared, or its engine is not here.
 *
 * An agent confined to a department is boosted like any other: such an agent may run on claude or opencode, so the boosted
 * Claude account is one its chain may use anyway, and a scoped opencode agent is moved to Claude and stays scoped there.
 *
 * An agent on another engine is moved to Claude the way a spent allowance already moves one at creation: its model
 * goes through `fallbackModelMap`, and with no mapping the session runs on Claude's own default.
 */

export interface BoostRouteArgs {
  config: HundredfoldConfig;
  /** The agent the session is for; none for a session of the instance default. */
  employee?: Employee;
  /** The engine the session would start on. */
  engine: string;
  /** The model it would run, when known. */
  model?: string | null;
  /** The caller chose an engine, a model or a Claude profile: nothing is boosted. */
  named?: boolean;
  /** The Claude engine can run a session here. */
  claudeAvailable: boolean;
  /** The models each engine serves, for the model an agent moving engine keeps. */
  registry: ModelRegistry;
  now?: Date;
  /** What the decision reads; default: the boost file and the engine-health file. */
  inputs?: { boost?: AccountBoost; health?: EngineHealthReading; limits?: FallbackLimitReadings };
}

export interface BoostRoute {
  engine: "claude";
  /** The session left the engine it would have started on: its model and effort level were its old engine's. */
  moved: boolean;
  /** For a session that moved: the model the old one's maps to, absent for Claude's own default. */
  model?: string;
  /** The profile directory the session is pinned to; absent when the boosted account is the one it would run as anyway. */
  claudeConfigDir?: string;
  accountPick: AccountPick;
}

/** The account's name for people: the default login is `claude`, a declared one its name. */
export function boostAccountLabel(config: HundredfoldConfig, account: string): string {
  return account === DEFAULT_CLAUDE_ACCOUNT ? "claude" : declaredAccountByKey(config, account)?.name ?? account;
}

/** Whether an account can be boosted: the default login or a Claude account declared on this machine. A remote account runs only for agents on its own host. */
export function isBoostableAccount(config: HundredfoldConfig, account: string): boolean {
  return account === DEFAULT_CLAUDE_ACCOUNT || declaredAccountByKey(config, account) !== undefined;
}

/** The accounts a boost can name, default first. */
export function boostableAccounts(config: HundredfoldConfig): string[] {
  return [DEFAULT_CLAUDE_ACCOUNT, ...declaredClaudeAccounts(config).map((account) => account.key)];
}

/** Why a session of this agent never takes the boosted account, or undefined when it may. */
function agentRefusal(args: BoostRouteArgs, account: string, moved: boolean): string | undefined {
  const { employee } = args;
  if (!employee) return undefined;
  if (isRemoteTarget(employee)) return "remote";
  if (account === DEFAULT_CLAUDE_ACCOUNT && resolveEmployeeClaudeProfile(employee) !== null) return "own-profile";
  if (moved && (employee.cliFlags?.length ?? 0) > 0) return "cli-flags";
  return undefined;
}

/** The boosted account as the ranking reads it now, with the model the session will run on it. */
function standingOf(args: BoostRouteArgs, account: string, model: string | null | undefined, now: Date): { headroom: AccountHeadroom; exhausted: boolean } {
  const health = args.inputs?.health ?? readEngineHealth();
  const candidate = accountCandidate({ health, ...(args.inputs?.limits ? { limits: args.inputs.limits } : {}), now }, account, boostAccountLabel(args.config, account), model);
  const [headroom] = rankGroupAccounts([candidate], { now, model });
  return { headroom: headroom!, exhausted: candidate.exhausted };
}

/** The boost that is on and the account it names, when a session of this kind may be put on it. */
function applicableBoost(args: BoostRouteArgs, now: Date): { boost: AccountBoost; moved: boolean } | undefined {
  if (args.named || !args.claudeAvailable) return undefined;
  const boost = args.inputs?.boost ?? activeAccountBoost(now);
  if (!boost || !isBoostableAccount(args.config, boost.account)) return undefined;
  const moved = args.engine !== "claude";
  return agentRefusal(args, boost.account, moved) ? undefined : { boost, moved };
}

/** The profile directory a session needs to run on the boosted account: none when that is the login it would run as anyway. */
function pinnedDirectory(args: BoostRouteArgs, account: string): string | undefined {
  const declared = declaredAccountByKey(args.config, account);
  return declared && declared.profile.dir !== resolveEmployeeClaudeProfile(args.employee)?.dir ? declared.profile.dir : undefined;
}

/**
 * Where a session that is starting now runs under the boost, or undefined when the boost does not apply to it.
 * Pure: it reads the boost, the health and the usage readings and changes nothing.
 */
export function boostRouteAtCreation(args: BoostRouteArgs): BoostRoute | undefined {
  const now = args.now ?? new Date();
  const found = applicableBoost(args, now);
  if (!found) return undefined;
  const { boost, moved } = found;
  const model = moved ? resolveSubstituteModel(args.config, args.registry, { from: args.engine, to: "claude", model: args.model }) : args.model;
  const { headroom, exhausted } = standingOf(args, boost.account, model, now);
  if (exhausted) return undefined;
  const dir = pinnedDirectory(args, boost.account);
  const accountPick: AccountPick = {
    at: now.toISOString(), trigger: "start", source: "none", groupIndex: 0,
    picked: boost.account, reason: "boost", candidates: [headroom], boostEndsAt: boost.endsAt,
  };
  return { engine: "claude", moved, ...(moved && model ? { model } : {}), ...(dir ? { claudeConfigDir: dir } : {}), accountPick };
}
