/**
 * The Claude limits collector. Two sources disagree about the same account:
 * the CLI's usage reading (every bucket, including per-model ones) and its
 * own statusline snapshot (the rate-limit headers of real requests). This
 * module owns both readers and the tie-break between them.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { spawnableCommand } from "./windows-spawn.js";
import type {
  EngineLimitEngineSnapshot,
  EngineLimitWindow,
  HundredfoldConfig,
} from "./types.js";
import { recordClaudeUsageSample, usageHistoryPath } from "./claude-usage-history.js";
import { CLAUDE_LIMITS_DIR } from "./paths.js";
import { clearContradictedHealth } from "./engine-health-clear.js";
import { claudeAccountKey, isAccountSession } from "./engine-account.js";
import { claudeProfileDirExists, type ClaudeProfile } from "./claude-profile.js";
import { buildEngineChildEnv } from "./child-env.js";
import { readClaudeCliUsageAt } from "./claude-cli-usage.js";
import { resolveBin } from "./resolve-bin.js";
import { statuslineShowsNoFiveHour, windowsFromClaudeUsage } from "./engine-limits-claude-usage.js";
export { windowsFromClaudeUsage } from "./engine-limits-claude-usage.js";
import {
  baseSnapshot,
  isoFromSeconds,
  isRecord,
  num,
  str,
} from "./engine-limits-util.js";

export function windowFromClaude(name: string, value: unknown, durationMins: number): EngineLimitWindow | undefined {
  if (!isRecord(value)) return undefined;
  const resetsAt = num(value.resets_at);
  // A bucket with neither a percentage nor a reset carries no limit to show.
  if (resetsAt === undefined && num(value.used_percentage) === undefined) return undefined;
  return {
    name,
    usedPercent: num(value.used_percentage),
    windowDurationMins: durationMins,
    resetsAt,
    resetsAtIso: isoFromSeconds(resetsAt),
  };
}

export function claudeSnapshotFile(dir: string, account = "claude"): string | null {
  try {
    const files = fs.readdirSync(dir)
      // One account's snapshots only: a named profile's windows are not the operator's (FR-055, FR-071).
      .filter((name) => name.endsWith(".json") && isAccountSession(name.slice(0, -".json".length), account))
      .map((name) => path.join(dir, name))
      .map((file) => {
        let hasRateLimits = false;
        try {
          const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
          hasRateLimits = !!parsed?.rate_limits?.five_hour || !!parsed?.rate_limits?.seven_day;
        } catch { /* ignore corrupt snapshots here; collector handles selected file */ }
        return { file, hasRateLimits, mtimeMs: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files.find((f) => f.hasRateLimits)?.file ?? files[0]?.file ?? null;
  } catch {
    return null;
  }
}

/**
 * The Claude statusline payload only ever carries the `five_hour` and
 * `seven_day` buckets: the CLI filters everything else out before invoking the
 * statusline command. Per-model buckets (e.g. the Fable weekly bucket) come from
 * the same account reading the CLI's `/usage` screen is drawn from, which the
 * gateway asks the CLI for (`readClaudeCliUsage`). The gateway never reads the
 * login's token and never sends it to Anthropic.
 */

function claudeBinOf(config: HundredfoldConfig): string {
  return resolveBin("claude", config.engines.claude?.bin);
}

async function claudeAuthPlan(config: HundredfoldConfig, profile: ClaudeProfile): Promise<string | undefined> {
  // `claude auth status` creates its config dir when it is missing, and the gateway never
  // creates a named profile's directory: a missing one has no plan to read (FR-054).
  if (profile && !claudeProfileDirExists(profile)) return undefined;
  const bin = claudeBinOf(config);
  return new Promise((resolve) => {
    // An npm-installed CLI on Windows is a .cmd shim, which Node refuses to
    // spawn without a shell; without this the call fails against a working
    // install and the plan silently reads as unknown.
    const auth = spawnableCommand(bin, ["auth", "status"]);
    // A named profile's plan is its own: the same command under its CLAUDE_CONFIG_DIR, with
    // the inherited CLAUDE_CODE_* (an OAuth token among them) scrubbed as a session's are.
    const env = { env: profile ? buildEngineChildEnv(process.env, { scrubClaudeCode: true, claudeProfile: profile }) : buildEngineChildEnv(process.env) };
    execFile(auth.command, auth.args, { timeout: 3000, windowsHide: true, ...auth.options, ...env }, (err, stdout) => {
      if (err) return resolve(undefined);
      try {
        const parsed = JSON.parse(stdout);
        resolve(str(parsed.subscriptionType) ?? str(parsed.authMethod));
      } catch {
        resolve(undefined);
      }
    });
  });
}

interface ClaudeStatuslineSnapshot {
  windows: EngineLimitWindow[];
  /** The snapshot shows the plan has no five-hour limit (`statuslineShowsNoFiveHour`). */
  noFiveHour: boolean;
  context?: EngineLimitEngineSnapshot["context"];
  costUsd?: number;
  refreshedAt: string;
  stale: boolean;
}

/**
 * Read one CLI-written statusline snapshot. This is the CLI's own view of the
 * rate-limit headers it received on real requests, so it is the authoritative
 * reading whenever it disagrees with the usage reading. Returns `null` when the
 * file cannot be parsed; callers degrade without leaking the parse error.
 */
function readClaudeStatusline(file: string): ClaudeStatuslineSnapshot | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as unknown;
    if (!isRecord(parsed)) return null;
    const rateLimits = isRecord(parsed.rate_limits) ? parsed.rate_limits : {};
    const windows = [
      windowFromClaude("5h", rateLimits.five_hour, 300),
      windowFromClaude("7d", rateLimits.seven_day, 10_080),
    ].filter(Boolean) as EngineLimitWindow[];
    const ctx = isRecord(parsed.context_window) ? parsed.context_window : undefined;
    const stat = fs.statSync(file);
    return {
      windows,
      noFiveHour: statuslineShowsNoFiveHour(rateLimits),
      context: ctx
        ? {
            usedPercent: num(ctx.used_percentage),
            remainingPercent: num(ctx.remaining_percentage),
            contextWindowSize: num(ctx.context_window_size),
            totalInputTokens: num(ctx.total_input_tokens),
            totalOutputTokens: num(ctx.total_output_tokens),
          }
        : undefined,
      costUsd: isRecord(parsed.cost) ? num(parsed.cost.total_cost_usd) : undefined,
      refreshedAt: str(parsed.captured_at) ?? new Date(stat.mtimeMs).toISOString(),
      stale: Date.now() - stat.mtimeMs > 30 * 60_000,
    };
  } catch {
    return null;
  }
}

/**
 * True when a set of windows carries no usage signal at all — every bucket
 * reads 0 (or has no percentage). The usage reading can come back with a
 * well-formed but entirely zeroed payload for an account it has no reading
 * for, which is indistinguishable from "you have used nothing" unless another
 * source says otherwise.
 */
export function windowsAreAllZero(windows: EngineLimitWindow[]): boolean {
  return windows.every((w) => !w.usedPercent);
}

/**
 * True when the usage reading's zeros are contradicted by the CLI's own reading.
 * The CLI takes its percentages off the rate-limit headers of real requests,
 * so a disagreeing zero means the API holds no reading for this account, not
 * that the account is idle. With no snapshot to contradict it a zeroed payload
 * still stands — a genuine post-reset zero looks exactly the same.
 */
function usageApiIsBlind(
  liveWindows: EngineLimitWindow[],
  statusline: ClaudeStatuslineSnapshot | null,
): boolean {
  return windowsAreAllZero(liveWindows) && !!statusline && !windowsAreAllZero(statusline.windows);
}

function claudeFromStatusline(
  snap: EngineLimitEngineSnapshot,
  accountPlan: string | undefined,
  hasSnapshotFile: boolean,
  statusline: ClaudeStatuslineSnapshot | null,
): EngineLimitEngineSnapshot {
  if (!hasSnapshotFile) {
    return {
      ...snap,
      status: "static",
      source: "claude-statusline",
      accountPlan,
      unsupportedReason: "No Claude statusline snapshot has been captured yet. Run a Claude session to populate live limits.",
    };
  }
  if (!statusline) {
    // Never surface the raw parse/exception text: it can echo snapshot payload
    // fragments or parser positions into the public projection. Fixed copy only.
    return {
      ...snap,
      status: "error",
      source: "claude-statusline",
      accountPlan,
      error: "The latest Claude usage snapshot could not be read.",
    };
  }
  return {
    ...snap,
    status: statusline.windows.length > 0 ? "snapshot" : "static",
    source: "claude-statusline",
    refreshedAt: statusline.refreshedAt,
    accountPlan,
    windows: statusline.windows,
    context: statusline.context,
    costUsd: statusline.costUsd,
    stale: statusline.stale,
  };
}

/** Whether the account's newest statusline snapshot, at any age, shows its plan
 *  has no five-hour limit. */
export function claudePlanHasNoFiveHour(account: string): boolean {
  const file = claudeSnapshotFile(CLAUDE_LIMITS_DIR, account);
  return file ? readClaudeStatusline(file)?.noFiveHour === true : false;
}

interface LiveReading {
  snap: EngineLimitEngineSnapshot;
  account: string;
  accountPlan: string | undefined;
  windows: EngineLimitWindow[];
  statusline: ClaudeStatuslineSnapshot | null;
  readStartedMs: number;
}

/** The live snapshot of a usage reading, written through to the usage history and to engine health. */
function recordLiveReading({ snap, account, accountPlan, windows, statusline, readStartedMs }: LiveReading): EngineLimitEngineSnapshot {
  const live: EngineLimitEngineSnapshot = {
    ...snap,
    status: "live",
    source: "claude cli usage",
    refreshedAt: new Date(readStartedMs).toISOString(),
    accountPlan,
    windows,
    // Context/cost only ever come from the statusline snapshot (best effort).
    context: statusline?.context,
    costUsd: statusline?.costUsd,
  };
  // Every caller's reading — the loop's tick, the health refresh, the Limits
  // page, the CLI — passes through here, so this is where the usage history
  // the dashboard graphs is kept.
  recordClaudeUsageSample(live, readStartedMs, usageHistoryPath(account));
  // The loop's tick reads this account without going through the limits readout,
  // so a limit that lifted early is cleared here too.
  clearContradictedHealth(account, live.windows, readStartedMs);
  return live;
}

/** One local Claude account's reading: the default profile when `profile` is
 *  null (exactly as before accounts), or a named one (FR-071). */
export async function collectClaudeLimits(config: HundredfoldConfig, profile: ClaudeProfile = null, opts: { fresh?: boolean } = {}): Promise<EngineLimitEngineSnapshot> {
  const snap = baseSnapshot(config, "claude");
  if (!snap.available) {
    return { ...snap, status: "unavailable", unsupportedReason: "Claude CLI is not installed." };
  }

  const account = claudeAccountKey(profile);
  const latest = claudeSnapshotFile(CLAUDE_LIMITS_DIR, account);
  const [accountPlan, reading] = await Promise.all([
    claudeAuthPlan(config, profile),
    readClaudeCliUsageAt({ bin: claudeBinOf(config), profile, fresh: opts.fresh }),
  ]);
  // A reading is as old as the moment the CLI was asked, which may be a kept one's: a limit recorded
  // after that is newer than what came back, and the reading must not clear it.
  const readStartedMs = reading.askedAtMs;
  const statusline = latest ? readClaudeStatusline(latest) : null;
  const liveWindows = reading.value ? windowsFromClaudeUsage(reading.value, { planHasNoFiveHour: statusline?.noFiveHour === true }) : [];

  // Live path: the CLI's usage reading carries every bucket (including per-model
  // ones like the Fable weekly bucket) that the statusline payload never sees.
  if (liveWindows.length > 0 && !usageApiIsBlind(liveWindows, statusline)) {
    return recordLiveReading({ snap, account, accountPlan, windows: liveWindows, statusline, readStartedMs });
  }

  return claudeFromStatusline(snap, accountPlan, !!latest, statusline);
}
