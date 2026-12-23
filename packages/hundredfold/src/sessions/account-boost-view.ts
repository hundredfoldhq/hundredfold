import { readEngineHealth, type EngineHealthReading } from "../shared/engine-health.js";
import { rankGroupAccounts } from "../shared/fallback-account-pick.js";
import { accountCandidate } from "../shared/fallback-chain-group.js";
import type { AccountHeadroom } from "../shared/fallback-chain-wire.js";
import { activeAccountBoost, type AccountBoost } from "../shared/account-boost-store.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { boostableAccounts, boostAccountLabel, isBoostableAccount } from "./account-boost.js";

/**
 * What the Settings page and `GET /api/engine-limits/boost` say about the boost: the one that is on, and for each account that
 * can be boosted its headroom, the usage window that limits it and when that window resets (the boost's default end).
 */

/** An account that can be boosted, as it stands now. */
export interface BoostAccountView {
  account: string;
  label: string;
  /** `unknown`: there is no usage reading for it; `exhausted`: health holds it at its limit or signed out. */
  state: AccountHeadroom["state"];
  headroomPercent?: number;
  /** The tightest usage window, which decides the headroom, and when it resets. */
  window?: string;
  usedPercent?: number;
  resetsAt?: string;
}

/** The boost that is on. `paused`: it still counts down, but its account is at its limit (or no longer declared), so new sessions route as normal until it is back. */
export interface ActiveBoostView extends AccountBoost {
  label: string;
  status: "on" | "paused";
  pausedBecause?: "limit" | "undeclared";
}

export interface AccountBoostView {
  boost: ActiveBoostView | null;
  accounts: BoostAccountView[];
}

export function boostAccountView(config: HundredfoldConfig, account: string, now: Date, health: EngineHealthReading): BoostAccountView {
  const label = boostAccountLabel(config, account);
  const [headroom] = rankGroupAccounts([accountCandidate({ health, now }, account, label)], { now });
  const { tightest } = headroom!;
  return {
    account, label, state: headroom!.state,
    ...(headroom!.headroomPercent === undefined ? {} : { headroomPercent: headroom!.headroomPercent }),
    ...(tightest ? { window: tightest.window, usedPercent: tightest.usedPercent, ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}) } : {}),
  };
}

export function accountBoostView(config: HundredfoldConfig, now: Date = new Date(), health: EngineHealthReading = readEngineHealth()): AccountBoostView {
  const accounts = boostableAccounts(config).map((account) => boostAccountView(config, account, now, health));
  const stored = activeAccountBoost(now);
  if (!stored) return { boost: null, accounts };
  const label = boostAccountLabel(config, stored.account);
  const standing = accounts.find((entry) => entry.account === stored.account);
  const pausedBecause = !isBoostableAccount(config, stored.account) ? "undeclared" : standing?.state === "exhausted" ? "limit" : undefined;
  return { boost: { ...stored, label, status: pausedBecause ? "paused" : "on", ...(pausedBecause ? { pausedBecause } : {}) }, accounts };
}
