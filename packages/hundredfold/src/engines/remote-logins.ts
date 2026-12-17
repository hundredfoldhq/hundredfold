import type { CodexLoginFacts, OpencodeCredentialFacts, RemoteClaudeFacts, RemoteLoginFacts, RemoteLoginReader, RemoteLoginRequest } from "../shared/engine-logins.js";
import { cachedRemoteFacts, gatherFacts, probeReachable, shq, sshRun, type RemoteFacts, type SshRunResult } from "./remote-stage.js";

/**
 * What a remote host's engine logins say, over SSH, without a turn and without
 * a secret crossing the network.
 *
 * A small script runs under the host's own Node and prints, per login, only
 * what is needed to judge it: whether a token is present and the expiry dates
 * the credentials state. The tokens themselves are read into that process,
 * inspected and dropped; they are not printed, so they are never in the output
 * this side parses, in a log, or in memory here. The gateway never refreshes
 * anything on the host: a second refresher racing the CLI's own is how a
 * refresh token gets lost.
 *
 * Only a host that answers a probe is read. A sleeping host is not woken to be
 * monitored; it reads as unknown, never as ok or expired.
 */

/** Runs on the remote host, reading the script from stdin. argv[2] is the JSON request
 *  `{claudeDirs, codex, opencode, bins}`. Prints one JSON object and nothing else. */
export const REMOTE_LOGIN_SCRIPT = `
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const cp = require("node:child_process"), crypto = require("node:crypto");
const req = JSON.parse(process.argv[2] || "{}");
const ms = (v) => { const n = typeof v === "number" ? v : (typeof v === "string" ? Date.parse(v) : NaN); return Number.isFinite(n) && n > 0 ? n : undefined; };
const text = (v) => typeof v === "string" && v.trim() !== "";
const env = process.env; // footgun: ok runs on the remote host, which has no gateway config to read it through
function claudeFacts(raw) {
  try {
    const oauth = JSON.parse(raw).claudeAiOauth;
    if (!oauth || typeof oauth !== "object") return { found: true, hasAccess: false, hasRefresh: false };
    return { found: true, hasAccess: text(oauth.accessToken), hasRefresh: text(oauth.refreshToken), accessExpiresAt: ms(oauth.expiresAt), refreshExpiresAt: ms(oauth.refreshTokenExpiresAt) };
  } catch { return null; }
}
function claude(dir) {
  let found = null;
  if (process.platform === "darwin") {
    const suffix = dir ? "-" + crypto.createHash("sha256").update(dir.normalize("NFC")).digest("hex").slice(0, 8) : "";
    try {
      found = claudeFacts(cp.execFileSync("security", ["find-generic-password", "-s", "Claude Code-credentials" + suffix, "-w"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }));
    } catch { found = null; }
  }
  if (!found) {
    try { found = claudeFacts(fs.readFileSync(path.join(dir || path.join(os.homedir(), ".claude"), ".credentials.json"), "utf8")); } catch { found = null; }
  }
  return found || { found: false, hasAccess: false, hasRefresh: false };
}
function codex() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(env.CODEX_HOME || path.join(os.homedir(), ".codex"), "auth.json"), "utf8"));
    const t = parsed.tokens && typeof parsed.tokens === "object" ? parsed.tokens : {};
    return { found: true, mode: typeof parsed.auth_mode === "string" ? parsed.auth_mode : undefined,
      hasApiKey: text(parsed.OPENAI_API_KEY), hasTokens: text(t.access_token) || text(t.refresh_token) || text(t.id_token) };
  } catch (err) { return err && err.code === "ENOENT" ? { found: false } : { found: true, mode: "unreadable" }; }
}
const kind = (t) => t === "oauth" ? "oauth" : (t === "api" || t === "key" ? "api" : "other");
function opencode() {
  const dir = path.join(env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "opencode");
  const seen = new Map();
  try {
    const rows = JSON.parse(cp.execFileSync("sqlite3", ["-readonly", "-json", path.join(dir, "opencode.db"),
      "SELECT integration_id AS provider, json_extract(value, '$.type') AS type, json_extract(value, '$.expires') AS expires FROM credential WHERE integration_id IS NOT NULL ORDER BY COALESCE(active, 0) DESC, time_updated DESC"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }) || "[]");
    for (const r of rows) if (!seen.has(r.provider)) seen.set(r.provider, { provider: r.provider, type: kind(r.type), accessExpiresAt: typeof r.expires === "number" ? r.expires : undefined });
  } catch { /* no sqlite3, no database, or opencode 1.x */ }
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(dir, "auth.json"), "utf8"));
    for (const [provider, v] of Object.entries(legacy)) {
      if (v && typeof v === "object" && !seen.has(provider)) seen.set(provider, { provider, type: kind(v.type), accessExpiresAt: typeof v.expires === "number" ? v.expires : undefined });
    }
  } catch { /* no 1.x file */ }
  return [...seen.values()];
}
// The PATH of a non-interactive ssh is short: also look where the gateway's own host probe does, and beside this Node.
function installed(bins) {
  const home = os.homedir();
  const dirs = [...(env.PATH || "").split(path.delimiter), path.join(home, ".local", "bin"), path.join(home, "bin"),
    path.join(home, ".npm-global", "bin"), "/usr/local/bin", "/opt/homebrew/bin", path.dirname(process.execPath)].filter(Boolean);
  const has = (bin) => dirs.some((dir) => { try { const file = path.join(dir, bin); fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } });
  return Object.entries(bins).filter(([, bin]) => has(bin)).map(([engine]) => engine);
}
const out = { claude: {} };
if (req.bins) out.installed = installed(req.bins);
for (const dir of Array.isArray(req.claudeDirs) ? req.claudeDirs : []) out.claude[dir] = claude(dir);
if (req.codex) out.codex = codex();
if (req.opencode) out.opencode = opencode();
process.stdout.write(JSON.stringify(out));
`;

export interface RemoteLoginsDeps {
  probe: (destination: string) => Promise<boolean>;
  facts: (destination: string) => Promise<RemoteFacts>;
  run: (destination: string, args: string[], opts?: { stdin?: string; timeoutMs?: number }) => Promise<SshRunResult>;
}

const defaultDeps: RemoteLoginsDeps = {
  probe: probeReachable,
  facts: async (destination) => cachedRemoteFacts(destination) ?? await gatherFacts(destination),
  run: sshRun,
};

const asNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function claudeFactsOf(value: unknown): RemoteClaudeFacts | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const access = asNumber(v.accessExpiresAt);
  const refresh = asNumber(v.refreshExpiresAt);
  return {
    found: v.found === true, hasAccess: v.hasAccess === true, hasRefresh: v.hasRefresh === true,
    ...(access !== undefined ? { accessExpiresAt: access } : {}), ...(refresh !== undefined ? { refreshExpiresAt: refresh } : {}),
  };
}

function codexFactsOf(value: unknown): CodexLoginFacts | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  return { found: v.found === true, ...(typeof v.mode === "string" ? { mode: v.mode } : {}), hasApiKey: v.hasApiKey === true, hasTokens: v.hasTokens === true };
}

function opencodeFactsOf(value: unknown): OpencodeCredentialFacts[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry): OpencodeCredentialFacts[] => {
    if (typeof entry !== "object" || entry === null || typeof (entry as { provider?: unknown }).provider !== "string") return [];
    const e = entry as { provider: string; type?: unknown; accessExpiresAt?: unknown };
    const type = e.type === "oauth" || e.type === "api" ? e.type : "other";
    const expires = asNumber(e.accessExpiresAt);
    return [{ provider: e.provider, type, ...(expires !== undefined ? { accessExpiresAt: expires } : {}) }];
  });
}

function claudeFactsByDir(raw: unknown, dirs: string[]): Record<string, RemoteClaudeFacts> {
  const claude: Record<string, RemoteClaudeFacts> = {};
  const byDir = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  for (const dir of dirs) {
    const found = claudeFactsOf(byDir[dir]);
    if (found) claude[dir] = found;
  }
  return claude;
}

/** The reported engines, kept to the names that were asked about. */
function installedOf(value: unknown, bins: Record<string, string> | undefined): string[] | undefined {
  if (!bins || !Array.isArray(value)) return undefined;
  return value.filter((name): name is string => typeof name === "string" && Object.hasOwn(bins, name));
}

/** The script's output, kept to the shape this side understands. Anything else is dropped, so a misbehaving host cannot smuggle a field through. */
export function remoteLoginFactsFromOutput(stdout: string, request: RemoteLoginRequest): RemoteLoginFacts | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const raw = parsed as { claude?: unknown; codex?: unknown; opencode?: unknown; installed?: unknown };
  const codex = request.codex ? codexFactsOf(raw.codex) : undefined;
  const opencode = request.opencode ? opencodeFactsOf(raw.opencode) : undefined;
  const installed = installedOf(raw.installed, request.bins);
  return { claude: claudeFactsByDir(raw.claude, request.claudeDirs), ...(codex ? { codex } : {}), ...(opencode ? { opencode } : {}), ...(installed ? { installed } : {}) };
}

export async function readRemoteLogins(request: RemoteLoginRequest, deps: RemoteLoginsDeps = defaultDeps): Promise<RemoteLoginFacts | undefined> {
  try {
    if (!await deps.probe(request.destination)) return undefined;
    const facts = await deps.facts(request.destination);
    const args = JSON.stringify({ claudeDirs: request.claudeDirs, codex: request.codex, opencode: request.opencode, bins: request.bins });
    const res = await deps.run(request.destination, [`${shq(facts.nodeBin)} - ${shq(args)}`], { stdin: REMOTE_LOGIN_SCRIPT, timeoutMs: 15_000 });
    return res.code === 0 ? remoteLoginFactsFromOutput(res.stdout, request) : undefined;
  } catch {
    return undefined;
  }
}

/** A reading this fresh is served without asking the host again. */
export const REMOTE_LOGIN_TTL_MS = 60_000;
/** How long a request waits for a host's very first reading, so a slow host is never what stalls the Engines page.
 *  Past it the host reads "pending", not unreachable: it has not been asked yet in full, and the next refresh has the answer. */
export const REMOTE_LOGIN_FIRST_READ_BUDGET_MS = 3_000;

type Result = RemoteLoginFacts | "pending" | undefined;
const results = new Map<string, { result: Result; at: number }>();
const inFlight = new Map<string, Promise<Result>>();

function cacheKey(request: RemoteLoginRequest): string {
  return JSON.stringify([request.destination, [...request.claudeDirs].sort(), request.codex, request.opencode]);
}

/** Stale-while-revalidate, one SSH read per host at a time, like the account usage reader. */
export function cachedRemoteLoginReader(read: RemoteLoginReader = (request) => readRemoteLogins(request), budgetMs: number = REMOTE_LOGIN_FIRST_READ_BUDGET_MS): RemoteLoginReader {
  return async (request, opts) => {
    const key = cacheKey(request);
    const cached = results.get(key);
    if (cached && Date.now() - cached.at < REMOTE_LOGIN_TTL_MS && !(opts?.wait && opts.fresh)) return cached.result;
    let running = inFlight.get(key);
    if (!running) {
      running = read(request)
        .catch((): Result => undefined)
        .then((result) => { results.set(key, { result, at: Date.now() }); return result; })
        .finally(() => inFlight.delete(key));
      inFlight.set(key, running);
    }
    if (opts?.wait) return running;
    if (cached) return cached.result;
    let timer: NodeJS.Timeout | undefined;
    const waiting = new Promise<Result>((resolve) => { timer = setTimeout(() => resolve("pending"), budgetMs); timer.unref?.(); });
    return Promise.race([running, waiting]).finally(() => clearTimeout(timer));
  };
}

/** Test seam. */
export function clearRemoteLoginCache(): void {
  results.clear();
  inFlight.clear();
}

export const remoteLoginReader: RemoteLoginReader = cachedRemoteLoginReader();
