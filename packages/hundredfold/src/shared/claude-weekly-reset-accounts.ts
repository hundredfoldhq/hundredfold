import { createHash } from "node:crypto";
import fs from "node:fs";
import { declaredClaudeAccounts } from "./claude-accounts-config.js";
import { claudeJsonPathFor, type ClaudeProfile } from "./claude-profile.js";
import { weeklyResetView, type WeeklyResetView } from "./claude-weekly-reset-rules.js";
import type { LimitResetLedger } from "./claude-weekly-reset-store.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "./engine-account.js";
import { isRecord, type JsonRecord } from "./engine-limits-util.js";
import type { HundredfoldConfig } from "./types.js";

/**
 * The accounts the weekly 5-hour limit reset is offered for, who each is signed in as, and what is said of it. Apart
 * from the runner, so that showing an account's state loads nothing that could press.
 */

export interface ResetAccount {
  key: string;
  label: string;
  profile: ClaudeProfile;
}

/** The accounts the reset can be switched on for: the default login and those declared on this machine. */
export function weeklyResetAccounts(config: HundredfoldConfig): ResetAccount[] {
  return [
    { key: DEFAULT_CLAUDE_ACCOUNT, label: "claude", profile: null },
    ...declaredClaudeAccounts(config).map((account) => ({ key: account.key, label: account.name, profile: account.profile })),
  ];
}

/** A record in the CLI's own global config for the profile; undefined when there is none to read. */
export function cliRecord(profile: ClaudeProfile, key: "oauthAccount" | "cachedUsageUtilization"): JsonRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(claudeJsonPathFor(profile), "utf-8"));
    const record = isRecord(parsed) ? parsed[key] : undefined;
    return isRecord(record) ? record : undefined;
  } catch {
    return undefined;
  }
}

export const accountDigest = (account: unknown): string | undefined =>
  typeof account === "string" && account ? createHash("sha256").update(account).digest("hex").slice(0, 16) : undefined;

/** A digest of the Claude account a profile is signed in as, from the CLI's own record; undefined when it says none. */
export function claudeIdentity(profile: ClaudeProfile): string | undefined {
  return accountDigest(cliRecord(profile, "oauthAccount")?.accountUuid);
}

export interface AccountViewInput {
  account: ResetAccount;
  enabled: boolean;
  ledger: LimitResetLedger | undefined;
  now: number;
  /** A run of this account is out in this process. */
  pressing?: boolean;
  identity?: typeof claudeIdentity;
}

export function resetAccountView({ account, enabled, ledger, now, pressing = false, identity = claudeIdentity }: AccountViewInput): WeeklyResetView {
  // The CLI's record of who is signed in can be large, and says nothing while there are no attempts to match.
  const who = ledger?.attempts.length ? identity(account.profile) : undefined;
  return weeklyResetView({ account: account.key, identity: who, enabled, ledger, pressing, now });
}
