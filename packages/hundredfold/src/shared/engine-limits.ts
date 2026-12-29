import { spawn } from "node:child_process";
import { killProcessTree, spawnableCommand } from "./windows-spawn.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  EngineLimitBucket,
  EngineLimitCredits,
  EngineLimitEngineSnapshot,
  EngineLimitWindow,
  EngineLimitsResponse,
  HundredfoldConfig,
  ProviderUsage,
} from "./types.js";
import { noteLimitReading, recordExhaustedWindows } from "./engine-health.js";
import { collectClaudeAccounts } from "./engine-limits-accounts.js";
import { collectEngineLogins } from "./engine-logins.js";
import { getModelRegistry } from "./models.js";
import { resolveBin } from "./resolve-bin.js";
import { collectClaudeLimits } from "./engine-limits-claude.js";
import { collectMusecodeLimits } from "./engine-limits-musecode.js";
import { collectOpencodeLimits, meteringConfigured, OPENCODE_UNMETERED_REASON } from "./engine-limits-opencode.js";
import { collectOpencodeAccounts } from "./engine-limits-opencode-accounts.js";
import { collectGoUsage, collectOpenrouterUsage, goProvidersInUse, openrouterProvidersInUse, providerHealthBuckets, withEngineUsage } from "./engine-limits-opencode-usage.js";
import { recordMeteredExhaustion } from "./engine-health-meter.js";
import { recordOpencodeAccountSamples } from "./opencode-usage-history.js";
import {
  baseSnapshot,
  isoFromSeconds,
  isRecord,
  limitWindowName,
  nowIso,
  num,
  str,
  type JsonRecord,
} from "./engine-limits-util.js";
import { buildEngineChildEnv } from "./child-env.js";

export interface CollectEngineLimitsOptions {
  engine?: string;
  /** A deliberate refresh: ask OpenCode Go again instead of reusing its short-cached reading. */
  fresh?: boolean;
  /** Test seam: replaces the OpenCode Go usage reader. */
  goUsage?: typeof collectGoUsage;
  /** OpenRouter's reading: replaceable in tests, like `goUsage`. */
  openrouterUsage?: typeof collectOpenrouterUsage;
}

const LIVE_LIMIT_ENGINES = new Set(["codex", "claude"]);

function windowFromCodex(name: string, value: unknown): EngineLimitWindow | undefined {
  if (!isRecord(value)) return undefined;
  const durationMins = num(value.windowDurationMins);
  const resetsAt = num(value.resetsAt);
  return {
    name: limitWindowName(name, durationMins),
    usedPercent: num(value.usedPercent),
    windowDurationMins: durationMins,
    resetsAt,
    resetsAtIso: isoFromSeconds(resetsAt),
  };
}

function creditsFromCodex(value: unknown): EngineLimitCredits | undefined {
  if (!isRecord(value)) return undefined;
  const resetsAt = num(value.resetsAt);
  return {
    hasCredits: typeof value.hasCredits === "boolean" ? value.hasCredits : undefined,
    unlimited: typeof value.unlimited === "boolean" ? value.unlimited : undefined,
    balance: str(value.balance),
    limit: num(value.limit),
    used: num(value.used),
    remainingPercent: num(value.remainingPercent),
    resetsAt,
    resetsAtIso: isoFromSeconds(resetsAt),
  };
}

async function readCodexRateLimits(config: HundredfoldConfig): Promise<JsonRecord> {
  const bin = resolveBin("codex", config.engines.codex?.bin);
  const initialize = {
    id: 1,
    method: "initialize",
    params: {
      clientInfo: { name: "hundredfold", version: "0" },
      capabilities: { experimentalApi: true },
    },
  };
  const request = { id: 2, method: "account/rateLimits/read", params: null };

  return new Promise((resolve, reject) => {
    // Same .cmd constraint as above. Codex usage limits were unavailable on
    // Windows entirely because this threw EINVAL and the error was swallowed.
    const appServer = spawnableCommand(bin, ["app-server", "--stdio"]);
    const child = spawn(appServer.command, appServer.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: buildEngineChildEnv(process.env), ...appServer.options });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      reject(new Error(stderr.trim() || "Timed out reading Codex rate limits"));
    }, 5000);

    function settle(value: JsonRecord): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killProcessTree(child);
      resolve(value);
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      for (const line of stdout.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        try {
          const msg = JSON.parse(t);
          if (msg?.id === 2) {
            if (msg.error) throw new Error(JSON.stringify(msg.error));
            if (isRecord(msg.result)) settle(msg.result);
          }
        } catch {
          // Ignore partial/non-JSON lines until more data arrives.
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(stderr.trim() || "Codex app-server exited before returning rate limits"));
    });
    // Writing to a child that has already exited (a real codex that died on
    // startup, or a stubbed/immediately-exiting binary) surfaces EPIPE /
    // ERR_STREAM_DESTROYED on stdin. That is an emitter separate from the child
    // and, left unhandled, becomes an uncaughtException that crashes the whole
    // process. The child's `close`/`error` handlers and the timeout already
    // reject this read, so a failed stdin write is safe to swallow here.
    child.stdin.on("error", () => {});
    try {
      child.stdin.write(`${JSON.stringify(initialize)}\n${JSON.stringify(request)}\n`);
    } catch {
      // Synchronous write failure — handled by close/error/timeout above.
    }
    // Keep stdin OPEN until we settle or time out. `codex app-server --stdio`
    // exits as soon as stdin closes, so the previous fixed 1s close timer raced
    // the async rate-limit fetch and made the server exit before replying
    // ("exited before returning rate limits"). settle()/the timeout kill the
    // child for us, so there is no need to close stdin ourselves.
  });
}

function bucketsFromCodex(result: JsonRecord): EngineLimitBucket[] {
  const byId = isRecord(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : undefined;
  const snapshots: Array<[string, unknown]> = byId
    ? Object.entries(byId)
    : Array.isArray(result.rateLimits)
      ? result.rateLimits.map((item, idx) => [String(idx), item] as [string, unknown])
      : [];

  return snapshots.flatMap(([id, value]) => {
    if (!isRecord(value)) return [];
    const bucketId = str(value.limitId) ?? id;
    return [{
      id: bucketId,
      name: str(value.limitName),
      planType: str(value.planType),
      primary: windowFromCodex("5h", value.primary),
      secondary: windowFromCodex("7d", value.secondary),
      credits: creditsFromCodex(value.credits),
    }];
  });
}

function planWindow(name: string, windowDurationMins: number): EngineLimitWindow {
  return { name, windowDurationMins };
}

// Codex writes the same rate-limit snapshot into every `token_count` event of its
// session rollout JSONL (snake_case), so we can read it from disk exactly like the
// Claude statusline snapshot — no app-server spawn, no JSON-RPC race.
export function windowFromCodexRollout(name: string, value: unknown): EngineLimitWindow | undefined {
  if (!isRecord(value)) return undefined;
  const durationMins = num(value.window_minutes);
  const resetsAt = num(value.resets_at);
  return {
    name: limitWindowName(name, durationMins),
    usedPercent: num(value.used_percent),
    windowDurationMins: durationMins,
    resetsAt,
    resetsAtIso: isoFromSeconds(resetsAt),
  };
}

function codexHome(): string {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

// Walk the date-structured sessions/YYYY/MM/DD tree newest-first to the most
// recent rollout file without listing every session.
function newestCodexRollout(sessionsDir: string): string | null {
  try {
    let dir = sessionsDir;
    for (let depth = 0; depth < 3; depth++) {
      const subdirs = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .reverse();
      if (subdirs.length === 0) return null;
      dir = path.join(dir, subdirs[0]);
    }
    const files = fs.readdirSync(dir)
      .filter((n) => n.startsWith("rollout-") && n.endsWith(".jsonl"))
      .map((n) => path.join(dir, n))
      .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0]?.file ?? null;
  } catch {
    return null;
  }
}

interface CodexRollup { rateLimits: JsonRecord; capturedAtIso?: string; mtimeMs: number }

function readCodexRollupSnapshot(): CodexRollup | null {
  const file = newestCodexRollout(path.join(codexHome(), "sessions"));
  if (!file) return null;
  try {
    const mtimeMs = fs.statSync(file).mtimeMs;
    const lines = fs.readFileSync(file, "utf-8").split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = lines[i].trim();
      if (!t || !t.includes('"rate_limits"')) continue;
      try {
        const parsed = JSON.parse(t);
        const rl = isRecord(parsed.payload) ? parsed.payload.rate_limits : undefined;
        if (isRecord(rl)) return { rateLimits: rl, capturedAtIso: str(parsed.timestamp), mtimeMs };
      } catch { /* skip non-JSON / partial line */ }
    }
    return null;
  } catch {
    return null;
  }
}

async function collectCodexLimits(config: HundredfoldConfig): Promise<EngineLimitEngineSnapshot> {
  const snap = baseSnapshot(config, "codex");
  if (!snap.available) {
    return { ...snap, status: "unavailable", unsupportedReason: "Codex CLI is not installed." };
  }

  // Primary: live app-server query so Limits reflects the current account state.
  try {
    const result = await readCodexRateLimits(config);
    const buckets = bucketsFromCodex(result);
    if (buckets.length > 0) {
      const main = buckets.find((b) => b.id === "codex") ?? buckets[0];
      return {
        ...snap,
        status: "live",
        source: "codex app-server account/rateLimits/read",
        windows: [main?.primary, main?.secondary].filter(Boolean) as EngineLimitWindow[],
        buckets,
        credits: main?.credits,
        accountPlan: main?.planType,
      };
    }
  } catch { /* fall back to the latest rollout snapshot */ }

  // Fallback: latest session rollout snapshot on disk.
  const rollup = readCodexRollupSnapshot();
  if (rollup) {
    const rl = rollup.rateLimits;
    const windows = [
      windowFromCodexRollout("5h", rl.primary),
      windowFromCodexRollout("7d", rl.secondary),
    ].filter(Boolean) as EngineLimitWindow[];
    if (windows.length > 0) {
      return {
        ...snap,
        status: "snapshot",
        source: "codex session rollout",
        refreshedAt: rollup.capturedAtIso ?? new Date(rollup.mtimeMs).toISOString(),
        windows,
        accountPlan: str(rl.plan_type),
        stale: Date.now() - rollup.mtimeMs > 30 * 60_000,
      };
    }
  }

  return {
    ...snap,
    status: "static",
    source: "codex session rollout",
    unsupportedReason: "No Codex session rollout with rate limits yet. Run a Codex session to populate live limits.",
  };
}

/** Engines with an installed CLI and no quota endpoint to read. opencode's entry stands
 *  only until `engines.opencode.usageLimits` configures the meter over hundredfold's own ledger. */
const UNSUPPORTED_REASONS: Record<string, string> = {
  pi: "Pi exposes model capabilities and per-session usage, but no aggregate account quota endpoint.",
  grok: "Grok currently exposes model/session behavior through its CLI, but no stable local quota endpoint is registered.",
  hermes: "Hermes currently exposes model/session behavior through its CLI, but no stable local quota endpoint is registered.",
  opencode: OPENCODE_UNMETERED_REASON,
};

function collectUnsupported(config: HundredfoldConfig, engine: string, reason: string): EngineLimitEngineSnapshot {
  const snap = baseSnapshot(config, engine);
  // An installed CLI with no quota endpoint is durably unsupported; a missing
  // CLI is only temporarily unavailable (install it and it works).
  return {
    ...snap,
    status: snap.available ? "unsupported" : "unavailable",
    source: "model-registry",
    unsupportedReason: snap.available ? reason : `${engine} CLI is not installed.`,
  };
}

/** What one opencode reading is written to: health (a spent window marks its provider out) and each declared account's usage history (the headroom the account balancer reads). */
function recordOpencodeReadings(config: HundredfoldConfig, buckets: EngineLimitBucket[]): void {
  recordMeteredExhaustion(buckets);
  recordOpencodeAccountSamples(config, buckets);
}

function unknownEngine(name: string, refreshedAt: string): EngineLimitEngineSnapshot {
  return { name, available: false, status: "unsupported", source: "model-registry", refreshedAt, models: [], unsupportedReason: "Unknown engine." };
}

function collectAntigravity(config: HundredfoldConfig, name: string): EngineLimitEngineSnapshot {
  const snap = baseSnapshot(config, name);
  return {
    ...snap,
    status: snap.available ? "static" : "unavailable",
    source: "agy models + interactive /credits",
    windows: [planWindow("5h", 300), planWindow("7d", 10_080)],
    unsupportedReason: "Antigravity exposes plan windows and G1 credit controls through the interactive `/credits` and `/settings` UI, but no stable non-interactive JSON quota endpoint was found.",
  };
}

/** The providers' own usage readings (OpenCode Go's, OpenRouter's) for this request's providers; empty when none is in use. Never rejects. */
export function collectProviderUsage(
  config: HundredfoldConfig,
  names: readonly string[],
  opts: Pick<CollectEngineLimitsOptions, "fresh" | "goUsage" | "openrouterUsage"> = {},
): Promise<Map<string, ProviderUsage>> {
  const defaultModel = getModelRegistry(config).opencode?.defaultModel;
  if (!names.includes("opencode")) return Promise.resolve(new Map());
  const deps = { fresh: opts.fresh === true, defaultModel };
  const readers = [
    ...(goProvidersInUse(config, { defaultModel }).length > 0 ? [(opts.goUsage ?? collectGoUsage)(config, deps)] : []),
    ...(openrouterProvidersInUse(config, { defaultModel }).length > 0 ? [(opts.openrouterUsage ?? collectOpenrouterUsage)(config, deps)] : []),
  ].map((read) => read.catch(() => new Map<string, ProviderUsage>()));
  return Promise.all(readers).then((maps) => new Map(maps.flatMap((map) => [...map])));
}

async function readEngine(config: HundredfoldConfig, name: string, providerUsage: Promise<Map<string, ProviderUsage>>, fresh: boolean): Promise<EngineLimitEngineSnapshot> {
  if (name === "claude") return collectClaudeLimits(config, null, { fresh });
  if (name === "codex") return collectCodexLimits(config);
  if (name === "musecode") return collectMusecodeLimits(config);
  if (name === "antigravity") return collectAntigravity(config, name);
  if (name === "opencode" && meteringConfigured(config)) {
    const metered = collectOpencodeLimits(config) ?? collectUnsupported(config, name, UNSUPPORTED_REASONS.opencode);
    return withEngineUsage(metered, config, await providerUsage);
  }
  if (!UNSUPPORTED_REASONS[name]) return collectUnsupported(config, name, "No limit collector is registered for this engine.");
  const snap = collectUnsupported(config, name, UNSUPPORTED_REASONS[name]);
  return name === "opencode" ? withEngineUsage(snap, config, await providerUsage) : snap;
}

/**
 * One engine's reading, written through to engine health. Engines are read independently, so a caller may
 * run them one after another or side by side.
 */
export async function collectEngineSnapshot(
  config: HundredfoldConfig,
  name: string,
  providerUsage: Promise<Map<string, ProviderUsage>>,
  opts: { fresh?: boolean } = {},
): Promise<EngineLimitEngineSnapshot> {
  if (!getModelRegistry(config)[name]) return unknownEngine(name, nowIso());
  const snap = await readEngine(config, name, providerUsage, opts.fresh === true);
  if (!LIVE_LIMIT_ENGINES.has(name) && snap.status === "live") snap.status = "snapshot";
  // Only a Claude reading carries every bucket the account is limited on (codex's leaves out all but its main
  // bucket), so only it may clear a record; the others record a spent window and nothing more.
  // opencode's readings are metered per provider and recorded under `opencode/<provider>`, never the engine's own key.
  if (name === "claude") noteLimitReading(name, snap);
  else if (name === "opencode") recordOpencodeReadings(config, providerHealthBuckets(snap.buckets, await providerUsage));
  else recordExhaustedWindows(name, snap.windows);
  return snap;
}

export async function collectEngineLimits(
  config: HundredfoldConfig,
  opts: CollectEngineLimitsOptions = {},
): Promise<EngineLimitsResponse> {
  const registry = getModelRegistry(config);
  const names = opts.engine ? [opts.engine] : Object.keys(registry);
  const generatedAt = nowIso();
  const engines: Record<string, EngineLimitEngineSnapshot> = {};
  // The providers' own usage, asked for alongside the other engines' reads: its requests are the slowest thing here.
  const providerUsage = collectProviderUsage(config, names, opts);

  for (const name of names) engines[name] = await collectEngineSnapshot(config, name, providerUsage, { fresh: opts.fresh });

  // Every other Claude account, beside the default one (FR-073). Omitted with a
  // single account, so that response is unchanged (FR-078).
  const claudeAccounts = engines.claude ? await collectClaudeAccounts(config, engines.claude, undefined, { fresh: opts.fresh }) : undefined;
  // And each declared opencode account, read after the meter has written its health.
  const opencodeAccounts = engines.opencode ? collectOpencodeAccounts(config, engines.opencode, { providerUsage: await providerUsage }) : undefined;
  const accounts = { ...(claudeAccounts ? { claude: claudeAccounts } : {}), ...(opencodeAccounts ? { opencode: opencodeAccounts } : {}) };
  // Each engine's login, read from its own store without a turn; an engine that is not in the registry has none.
  const logins = await collectEngineLogins(config, Object.keys(engines).filter((name) => registry[name]));
  return { generatedAt, default: config.engines.default, engines, ...(Object.keys(accounts).length > 0 ? { accounts } : {}), logins };
}
