/**
 * When an engine's rate-limit window reopens.
 *
 * The limits collector next door answers a different question — what to draw on
 * the Engines screen — and answers it for a person who is waiting on a render.
 * This asks for one number on behalf of a turn that has just failed, so it is
 * best effort by construction: an unreachable source resolves to `undefined`
 * rather than throwing or stalling, and the caller falls back to its own backoff.
 * The parsers themselves are the collector's, because the payload shapes are the
 * same ones it reads.
 */

import fs from "node:fs";
import { CLAUDE_LIMITS_DIR } from "./paths.js";
import { windowFromCodexRollout } from "./engine-limits.js";
import { claudeAccountKey } from "./engine-account.js";
import type { ClaudeProfile } from "./claude-profile.js";
import { lastAccountReading } from "./account-readings.js";
import { readClaudeCliUsage } from "./claude-cli-usage.js";
import { resolveBin } from "./resolve-bin.js";
import { loadConfig } from "./config.js";
import {
  claudePlanHasNoFiveHour,
  claudeSnapshotFile,
  windowFromClaude,
  windowsFromClaudeUsage,
} from "./engine-limits-claude.js";

/**
 * The reset Codex stated in a `rate_limits` payload, in Unix seconds. Codex
 * writes the same snake_case snapshot into every `token_count` event, so the
 * live stream and the rollout on disk are read by the same parser.
 */
export function resetsAtFromCodexRateLimits(rateLimits: unknown): number | undefined {
  if (typeof rateLimits !== "object" || rateLimits === null) return undefined;
  const payload = rateLimits as Record<string, unknown>;
  return windowFromCodexRollout("5h", payload.primary)?.resetsAt
    ?? windowFromCodexRollout("7d", payload.secondary)?.resetsAt;
}

/** The 5h session window's reset from the account's most recent statusline snapshot. */
function claudeSnapshotResetsAt(account: string): number | undefined {
  const file = claudeSnapshotFile(CLAUDE_LIMITS_DIR, account);
  if (!file) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    const rateLimits = parsed?.rate_limits;
    if (typeof rateLimits !== "object" || rateLimits === null) return undefined;
    return windowFromClaude("5h", (rateLimits as Record<string, unknown>).five_hour, 300)?.resetsAt;
  } catch {
    return undefined;
  }
}

/** Which account's window: a local profile (null is the default account), or a
 *  remote login by its account key, whose last reading the gateway keeps. */
export type ClaudeResetSource = { profile: ClaudeProfile } | { remoteAccount: string };

/**
 * When Claude's session window reopens, in Unix seconds — the number the
 * rate-limit backoff wants and that the stop-failure hook never carries. Two
 * sources, the CLI's live usage reading first and the on-disk statusline snapshot behind
 * it, both read for the account that hit the limit (FR-071). A remote account
 * has neither on this host, so its last reading over SSH answers (FR-072). A
 * reset already in the past is no answer either, so it is discarded.
 */
export async function claudeResetsAtSeconds(nowMs: number = Date.now(), source: ClaudeResetSource = { profile: null }): Promise<number | undefined> {
  const stillAhead = (seconds: number | undefined) =>
    seconds !== undefined && seconds * 1000 > nowMs ? seconds : undefined;
  if ("remoteAccount" in source) {
    return stillAhead(lastAccountReading(source.remoteAccount)?.snapshot.windows?.find((window) => window.name === "5h")?.resetsAt);
  }
  const live = stillAhead(await liveSessionResetsAt(source.profile));
  if (live !== undefined) return live;
  try {
    return stillAhead(claudeSnapshotResetsAt(claudeAccountKey(source.profile)));
  } catch {
    return undefined;
  }
}

/** How long a turn that has just failed waits for the CLI's reading before it falls back to the snapshot on disk. */
const LIVE_RESET_BUDGET_MS = 3_500;

/** `read`'s answer, or undefined once `ms` have passed (the read carries on for whoever else shares it). */
function withinBudget<T>(read: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/** The Claude binary the gateway is configured with, or the one on the PATH when the config cannot be read. */
function claudeBin(): string {
  let configured: string | undefined;
  try {
    configured = loadConfig().engines.claude?.bin;
  } catch {
    configured = undefined;
  }
  return resolveBin("claude", configured);
}

/** The CLI's five-hour reset for the profile's account, if it answers.
 *  A five-hour bucket the account does not have is no reset: the Engines page
 *  leaves it out, and so does the backoff. */
async function liveSessionResetsAt(profile: ClaudeProfile): Promise<number | undefined> {
  try {
    const usage = await withinBudget(readClaudeCliUsage({ bin: claudeBin(), profile }), LIVE_RESET_BUDGET_MS);
    const planHasNoFiveHour = claudePlanHasNoFiveHour(claudeAccountKey(profile));
    return (usage ? windowsFromClaudeUsage(usage, { planHasNoFiveHour }) : []).find((window) => window.name === "5h")?.resetsAt;
  } catch {
    // The CLI's reading is one of two sources; the on-disk snapshot is the other.
    return undefined;
  }
}
