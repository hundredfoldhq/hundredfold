import { lastAccountReading, rememberAccountReading } from "../shared/account-readings.js";
import { recordClaudeUsageSample, usageHistoryPath } from "../shared/claude-usage-history.js";
import { clearContradictedHealth } from "../shared/engine-health-clear.js";
import { CLAUDE_ALTERNATE_AUTH_ENV, CLAUDE_CONTROL_ARGS, CLAUDE_USAGE_TEXT_ARGS, claudeControlRequestLine, controlResponseInOutput } from "../shared/claude-cli-control.js";
import { rateLimitsFromControlResponse, usageFromTextOutput } from "../shared/claude-cli-usage.js";
import { windowsFromClaudeUsage } from "../shared/engine-limits-claude-usage.js";
import type { ClaudeAccountInfo, RemoteAccountReader } from "../shared/engine-limits-accounts.js";
import type { EngineLimitEngineSnapshot } from "../shared/types.js";
import { cachedRemoteFacts, gatherFacts, probeReachable, shq, sshRun, type RemoteFacts, type SshRunResult } from "./remote-stage.js";

/**
 * A remote Claude account's live reading (spec FR-072). Remote sessions write
 * no status line back to the gateway, so the gateway reads the account itself,
 * on the same refresh as the local ones:
 *
 * - **The usage**, from the host's own Claude CLI over SSH, under the account's
 *   `CLAUDE_CONFIG_DIR`: the CLI holds the login and talks to Anthropic, and
 *   prints the account's rate limits. The gateway never reads the host's token,
 *   never has it on this machine, and never sends it anywhere. A host whose CLI
 *   cannot answer has no reading, and shows as unavailable.
 * - **The plan**, from `claude auth status` over SSH under the same directory.
 * - **Only when the host is awake.** A host that does not answer the probe is
 *   not woken for monitoring; its card shows the last reading and its age.
 */

const USAGE_REQUEST_ID = "hundredfold-usage";

export interface RemoteAccountUsageDeps {
  probe: (destination: string) => Promise<boolean>;
  facts: (destination: string) => Promise<RemoteFacts>;
  run: (destination: string, args: string[], opts?: { stdin?: string; timeoutMs?: number }) => Promise<SshRunResult>;
  now: () => number;
}

const defaultDeps: RemoteAccountUsageDeps = {
  probe: probeReachable,
  facts: async (destination) => cachedRemoteFacts(destination) ?? await gatherFacts(destination),
  run: sshRun,
  now: Date.now,
};

/** Starts the host's CLI as the account's own login and as nothing else: the host's login shell may export another
 *  account's token, an API key or a config dir, any of which would make the CLI report on that instead. */
function envPrefix(configDir: string | undefined): string {
  const unset = ["CLAUDE_CODE_OAUTH_TOKEN", ...CLAUDE_ALTERNATE_AUTH_ENV, ...(configDir ? [] : ["CLAUDE_CONFIG_DIR"])];
  return `env ${unset.map((name) => `-u ${name}`).join(" ")} ${configDir ? `CLAUDE_CONFIG_DIR=${shq(configDir)} ` : ""}`;
}

/** How long the host's CLI may run before the host itself ends it; the ssh client's own timeout is longer, and ending
 *  that client does not signal a process on the far side. */
const HOST_WATCHDOG_SECONDS = 25;

async function remotePlan(deps: RemoteAccountUsageDeps, destination: string, facts: RemoteFacts, configDir: string | undefined): Promise<string | undefined> {
  if (!facts.claudeBin) return undefined;
  const res = await deps.run(destination, [`${envPrefix(configDir)}${shq(facts.claudeBin)} auth status`], { timeoutMs: 15_000 });
  if (res.code !== 0) return undefined;
  try {
    const parsed = JSON.parse(res.stdout) as { subscriptionType?: unknown; authMethod?: unknown };
    const plan = parsed.subscriptionType ?? parsed.authMethod;
    return typeof plan === "string" && plan ? plan : undefined;
  } catch {
    return undefined;
  }
}

function base(nowMs: number): EngineLimitEngineSnapshot {
  return { name: "claude", available: true, status: "static", source: "claude cli usage (over ssh)", refreshedAt: new Date(nowMs).toISOString(), models: [] };
}

/** What a host that did not answer shows: its last reading, marked stale, or
 *  a plain "no reading". Never a reason to wake it. */
function asleep(account: string): EngineLimitEngineSnapshot {
  const last = lastAccountReading(account);
  if (last) return { ...last.snapshot, stale: true };
  return { ...base(Date.now()), unsupportedReason: "The host is asleep or unreachable, and has not been read yet; it is not woken to be read." };
}

async function isAwake(deps: RemoteAccountUsageDeps, destination: string): Promise<boolean> {
  try {
    return await deps.probe(destination);
  } catch {
    return false;
  }
}

/**
 * The command that runs the host's Claude CLI under the account's login in a scratch directory, ends it after
 * {@link HOST_WATCHDOG_SECONDS} whatever it is doing, and removes the directory. Its stdin (the request) is passed on.
 */
function remoteCliCommand(facts: RemoteFacts, configDir: string | undefined, args: readonly string[]): string {
  const run = `${envPrefix(configDir)}${shq(facts.claudeBin ?? "claude")} ${args.map(shq).join(" ")}`;
  const script = [
    'd=$(mktemp -d) || exit 1; cd "$d" || exit 1',
    // A background command's stdin is /dev/null unless it is given one it already holds: keep the request on fd 3.
    `exec 3<&0; ${run} <&3 3<&- & p=$!; exec 3<&-`,
    `(sleep ${HOST_WATCHDOG_SECONDS}; kill $p; sleep 1; kill -9 $p) >/dev/null 2>&1 & w=$!`,
    'wait $p; rc=$?; kill $w 2>/dev/null; cd /; rm -rf "$d"; exit $rc',
  ].join("; ");
  return `sh -c ${shq(script)}`;
}

/** The account's `rate_limits` from the host's CLI, or undefined: the CLI is missing, not signed in, or answers with something unrecognised. */
async function remoteUsage(deps: RemoteAccountUsageDeps, host: { destination: string; facts: RemoteFacts; configDir: string | undefined }, nowMs: number, env: NodeJS.ProcessEnv = process.env): Promise<Record<string, unknown> | undefined> {
  const { destination, facts, configDir } = host;
  if (env.HUNDREDFOLD_CLAUDE_USAGE_API === "off" || !facts.claudeBin) return undefined;
  const control = await deps.run(destination, [remoteCliCommand(facts, configDir, CLAUDE_CONTROL_ARGS)], {
    stdin: claudeControlRequestLine(USAGE_REQUEST_ID, "get_usage"),
    timeoutMs: 30_000,
  });
  const answer = control.code === 0 ? controlResponseInOutput(control.stdout, USAGE_REQUEST_ID) : undefined;
  if (answer?.ok) return rateLimitsFromControlResponse(answer.response);
  if (answer?.reason !== "unsupported") return undefined;
  // A release that does not know the request still prints the usage screen as text.
  const text = await deps.run(destination, [remoteCliCommand(facts, configDir, CLAUDE_USAGE_TEXT_ARGS)], { timeoutMs: 30_000 });
  return text.code === 0 ? usageFromTextOutput(text.stdout, nowMs) : undefined;
}

/** A host that answered: read its login's usage and plan. */
async function readAwake(deps: RemoteAccountUsageDeps, account: ClaudeAccountInfo, destination: string): Promise<EngineLimitEngineSnapshot> {
  const nowMs = deps.now();
  const configDir = account.remote?.configDir;
  let facts: RemoteFacts;
  try {
    facts = await deps.facts(destination);
  } catch {
    return { ...base(nowMs), unsupportedReason: "The host answered, but its toolchain could not be read." };
  }
  const [usage, accountPlan] = await Promise.all([
    remoteUsage(deps, { destination, facts, configDir }, nowMs),
    remotePlan(deps, destination, facts, configDir),
  ]);
  const windows = usage ? windowsFromClaudeUsage(usage) : [];
  if (windows.length === 0) {
    return { ...base(nowMs), accountPlan, unsupportedReason: "No live reading: the host's Claude CLI did not report usage. It may not be signed in, or its login may have expired." };
  }
  const live: EngineLimitEngineSnapshot = { ...base(nowMs), status: "live", accountPlan, windows };
  rememberAccountReading(account.key, live, nowMs);
  recordClaudeUsageSample(live, nowMs, usageHistoryPath(account.key));
  clearContradictedHealth(account.key, windows, nowMs);
  return live;
}

export async function readRemoteAccountUsage(
  account: ClaudeAccountInfo,
  deps: RemoteAccountUsageDeps = defaultDeps,
): Promise<{ snapshot: EngineLimitEngineSnapshot; reachable: boolean }> {
  const destination = account.remote?.destination;
  if (!destination || !await isAwake(deps, destination)) return { snapshot: asleep(account.key), reachable: false };
  return { snapshot: await readAwake(deps, account, destination), reachable: true };
}

type RemoteResult = { snapshot: EngineLimitEngineSnapshot; reachable: boolean };

/** A reading this fresh is served without asking the host again. */
export const REMOTE_READING_TTL_MS = 60_000;
/** How long a request waits for an account's very first reading. The Limits
 *  page gives up on a request after 8 seconds, and a probe of a sleeping host
 *  alone can take ten, so a slow host is never what makes the page time out. */
export const REMOTE_FIRST_READ_BUDGET_MS = 3_000;

const results = new Map<string, { result: RemoteResult; at: number }>();
const inFlight = new Map<string, Promise<RemoteResult>>();

function refresh(account: ClaudeAccountInfo, read: (account: ClaudeAccountInfo) => Promise<RemoteResult>): Promise<RemoteResult> {
  const running = inFlight.get(account.key);
  if (running) return running;
  const next = read(account)
    .then((result) => { results.set(account.key, { result, at: Date.now() }); return result; })
    .finally(() => inFlight.delete(account.key));
  inFlight.set(account.key, next);
  return next;
}

/**
 * The reader the Engines page, the background refresh and the board walk use:
 * stale-while-revalidate, one SSH read per account at a time. A cached result
 * under a minute old is served as it is; an older one is served at once while
 * a fresh read runs behind it; with none yet, the caller waits up to
 * {@link REMOTE_FIRST_READ_BUDGET_MS} and otherwise sees "not read yet". A
 * caller that passes `wait` gets the read itself, however long it takes.
 */
export function cachedRemoteAccountReader(
  read: (account: ClaudeAccountInfo) => Promise<RemoteResult> = (account) => readRemoteAccountUsage(account),
  budgetMs: number = REMOTE_FIRST_READ_BUDGET_MS,
): RemoteAccountReader {
  return async (_config, account, opts) => {
    const cached = results.get(account.key);
    const current = cached && Date.now() - cached.at < REMOTE_READING_TTL_MS;
    if (cached && current && !(opts?.wait && opts.fresh)) return cached.result;
    const fresh = refresh(account, read).catch(() => ({ snapshot: asleep(account.key), reachable: false }));
    if (opts?.wait) return fresh;
    if (cached) return cached.result;
    let timer: NodeJS.Timeout | undefined;
    const waiting = new Promise<RemoteResult>((resolve) => {
      timer = setTimeout(() => resolve({
        snapshot: { ...base(Date.now()), unsupportedReason: "The host is being read for the first time; its reading appears on the next refresh." },
        reachable: true,
      }), budgetMs);
      timer.unref?.();
    });
    return Promise.race([fresh, waiting]).finally(() => clearTimeout(timer));
  };
}

/** Test seam. */
export function clearRemoteAccountReaderCache(): void {
  results.clear();
  inFlight.clear();
}

export const remoteAccountReader: RemoteAccountReader = cachedRemoteAccountReader();
