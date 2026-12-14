import fs from "node:fs";
import { remoteClaudeOutageScope } from "./claude-auth-scope.js";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { claudeLoginHint, classifyClaudeCredentials, parseClaudeCredentials, readClaudeCredentialStatus, type ClaudeCredentialStatus } from "./claude-auth.js";
import { readMacosKeychainCredentials } from "./claude-models.js";
import { activeClaudeAuthOutage, CLAUDE_REFRESH_EXPIRY_WARNING_MS, LOCAL_CLAUDE_AUTH_SCOPE } from "./claude-auth-outage.js";
import { claudeKeychainService, type ClaudeProfile } from "./claude-profile.js";
import { fallbackEngines } from "./engine-limits-configured.js";
import { engineAvailable, engineBinaries, engineSupportsRemote, isKnownEngine, REMOTE_ENGINE_NAMES } from "./models.js";
import { readEngineHealth, type EngineHealthReading } from "./engine-health.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "./engine-account.js";
import { rosterClaudeAccounts, rosterEmployees, type ClaudeAccountInfo, type RemoteReadOptions } from "./engine-limits-accounts.js";
import { opencodeDatabasePath } from "./opencode-subscription.js";
import { isRemoteTarget, sshDestination } from "./remote-target.js";
import type { Employee, HundredfoldConfig } from "./types.js";

/**
 * Whether each engine's login still works, and when it stops, read without
 * spending a turn and without refreshing anything.
 *
 * One record per login: an engine, the profile or account it runs as, and the
 * host it is signed in on. The state is what the login itself says — the
 * credentials file, the credential table — plus the one thing only a refused
 * request can tell, recorded by the engine-health store and the auth ledger.
 *
 * - **ok**: the login works as far as anything states.
 * - **expiring**: the login ends inside the warning window, and says when.
 * - **expired**: the login has ended or was never made on a host that keeps one.
 * - **refused**: a request on it was refused as unauthenticated.
 * - **unknown**: nothing readable states a verdict — a host that did not answer,
 *   a login kept in a keyring, an engine whose credentials this module does not read.
 *
 * `expiresAt` is set ONLY when the engine states the end of the login. Access
 * tokens that the engine renews itself (hours) and API keys (no expiry) never
 * get a date: nothing is estimated, so a date on the page is a date a file said.
 * No token, key or refresh secret is returned, logged or stored from here; the
 * readers pick the type and the expiry out of each credential and drop the rest.
 */

export type EngineLoginState = "ok" | "expiring" | "expired" | "refused" | "unknown";
export type EngineLoginAuth = "oauth" | "api-key" | "env" | "unknown";

export interface EngineLogin {
  /** Stable identity: the ledger and the page key on it. `claude`, `claude:<profile>`, `codex`, `opencode/<provider>`, plus `@<destination>` on a remote host. */
  key: string;
  engine: string;
  /** The profile, account or provider the login is for; the engine's own name for its one login. */
  account: string;
  /** The machine the login lives on. */
  host: string;
  location: "local" | "remote";
  auth: EngineLoginAuth;
  state: EngineLoginState;
  /** ISO. The end of the login, only when the engine states one. */
  expiresAt?: string;
  /** ISO. When this reading was taken. */
  checkedAt: string;
  /** Set by the gateway's limits feed when this row is not current: fixed copy saying why. */
  outOfDate?: string;
  /** One plain sentence: what the reading says, and for an unknown, why. */
  detail: string;
  /** How to renew it, phrased for the host it must run on. */
  renew: string;
  /** Something shows a sign-in was made: a stored credential, a key in the environment, or a request on it that was refused. */
  signedIn?: true;
}

/** Warn this far ahead of a stated expiry: the Claude warning's window, so there is one number to remember. */
export const LOGIN_EXPIRY_WARNING_MS = CLAUDE_REFRESH_EXPIRY_WARNING_MS;

/** The ledger scope a non-Claude login's refusals are kept under, beside the Claude scopes in the same file. */
export function loginOutageScope(key: string): string {
  return `login:${key}`;
}

/** The key of a login on a remote host. */
export function remoteLoginKey(base: string, destination: string): string {
  return `${base}@${destination}`;
}

function hostName(): string {
  try {
    return os.hostname();
  } catch {
    return "the gateway host";
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

type Verdict = Pick<EngineLogin, "auth" | "state" | "detail"> & { expiresAt?: string };

const SIGNED_IN = { signedIn: true } as const;

const dated = (ms: number | undefined): { expiresAt?: string } => (ms === undefined ? {} : { expiresAt: iso(ms) });

/** What the credentials alone say about a Claude login. Pure. */
export function claudeLoginVerdict(status: Pick<ClaudeCredentialStatus, "state" | "refreshExpiresAt" | "path">, now: Date): Verdict {
  switch (status.state) {
    case "env":
      return { auth: "env", state: "ok", detail: "Signed in by a token in the gateway's environment; no expiry is stated." };
    case "refresh-expired":
      return { auth: "oauth", state: "expired", ...dated(status.refreshExpiresAt), detail: "The login expired and cannot be refreshed." };
    case "missing":
      return { auth: "oauth", state: "expired", detail: `No credentials${status.path ? ` at ${status.path}` : ""}: Claude Code is not signed in.` };
    case "unknown":
      return { auth: "unknown", state: "unknown", detail: "The credentials carry no OAuth login this reader understands (an API key, or a store it cannot read)." };
    default:
      return oauthVerdict(status.refreshExpiresAt, now.getTime());
  }
}

/** A signed-in OAuth login: ok, expiring inside the window, or past the refresh token's stated end. */
function oauthVerdict(refreshExpiresAt: number | undefined, at: number): Verdict {
  if (refreshExpiresAt === undefined) {
    return { auth: "oauth", state: "ok", detail: "Signed in; the credentials state no login expiry. Claude Code refreshes the access token itself." };
  }
  if (refreshExpiresAt <= at) {
    // A live access token can outlast the refresh token: it works this minute and cannot be renewed.
    return { auth: "oauth", state: "expired", ...dated(refreshExpiresAt), detail: "The login's refresh token has expired; the access token still on disk is the last one it will mint." };
  }
  const soon = refreshExpiresAt - at <= LOGIN_EXPIRY_WARNING_MS;
  return {
    auth: "oauth", state: soon ? "expiring" : "ok", ...dated(refreshExpiresAt),
    detail: soon ? "The login's refresh token expires soon." : "Signed in; Claude Code refreshes the access token itself.",
  };
}

/** The Claude Code credentials of a local profile, from its file or, on macOS, its Keychain item. */
async function localClaudeStatus(profile: ClaudeProfile, now: Date): Promise<ClaudeCredentialStatus> {
  if (process.platform === "darwin") {
    const raw = await readMacosKeychainCredentials(claudeKeychainService(profile));
    if (raw) return { ...classifyClaudeCredentials(parseClaudeCredentials(raw), now.getTime()), path: "macOS Keychain" };
  }
  return readClaudeCredentialStatus({ now: now.getTime(), ...(profile ? { configDir: profile.dir, env: {} } : {}) });
}

/** The scope the Claude outage ledger keeps this account under (`claudeAuthScope`). */
export function claudeOutageScope(info: Pick<ClaudeAccountInfo, "key" | "profile" | "remote">): string {
  if (info.remote) return remoteClaudeOutageScope(info.remote.destination, info.remote.configDir);
  return info.profile ? `${LOCAL_CLAUDE_AUTH_SCOPE}:${info.profile.key}` : LOCAL_CLAUDE_AUTH_SCOPE;
}

/** A login the outage ledger holds open is refused whatever its credentials say: the CLI tried and was told no. */
function refusedByLedger(login: EngineLogin, scope: string): EngineLogin {
  const outage = activeClaudeAuthOutage(scope);
  if (!outage || login.state === "expired") return login;
  return { ...login, signedIn: true, state: "refused", detail: `Claude Code was refused as unauthenticated (${outage.lastReason}) since ${outage.since}.` };
}

function claudeRenew(host: string, configDir: string | undefined, remote: boolean): string {
  return remote
    ? `run \`claude auth login\` on ${host}${configDir ? ` with CLAUDE_CONFIG_DIR=${configDir}` : ""} as the user the sessions run as`
    : claudeLoginHint(host, configDir);
}

export async function readLocalClaudeLogin(info: Pick<ClaudeAccountInfo, "key" | "label" | "profile" | "remote">, now: Date): Promise<EngineLogin> {
  const host = hostName();
  const status = await localClaudeStatus(info.profile, now).catch((): ClaudeCredentialStatus => ({ state: "unknown" }));
  const verdict = claudeLoginVerdict(status, now);
  return refusedByLedger({
    key: info.key, engine: "claude", account: info.profile ? info.label : "default", host, location: "local",
    ...verdict, ...(status.state === "missing" ? {} : SIGNED_IN), checkedAt: now.toISOString(), renew: claudeRenew(host, info.profile?.dir, false),
  }, claudeOutageScope(info));
}

/** What a remote host's script reported about one Claude profile directory. */
export interface RemoteClaudeFacts {
  found: boolean;
  hasAccess: boolean;
  hasRefresh: boolean;
  accessExpiresAt?: number;
  refreshExpiresAt?: number;
}

export function remoteClaudeLogin(
  info: Pick<ClaudeAccountInfo, "key" | "label" | "profile" | "remote">,
  host: string,
  facts: RemoteClaudeFacts | undefined,
  now: Date,
  unread: string = UNREACHABLE,
): EngineLogin {
  const base = { key: info.key, engine: "claude", account: info.remote?.configDir ? info.label : "default", host, location: "remote" as const, checkedAt: now.toISOString(), renew: claudeRenew(host, info.remote?.configDir, true) };
  if (!facts) {
    const seen = info.remote ? signedInBefore(info.remote.destination, (last) => last.claude[info.remote!.configDir ?? ""]?.found === true) : {};
    return { ...base, ...seen, auth: "unknown", state: "unknown", detail: unread };
  }
  // No credentials file is not "signed out": a remote session may authenticate by an environment token, which cannot be read from here.
  if (!facts.found) return refusedByLedger({ ...base, auth: "unknown", state: "unknown", detail: "No Claude credentials file on the host. Claude Code may authenticate there by an environment token, which is not read from here." }, claudeOutageScope(info));
  // The same verdict the local reader reaches, from the same classifier; the host reported presence, never the secrets.
  const classified = classifyClaudeCredentials({
    ...(facts.hasAccess ? { accessToken: "present" } : {}),
    ...(facts.hasRefresh ? { refreshToken: "present" } : {}),
    accessExpiresAt: facts.accessExpiresAt,
    refreshExpiresAt: facts.refreshExpiresAt,
  }, now.getTime());
  return refusedByLedger({ ...base, ...claudeLoginVerdict(classified, now), ...SIGNED_IN, checkedAt: now.toISOString() }, claudeOutageScope(info));
}

export const UNREACHABLE = "The host did not answer, so its login was not read; it is not woken to be read.";
export const FIRST_READ_PENDING = "The host is being read for the first time; its login appears on the next refresh.";

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

export interface CodexLoginFacts {
  found: boolean;
  /** `auth_mode`: how the CLI signed in. */
  mode?: string;
  hasApiKey?: boolean;
  hasTokens?: boolean;
}

export function codexLoginVerdict(facts: CodexLoginFacts): Pick<EngineLogin, "auth" | "state" | "detail"> {
  if (!facts.found) {
    return { auth: "unknown", state: "unknown", detail: "No auth.json in the Codex home; Codex may keep its login in the OS keyring, which is not read." };
  }
  if (facts.mode === "unreadable") return { auth: "unknown", state: "unknown", detail: "auth.json could not be parsed, so the login was not read." };
  if (facts.mode === "apikey" || (facts.hasApiKey && !facts.hasTokens)) {
    return { auth: "api-key", state: "ok", detail: "Signed in with an API key; no expiry is stated." };
  }
  if (facts.hasTokens) {
    return { auth: "oauth", state: "ok", detail: "Signed in with ChatGPT; Codex renews its access token itself and states no login expiry." };
  }
  return { auth: "unknown", state: "expired", detail: "auth.json holds no login: Codex is signed out." };
}

function codexHome(env: NodeJS.ProcessEnv): string {
  return env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
}

/** The shape of Codex's auth.json, with no secret kept. */
export function codexFactsFromAuthJson(raw: string): CodexLoginFacts {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const tokens = parsed?.tokens;
    const hasTokens = typeof tokens === "object" && tokens !== null && !Array.isArray(tokens)
      && ["access_token", "refresh_token", "id_token"].some((field) => typeof (tokens as Record<string, unknown>)[field] === "string" && (tokens as Record<string, string>)[field] !== "");
    const key = parsed?.OPENAI_API_KEY;
    return {
      found: true,
      ...(typeof parsed?.auth_mode === "string" ? { mode: parsed.auth_mode } : {}),
      hasApiKey: typeof key === "string" && key.trim() !== "",
      hasTokens,
    };
  } catch {
    return { found: true, mode: "unreadable" };
  }
}

/** Opaque identity of the auth file, for noticing a new login: size and mtime, never content. */
export function localCodexFingerprint(env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const stat = fs.statSync(path.join(codexHome(env), "auth.json"));
    return `${stat.size}:${Math.floor(stat.mtimeMs)}`;
  } catch {
    return undefined;
  }
}

export function readLocalCodexFacts(env: NodeJS.ProcessEnv = process.env): CodexLoginFacts {
  try {
    return codexFactsFromAuthJson(fs.readFileSync(path.join(codexHome(env), "auth.json"), "utf-8"));
  } catch {
    return { found: false };
  }
}

// ---------------------------------------------------------------------------
// opencode
// ---------------------------------------------------------------------------

/** One stored opencode credential: its provider and kind, and the end of an OAuth access token, never the secret. */
export interface OpencodeCredentialFacts {
  provider: string;
  type: "oauth" | "api" | "other";
  /** unix ms. An OAuth access token's expiry: opencode renews it, so it is not the login's end. */
  accessExpiresAt?: number;
}

function credentialKind(type: unknown): OpencodeCredentialFacts["type"] {
  if (type === "oauth") return "oauth";
  return type === "api" || type === "key" ? "api" : "other";
}

export function opencodeFactsFromAuthJson(raw: string): OpencodeCredentialFacts[] {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.entries(parsed).flatMap(([provider, value]) => {
      if (typeof value !== "object" || value === null) return [];
      const entry = value as Record<string, unknown>;
      return [{ provider, type: credentialKind(entry.type), ...(typeof entry.expires === "number" ? { accessExpiresAt: entry.expires } : {}) }];
    });
  } catch {
    return [];
  }
}

/** opencode 2.x: the `credential` table. Only the type and the expiry are selected; the secret column never leaves SQLite. */
function opencodeFactsFromDatabase(file: string): OpencodeCredentialFacts[] {
  if (!fs.existsSync(file)) return [];
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 500 });
    const rows = db
      .prepare("SELECT integration_id AS provider, json_extract(value, '$.type') AS type, json_extract(value, '$.expires') AS expires FROM credential WHERE integration_id IS NOT NULL ORDER BY COALESCE(active, 0) DESC, time_updated DESC")
      .all() as { provider: string; type: unknown; expires: unknown }[];
    return rows.map((row) => ({ provider: row.provider, type: credentialKind(row.type), ...(typeof row.expires === "number" ? { accessExpiresAt: row.expires } : {}) }));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* best effort */ }
  }
}

export function readLocalOpencodeFacts(env: NodeJS.ProcessEnv = process.env): OpencodeCredentialFacts[] {
  const database = opencodeDatabasePath(env);
  const stored = opencodeFactsFromDatabase(database);
  let legacy: OpencodeCredentialFacts[] = [];
  try {
    legacy = opencodeFactsFromAuthJson(fs.readFileSync(path.join(path.dirname(database), "auth.json"), "utf-8"));
  } catch { /* no 1.x file */ }
  const seen = new Set<string>();
  // The database is what 2.x reads; an auth.json left behind from 1.x only fills a provider it lacks.
  return [...stored, ...legacy].filter((fact) => !seen.has(fact.provider) && seen.add(fact.provider));
}

export function opencodeLoginVerdict(fact: OpencodeCredentialFacts): Pick<EngineLogin, "auth" | "state" | "detail"> {
  if (fact.type === "oauth") return { auth: "oauth", state: "ok", detail: "Signed in with OAuth; opencode renews its access token itself and states no login expiry." };
  if (fact.type === "api") return { auth: "api-key", state: "ok", detail: "API key; no expiry is stated. It is flagged only if a request is refused." };
  return { auth: "unknown", state: "unknown", detail: "A credential of a kind this reader does not interpret." };
}

/** The refusal opencode's health store holds for a provider on `host`: its records name the machine they are about, this one included. */
function opencodeRefusal(health: EngineHealthReading, provider: string, host: string) {
  const record = health[`opencode/${provider}`];
  if (!record || record.failureClass !== "auth" || record.state === "ok") return undefined;
  return record.host === undefined || record.host === host ? record : undefined;
}

// ---------------------------------------------------------------------------
// The set
// ---------------------------------------------------------------------------

function refusedBy(login: EngineLogin, reason: string, since: string | undefined): EngineLogin {
  if (login.state === "expired") return login;
  return { ...login, ...SIGNED_IN, state: "refused", detail: `A request was refused as unauthenticated${since ? ` at ${since}` : ""}: ${reason}.` };
}

/**
 * A login whose requests were refused reads as refused, unless its credentials are not the ones that failed:
 * someone has logged in since. Only an outage that a request opened counts; one the watcher opened from what
 * the credentials say (signed out) is that same reading again, so the file alone decides when it ends.
 */
function refusedIfLedger(login: EngineLogin, fingerprint?: string): EngineLogin {
  const outage = activeClaudeAuthOutage(loginOutageScope(login.key));
  if (!outage || outage.failures === 0) return login;
  if (fingerprint !== undefined && outage.credentialFingerprint !== undefined && outage.credentialFingerprint !== fingerprint) return login;
  return refusedBy(login, outage.lastReason, outage.since);
}

/** What the gateway asks a remote host for, in one ssh read. */
export interface RemoteLoginRequest {
  destination: string;
  /** Claude profile directories to read; "" is the host's default login. */
  claudeDirs: string[];
  codex: boolean;
  opencode: boolean;
  /** Engine name to CLI name: which of these the host has installed is reported back. */
  bins?: Record<string, string>;
}

export interface RemoteLoginFacts {
  claude: Record<string, RemoteClaudeFacts>;
  codex?: CodexLoginFacts;
  opencode?: OpencodeCredentialFacts[];
  /** The engines whose CLI the host has. Absent: the reader did not look. */
  installed?: string[];
}

/** Reads the remote hosts' logins; registered at boot because the shared layer cannot reach ssh. */
export type RemoteLoginReader = (request: RemoteLoginRequest, opts?: RemoteReadOptions) => Promise<RemoteLoginFacts | "pending" | undefined>;

let remoteReader: RemoteLoginReader | undefined;

export function registerRemoteLoginReader(reader: RemoteLoginReader | undefined): void {
  remoteReader = reader;
  lastAnswers.clear();
}

/** What each host last answered, so one that stops answering does not take its engines with it. */
const lastAnswers = new Map<string, RemoteLoginFacts>();

interface RemoteHost { destination: string; host: string; /** The engines employees there can put a turn on. */ runs: Set<string> }

/** The engines an employee's turns can land on a remote host with: its own, and those of its chain (or the one it
 *  inherits) that can run there. A chain link with no remote support is never handed a remote employee's work. */
function enginesRunBy(employee: Employee, config: HundredfoldConfig): Set<string> {
  const engine = employee.engine ?? config.engines.default;
  const inherited = (config.engines as unknown as Record<string, { fallback?: unknown } | undefined>)[engine]?.fallback;
  return new Set([engine, ...[...fallbackEngines(employee.fallback ?? inherited)].filter(engineSupportsRemote)]);
}

/** Every host employees run on, with what they run there. A declared remote Claude account is a host claude runs on. */
function remoteHostsOf(config: HundredfoldConfig, employees: Employee[], claudeAccounts: ClaudeAccountInfo[]): RemoteHost[] {
  const hosts = new Map<string, RemoteHost>();
  const at = (destination: string, host: string): RemoteHost => {
    const found = hosts.get(destination) ?? { destination, host, runs: new Set<string>() };
    hosts.set(destination, found);
    return found;
  };
  for (const employee of employees) {
    if (!isRemoteTarget(employee)) continue;
    const { runs } = at(sshDestination(employee), employee.remoteHost);
    for (const engine of enginesRunBy(employee, config)) runs.add(engine);
  }
  for (const info of claudeAccounts) {
    if (info.remote && info.location.kind === "remote") at(info.remote.destination, info.location.host).runs.add("claude");
  }
  return [...hosts.values()];
}

export interface CollectEngineLoginsOptions {
  now?: Date;
  /** Test seams. */
  onGateway?: (engine: string) => boolean;
  health?: EngineHealthReading;
  employees?: Employee[];
  claudeAccounts?: ClaudeAccountInfo[];
  env?: NodeJS.ProcessEnv;
  /** How remote hosts are read; see {@link RemoteReadOptions}. */
  remoteRead?: RemoteReadOptions;
}

interface Collection {
  now: Date;
  env: NodeJS.ProcessEnv;
  health: EngineHealthReading;
  local: string;
  config: HundredfoldConfig;
  employees: Employee[];
  claudeAccounts: ClaudeAccountInfo[];
  onGateway: (engine: string) => boolean;
  hosts: RemoteHost[];
  /** What each asked host said; undefined when it did not answer, "pending" while its first read is under way. */
  remote: Map<string, RemoteLoginFacts | "pending" | undefined>;
}

/** What an asked host reported, or undefined when it did not (yet). */
function remoteFactsOf(c: Collection, destination: string): RemoteLoginFacts | undefined {
  const facts = c.remote.get(destination);
  return facts === "pending" ? undefined : facts;
}

/** Whether the host has the engine. A host that has never said counts as having what employees run there. An engine
 *  with no remote support counts only where an employee there is set to it: nothing else reaches it on that host. */
function hostHas(host: RemoteHost, engine: string): boolean {
  if (!engineSupportsRemote(engine) && !host.runs.has(engine)) return false;
  return lastAnswers.get(host.destination)?.installed?.includes(engine) ?? host.runs.has(engine);
}

/** The sign-in the host's last answer showed, kept for the reading where it gives none. */
function signedInBefore(destination: string, found: (facts: RemoteLoginFacts) => boolean): { signedIn?: true } {
  const facts = lastAnswers.get(destination);
  return facts && found(facts) ? SIGNED_IN : {};
}

/**
 * The engines a remote host employees run on has, or may have: a host that has
 * not been read rules nothing out. Reads what is already known; asks no host.
 */
export function enginesOnRemoteHosts(config: HundredfoldConfig, employees: Iterable<Employee>): Set<string> {
  const hosts = remoteHostsOf(config, [...employees], []);
  return new Set(REMOTE_ENGINE_NAMES.filter((engine) => hosts.some((host) => lastAnswers.get(host.destination)?.installed?.includes(engine) ?? true)));
}

/** The hosts whose login of `engine` is listed: those that have it and either run it or are the only place it is. */
function loginHosts(c: Collection, engine: string): RemoteHost[] {
  return c.hosts.filter((host) => hostHas(host, engine) && (host.runs.has(engine) || !c.onGateway(engine)));
}

/** Why a host's login was not read: still being read for the first time, or no answer. */
function unreadReason(c: Collection, destination: string): string {
  return c.remote.get(destination) === "pending" ? FIRST_READ_PENDING : UNREACHABLE;
}

interface GenericLogin { engine: string; host: string; location: "local" | "remote"; key: string; detail: string }

function genericLogin(g: GenericLogin, now: Date): EngineLogin {
  return {
    key: g.key, engine: g.engine, account: g.engine, host: g.host, location: g.location, auth: "unknown", state: "unknown",
    checkedAt: now.toISOString(), detail: g.detail, renew: renewFor(g.engine, g.host),
  };
}

const NO_READER = "This engine keeps its login where Hundredfold does not read it, so no expiry is known. It is flagged if a request is refused.";

/** The environment keys that sign in an engine whose stored login is not read. */
const SIGN_IN_ENV: Readonly<Record<string, string>> = { grok: "XAI_API_KEY", musecode: "META_API_KEY" };

/** How to sign each engine in again. */
function renewFor(engine: string, host: string): string {
  switch (engine) {
    case "codex": return `run \`codex login\` on ${host} as the gateway user`;
    case "opencode": return `run \`opencode auth login\` on ${host} as the gateway user`;
    case "grok": return `run \`grok\` once on ${host} to sign in, or set XAI_API_KEY`;
    default: return `sign ${engine} in again on ${host} (see its own login command)`;
  }
}

/** One ssh read per remote host: its installed CLIs, and the logins of the engines asked about. */
function remoteRequests(c: Pick<Collection, "claudeAccounts" | "hosts" | "onGateway">, engines: readonly string[]): RemoteLoginRequest[] {
  return c.hosts.map((host) => {
    const request: RemoteLoginRequest = { destination: host.destination, claudeDirs: [], codex: false, opencode: false, bins: engineBinaries() };
    for (const info of c.claudeAccounts) {
      const dir = info.remote?.configDir ?? "";
      if (info.remote?.destination === host.destination && !request.claudeDirs.includes(dir)) request.claudeDirs.push(dir);
    }
    for (const engine of ["codex", "opencode"] as const) {
      request[engine] = engines.includes(engine) && (host.runs.has(engine) || !c.onGateway(engine));
    }
    return request;
  });
}

async function readRemoteHosts(requests: RemoteLoginRequest[], opts?: RemoteReadOptions): Promise<Collection["remote"]> {
  const facts: Collection["remote"] = new Map();
  await Promise.all(requests.map(async (request) => {
    try {
      facts.set(request.destination, remoteReader ? await remoteReader(request, opts) : undefined);
    } catch {
      facts.set(request.destination, undefined);
    }
  }));
  return facts;
}

/** The default login on a gateway whose employees all use other profiles: listed, but not a login anything runs on, so not a fault. */
function unusedDefault(info: ClaudeAccountInfo, login: EngineLogin): EngineLogin {
  if (info.key !== DEFAULT_CLAUDE_ACCOUNT || info.employees.length > 0 || login.state !== "expired") return login;
  const { expiresAt: _dated, ...rest } = login;
  return { ...rest, auth: "unknown", state: "unknown", detail: "Not signed in, and no employee runs on this login." };
}

async function claudeLogins(c: Collection): Promise<EngineLogin[]> {
  const present = c.claudeAccounts.filter((info) => {
    if (!info.remote || info.location.kind !== "remote") return c.onGateway("claude");
    const destination = info.remote.destination;
    return c.hosts.some((host) => host.destination === destination && hostHas(host, "claude"));
  });
  return Promise.all(present.map(async (info) => {
    if (info.remote && info.location.kind === "remote") {
      return remoteClaudeLogin(info, info.location.host, remoteFactsOf(c, info.remote.destination)?.claude[info.remote.configDir ?? ""], c.now, unreadReason(c, info.remote.destination));
    }
    return unusedDefault(info, await readLocalClaudeLogin(info, c.now));
  }));
}

function localCodexLogin(c: Collection): EngineLogin {
  const facts = readLocalCodexFacts(c.env);
  return refusedIfLedger({
    key: "codex", engine: "codex", account: "codex", host: c.local, location: "local", ...codexLoginVerdict(facts), ...(facts.found ? SIGNED_IN : {}),
    checkedAt: c.now.toISOString(), renew: renewFor("codex", c.local),
  }, localCodexFingerprint(c.env));
}

function codexLogins(c: Collection): EngineLogin[] {
  const local = c.onGateway("codex") ? [localCodexLogin(c)] : [];
  const remote = loginHosts(c, "codex").map((target) => {
    const facts = remoteFactsOf(c, target.destination)?.codex;
    return refusedIfLedger({
      key: remoteLoginKey("codex", target.destination), engine: "codex", account: "codex", host: target.host, location: "remote",
      checkedAt: c.now.toISOString(), renew: renewFor("codex", target.host),
      ...(facts ? codexLoginVerdict(facts) : { auth: "unknown" as const, state: "unknown" as const, detail: unreadReason(c, target.destination) }),
      ...(facts ? (facts.found ? SIGNED_IN : {}) : signedInBefore(target.destination, (last) => last.codex?.found === true)),
    });
  });
  return [...local, ...remote];
}

function opencodeAllLogins(c: Collection): EngineLogin[] {
  const out = c.onGateway("opencode") ? opencodeLogins(readLocalOpencodeFacts(c.env), c.local, undefined, c) : [];
  for (const target of loginHosts(c, "opencode")) {
    const facts = remoteFactsOf(c, target.destination)?.opencode;
    out.push(...(facts
      ? opencodeLogins(facts, target.host, target, c)
      : [{
        ...genericLogin({ engine: "opencode", host: target.host, location: "remote", key: remoteLoginKey("opencode", target.destination), detail: unreadReason(c, target.destination) }, c.now),
        ...signedInBefore(target.destination, (last) => (last.opencode?.length ?? 0) > 0),
      }]));
  }
  return out;
}

function otherLogins(c: Collection, engine: string): EngineLogin[] {
  const key = SIGN_IN_ENV[engine];
  const local = c.onGateway(engine)
    ? [refusedIfLedger({ ...genericLogin({ engine, host: c.local, location: "local", key: engine, detail: NO_READER }, c.now), ...(key && c.env[key]?.trim() ? SIGNED_IN : {}) })]
    : [];
  const remote = loginHosts(c, engine).map((target) =>
    refusedIfLedger(genericLogin({ engine, host: target.host, location: "remote", key: remoteLoginKey(engine, target.destination), detail: NO_READER }, c.now)));
  return [...local, ...remote];
}

/** Kept per field: a reading that did not ask about an engine's login leaves what was known of it. */
function rememberAnswers(remote: Collection["remote"]): void {
  for (const [destination, facts] of remote) {
    if (typeof facts !== "object") continue;
    const before = lastAnswers.get(destination);
    lastAnswers.set(destination, { ...before, ...facts, claude: { ...before?.claude, ...facts.claude } });
  }
}

/** What one reading works from, the remote hosts' answers included. */
async function collectionFor(config: HundredfoldConfig, engines: readonly string[], options: CollectEngineLoginsOptions, env: NodeJS.ProcessEnv): Promise<Collection> {
  const now = options.now ?? new Date();
  const employees = options.employees ?? [...rosterEmployees()];
  const claudeAccounts = engines.includes("claude") ? (options.claudeAccounts ?? rosterClaudeAccounts(config)) : [];
  const partial = {
    config, employees, claudeAccounts,
    onGateway: options.onGateway ?? ((engine: string) => installedOnGateway(config, engine)),
    hosts: remoteHostsOf(config, employees, claudeAccounts),
  };
  const remote = await readRemoteHosts(remoteRequests(partial, engines), options.remoteRead);
  rememberAnswers(remote);
  return { now, env: options.env ?? env, health: options.health ?? readEngineHealth(now), local: hostName(), ...partial, remote };
}

/**
 * Every login of the engines named, where each is installed: the gateway's own
 * and each remote host's that an employee runs on. An engine installed nowhere
 * has no login. Never throws; a login that cannot be read is `unknown`, with
 * the reason.
 */
export async function collectEngineLogins(
  config: HundredfoldConfig, engines: readonly string[], options: CollectEngineLoginsOptions = {}, env: NodeJS.ProcessEnv = process.env,
): Promise<EngineLogin[]> {
  const c = await collectionFor(config, engines, options, env);
  const perEngine = await Promise.all(engines.map((engine) => loginsOf(c, engine)));
  return perEngine.flat();
}

/** Whether an engine's CLI is installed on this machine. */
function installedOnGateway(config: HundredfoldConfig, engine: string): boolean {
  return isKnownEngine(engine) && engineAvailable(config, engine);
}

/**
 * Which of `engines` are installed on the gateway or a remote host employees run
 * on. Asks no host: each is what it last answered, and one that never has counts
 * as having what employees run there.
 */
export function installedEngineNames(
  config: HundredfoldConfig, engines: readonly string[], employees: readonly Employee[], claudeAccounts: ClaudeAccountInfo[],
  onGateway: (engine: string) => boolean = (engine) => installedOnGateway(config, engine),
): Set<string> {
  const hosts = remoteHostsOf(config, [...employees], claudeAccounts);
  return new Set(engines.filter((engine) => onGateway(engine) || hosts.some((host) => hostHas(host, engine))));
}

async function loginsOf(c: Collection, engine: string): Promise<EngineLogin[]> {
  switch (engine) {
    case "claude": return claudeLogins(c);
    case "codex": return codexLogins(c);
    case "opencode": return opencodeAllLogins(c);
    default: return otherLogins(c, engine);
  }
}

function opencodeLogins(facts: OpencodeCredentialFacts[], host: string, remote: RemoteHost | undefined, c: Collection): EngineLogin[] {
  if (facts.length === 0) {
    const key = remote ? remoteLoginKey("opencode", remote.destination) : "opencode";
    return [genericLogin({ engine: "opencode", host, location: remote ? "remote" : "local", key, detail: "No stored opencode credential was found." }, c.now)];
  }
  return facts.map((fact) => {
    const base = `opencode/${fact.provider}`;
    const login: EngineLogin = {
      key: remote ? remoteLoginKey(base, remote.destination) : base, engine: "opencode", account: fact.provider, host, location: remote ? "remote" : "local",
      ...opencodeLoginVerdict(fact), ...SIGNED_IN, checkedAt: c.now.toISOString(), renew: renewFor("opencode", host),
    };
    // A record about this login's provider on this host: the health store only writes one for a request that was refused as unauthenticated.
    const refusal = opencodeRefusal(c.health, fact.provider, host);
    return refusal ? refusedBy(login, refusal.reason ?? "the provider rejected the key", refusal.observedAt) : refusedIfLedger(login);
  });
}

// ---------------------------------------------------------------------------
// Refusals other engines report
// ---------------------------------------------------------------------------

/**
 * Whether a failed turn's error says the engine's LOGIN was refused. Narrower
 * than the retry classifier's auth class on purpose: that one also matches any
 * mention of "credential" or "oauth", which is right for "do not retry" and
 * wrong for "wake the operator". It wants the shape of a refusal (an HTTP 401, an
 * invalid API key, "not logged in", "please sign in"), not a bare word a tool's output
 * can carry ("session expired, resuming", "token expired for git", "401 rows"). A 403
 * is left out too: it is usually a model or region the account may not use, not a dead login.
 */
const LOGIN_REFUSAL_RE = /\b(?:HTTP|status)(?:\s+code)?\s*[:=]?\s*401\b|\b401\s+unauthori[sz]ed\b|\b(?:invalid|incorrect|revoked)\s+api[ _-]?key\b|\binvalid_api_key\b|\bnot (?:logged|signed) in\b|\bplease\s+(?:run\s+\S+\s+)?(?:log|sign)\s?in\b|\bauthentication_failed\b/i;

export function isLoginRefusal(error: string | null | undefined): boolean {
  return typeof error === "string" && LOGIN_REFUSAL_RE.test(error);
}
