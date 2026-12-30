import os from "node:os";
import { heldServerEnvironment } from "./opencode-held.js";
import { ensureHeldOpencodeDirs } from "../sessions/held/folder.js";
import type { HeldTurn } from "../sessions/held/turn.js";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { assertRemoteTarget, isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { RemoteTarget, ResolvedMcpConfig, SessionRemoteTarget } from "../shared/types.js";
import type { OpencodeMode, OpencodeServerConfig, RemoteExecutionConfig } from "../shared/config-types.js";
import { LOCAL_HOST_KEY, type PtyHandle, type PtyLifecycleManager } from "./pty-lifecycle.js";
import {
  buildOpencodeSessionConfig,
  buildOpencodeSessionConfigFor,
  cleanupOpencodeSessionConfig,
  writeOpencodeConfigFile,
  writeOpencodeSessionConfig,
  type OpencodeConfigHandle,
} from "./opencode-mcp.js";
import { buildOpencodeServeArgs } from "./opencode-protocol.js";
import { cleanEnv, remoteOpencodeProcessEnv, remoteScopedSshOptions, type OpencodeProcessOptions } from "./opencode-launch.js";
import { localOpencodePlugins } from "./opencode-command-policy.js";
import {
  buildSshSpawnArgs,
  ensureRemoteReady,
  prepareRemoteSession,
  probeFreePort,
  reapStaleRemoteEngine,
  RemoteKills,
  remoteNodeDir,
  remoteSessionBinDir,
  requireRemoteEngineBin,
  type RemoteEngineHandle,
  type RemoteFacts,
  type RemoteOpencodeStaging,
  forgetRemoteFacts,
} from "./remote-stage.js";
import { localOpencodeVersion } from "../shared/opencode-bin-version.js";
import {
  MAX_OPENCODE_SERVER_MAJOR,
  MIN_OPENCODE_V2_SERVER_VERSION,
  newerMajorReason,
  notJsonHealthReason,
  opencodeApiOf,
  opencodeMajor,
  compareVersions,
  type OpencodeApi,
} from "./opencode-version.js";
export { compareVersions };
import { v2AbortTurn, v2Prompt, v2RunningSessions, v2WaitMcpReady } from "./opencode-v2-api.js";
import { ServerHolds, type HoldKind } from "./opencode-server-holds.js";
import type { OpencodeAccountsReader, OpencodeAccountStaging } from "./opencode-accounts.js";
import {
  ensureScopedOpencodeDirs,
  removeScopedOpencodeDirs,
  scopedOpencodeConfig,
  scopedOpencodeVersionProblem,
  type OpencodeScopedSpec,
  type ScopedOpencodeDirs,
} from "./opencode-scoped.js";
import { readBackScopedOpencode, type ScopedReadbackExpectation } from "./opencode-scoped-readback.js";
import { serverWaitCap, sessionGrants, sessionLaunch, startsInScope } from "../work-grants/session-launch.js";

/**
 * opencode server mode: one `opencode serve` per Hundredfold session.
 *
 * opencode is client/server. Its TUI is a client of an HTTP server, and
 * `opencode attach <url>` is the TUI on its own. So one server per session lets
 * a Hundredfold turn (sent over the API, `opencode-server-turn.ts`) and the operator's
 * terminal view share a session live, the way the interactive Claude engine's
 * do, without screen-scraping anything: the turn is still parsed by
 * `OpencodeTurn`, and interrupts go through the server's own API.
 *
 * This file owns the SERVERS. Turns (`opencode.ts`) and the terminal view
 * (`opencode-interactive.ts`) acquire a session's server from here, and never
 * start or stop one themselves.
 *
 * Why a server per session and not per host: the hundredfold MCP server a session
 * talks to carries that session's identity in its environment, and an opencode
 * server loads one MCP set for everything it serves.
 *
 * Lifetime. A server is registered with a {@link PtyLifecycleManager}, so it
 * counts toward the gateway's idle cap (`maxLivePtys`, local servers only: a remote
 * host's servers are bounded by the per-host count alone), and
 * a running turn or an attached viewer keeps it alive. On top of that this
 * pool stops idle servers past a per-host count and past an age, because a warm
 * server is a full opencode process (~650 MB) plus its MCP servers.
 */

/** Everything that decides WHICH server a session needs. Two specs with the same
 *  fingerprint can share a running server; any difference means a new one. */
export interface OpencodeServerSpec extends SessionRemoteTarget {
  /** Working directory for a local server. A remote one runs in `remoteCwd`. */
  cwd: string;
  /** `engines.opencode.bin`. Local servers only: a remote host's binary is the
   *  one its facts probe found, exactly as for a remote `run` turn. */
  bin?: string;
  /** The model the turn runs on. Not part of what a server is started with; it only tells which accounts the session may use when no session record says. */
  model?: string;
  resolvedMcp?: ResolvedMcpConfig;
  /** A held session's server (sessions/held): its own home and configuration folders, and nothing of the user's. */
  held?: HeldTurn;
  /** A department-scoped session's server (opencode-scoped.ts): given the stage directory's files by path, started with discovery off, and read back before its first prompt. On a remote host the target also carries `remoteDepartment`, which must be this department's. */
  scoped?: OpencodeScopedSpec;
}

export interface OpencodeServer {
  /** The Hundredfold session this server belongs to. */
  sessionId: string;
  /** `local`, or the employee's `remoteHost` as written — the key the per-host
   *  idle cap is configured by. */
  hostKey: string;
  fingerprint: string;
  /** Where the GATEWAY reaches the API: the server itself, or the local end of
   *  the ssh `-L` forward to it. */
  apiUrl: string;
  /** Where a client on the server's OWN host reaches it — what the terminal
   *  view's `opencode attach` is given. The same as {@link apiUrl} for a local server. */
  hostUrl: string;
  /** Per-server HTTP basic-auth password (`OPENCODE_SERVER_PASSWORD`). Every
   *  process on a host can reach its loopback; this is what stops them driving
   *  a session that runs tools with `--dangerously-skip-permissions`. */
  password: string;
  /** The opencode binary on the server's host. */
  bin: string;
  /** Local working directory the server runs in (remote: see {@link remote}). */
  cwd: string;
  remote?: {
    destination: string;
    remoteCwd: string;
    facts: RemoteFacts;
    staging: RemoteOpencodeStaging;
    /** How a kill finds `opencode serve` again over there. */
    handle: RemoteEngineHandle;
  };
  proc: ChildProcess;
  /** It was started inside a scope of the session's, which a stop ends (work-grants/session-launch.ts). */
  inScope: boolean;
  exited: boolean;
  /** Set once the health check has answered; until then nothing is sent to it. */
  ready: boolean;
  /** The HTTP API it speaks, from its health check (see opencode-version.ts).
   *  Unset until then. */
  api?: OpencodeApi;
  /** The API whose config shape its MCP config was staged in, when one was
   *  (from the binary's version, read before it started). */
  stagedApi?: OpencodeApi;
  /** The opencode session the last turn named: where the terminal view attaches. */
  engineSessionId?: string;
  configHandle?: OpencodeConfigHandle;
  /** A scoped server's per-session folders and what it may have loaded (opencode-scoped.ts): the terminal view starts from the same folders. */
  scoped?: { dirs: ScopedOpencodeDirs; expect: ScopedReadbackExpectation };
  /** What a held session's server may have loaded, read back before each of its messages (opencode-held.ts). */
  held?: { expect: ScopedReadbackExpectation };
  output: string;
}

export interface OpencodeServerPoolDeps {
  remote?: () => RemoteExecutionConfig | undefined;
  gatewayPort?: () => number;
  /** `engines.opencode.server`, read live so a hot reload applies. */
  limits?: () => OpencodeServerConfig | undefined;
  /** `engines.opencode.bin`, for a server started without a turn's opts. */
  bin?: () => string | undefined;
  /** `engines.opencode.disableFff`, read per spawn. Absent means on. A server
   *  already running keeps the environment it started with. */
  disableFff?: () => boolean;
  /** `engines.opencode.disableSubagents`, read per acquire. Absent means on. Unlike
   *  `disableFff`, a change replaces a warm server (see {@link serverFingerprint}). */
  disableSubagents?: () => boolean;
  /** `engines.opencode.commandTimeoutMs`, resolved, read per spawn; absent or
   *  0: no ceiling (see opencode-command-timeout.ts). */
  commandTimeoutMs?: () => number;
  /** The declared opencode accounts, read per spawn and per acquire: a server
   *  starts with their provider blocks, and a changed account or key replaces it. */
  accounts?: OpencodeAccountsReader;
  /** Where a local server's port comes from; absent means {@link freeLocalPort}. A seam for tests that need a port to be taken. */
  pickPort?: () => Promise<number>;
}

/**
 * The oldest opencode server mode runs against: the version its HTTP API, event
 * stream and Part shapes were verified on (a remote host, 2026-09-24). Server mode
 * reads those shapes rather than the CLI's `--format json` contract, so an
 * older or unknown server is refused and that host's turns use `run` mode.
 */
export const MIN_OPENCODE_SERVER_VERSION = "1.18.31";
/** How long a host stays on `run` mode after its server was found unusable
 *  (too old, or its API no longer matching), before server mode is retried. */
export const UNSUPPORTED_RETRY_MS = 60 * 60 * 1000;

export const DEFAULT_MAX_IDLE_SERVERS = 2;
export const DEFAULT_SERVER_IDLE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_SERVER_START_TIMEOUT_MS = 30_000;
/** How long a healthy server may take to bootstrap its instance (see
 *  {@link OpencodeServerPool.waitBootstrapped}). Long, because what it waits for
 *  is real work — a first plugin install downloads from npm — and giving up
 *  only moves that work into a plain `run`, which then pays for it again. */
export const DEFAULT_SERVER_BOOTSTRAP_TIMEOUT_MS = 120_000;
const SWEEP_INTERVAL_MS = 60_000;
const HEALTH_POLL_MS = 200;
const API_TIMEOUT_MS = 5_000;
/** How long an abort may take to leave the turn stopped before the whole
 *  server is stopped instead — which kills its tools with it. */
const ABORT_SETTLE_MS = 15_000;
/** How long the turn must stay quiet before an abort counts: longer than the
 *  slowest prompt pick-up seen on 1.18.31 (~710 ms), so a prompt that had not
 *  started when the first abort landed is caught when it does. */
const ABORT_CONFIRM_MS = 1_500;
const ABORT_POLL_MS = 150;
/** How long a server going with its stopped session's scope is waited for, by the scope and by the next message. */
const RETIRE_LIMIT_MS = 20_000;
const OUTPUT_MAX = 4 * 1024;
/** How many times a start is made when its port is taken by another process between being picked and bound. */
export const SERVER_START_PORT_ATTEMPTS = 3;
/** A server's output saying it could not bind its port: node's `EADDRINUSE`, or ssh's `Address already in use` for a forward it could not make. */
const PORT_TAKEN_OUTPUT = /EADDRINUSE|address already in use/i;

/** A server that exited because another process had its port; a fresh port may start. */
class PortTakenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortTakenError";
  }
}
/** How long after its MCP servers connect a 2.x server is first used (see v2WaitMcpReady). */
const V2_MCP_SETTLE_MS = 1_000;

/** The mode `engines.opencode.mode` names. Anything but `server` is `run`, so a
 *  typo falls back to the behaviour that existed before the option did. */
export function opencodeMode(cfg: { mode?: unknown } | undefined): OpencodeMode {
  return cfg?.mode === "server" ? "server" : "run";
}

export function serverHostKey(target: RemoteTarget): string {
  return isRemoteTarget(target) ? target.remoteHost : "local";
}

/** The idle-server cap for one host under `limits`. */
export function idleCapForHost(limits: OpencodeServerConfig | undefined, hostKey: string): number {
  const byHost = limits?.maxIdleByHost?.[hostKey];
  const cap = typeof byHost === "number" ? byHost : limits?.maxIdle;
  return typeof cap === "number" && Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : DEFAULT_MAX_IDLE_SERVERS;
}

/** A server started for a department and one started without it differ in what they load, so the scope is part of what a server is. On a host, so is the work area the session's home is built for. */
function scopedFingerprintPart(spec: OpencodeServerSpec): { scoped?: Record<string, unknown> } {
  if (!spec.scoped) return {};
  return { scoped: { department: spec.scoped.department, stage: spec.scoped.stageDir, skills: spec.scoped.skills, ...(isRemoteTarget(spec) ? { workArea: spec.remoteWorkArea ?? "" } : {}) } };
}

/**
 * The remote target as a server spec carries it. A scoped session's department and work area go with it: the staging is keyed
 * on them, and a target without them would be staged as an unscoped remote session.
 */
export function remoteSpecFields(target: SessionRemoteTarget): Pick<OpencodeServerSpec, "remoteHost" | "remoteUser" | "remoteCwd" | "remoteDepartment" | "remoteWorkArea"> {
  return {
    ...(target.remoteHost ? { remoteHost: target.remoteHost } : {}),
    ...(target.remoteUser ? { remoteUser: target.remoteUser } : {}),
    ...(target.remoteCwd ? { remoteCwd: target.remoteCwd } : {}),
    ...(target.remoteDepartment ? { remoteDepartment: target.remoteDepartment } : {}),
    ...(target.remoteWorkArea ? { remoteWorkArea: target.remoteWorkArea } : {}),
  };
}

/** Which server a spec needs. Covers everything the server is STARTED with:
 *  where it runs, which binary, and the MCP set (with the session's identity in
 *  it). Model and prompt are per turn and are not part of it. */
export function serverFingerprint(spec: OpencodeServerSpec, accounts?: OpencodeAccountStaging, subagentsAllowed = false): string {
  const where = isRemoteTarget(spec)
    ? { host: spec.remoteHost, user: spec.remoteUser ?? "", cwd: spec.remoteCwd ?? "" }
    : { cwd: spec.cwd, bin: resolveBin("opencode", spec.bin) };
  const mcp = buildOpencodeSessionConfig(spec.resolvedMcp) ?? null;
  // The accounts' provider ids, model lists and a short hash of each key, so a rotated key restarts the warm server. Added only when there are accounts, so a server with none keeps its fingerprint.
  const staged = accounts ? { accounts: accounts.fingerprint } : {};
  // The deny rides in the server's environment, so a server started the other way must be replaced. Added only when the subagent tool is allowed: the default keeps the fingerprint a server had before the setting existed.
  const subagents = subagentsAllowed ? { subagents: "allowed" } : {};
  const held = spec.held ? { held: { tools: spec.held.tools, server: spec.held.serverName } } : {};
  const scoped = scopedFingerprintPart(spec);
  return crypto.createHash("sha256").update(JSON.stringify({ where, mcp, ...staged, ...subagents, ...held, ...scoped })).digest("hex");
}

/** What a local server starts with: the gateway's scrubbed environment, the server's password, the staged config's path and each account's key variable. The last is set explicitly, since the staged config names it as `{env:<keyEnv>}`. */
function localServerEnv(
  sessionId: string,
  processOptions: OpencodeProcessOptions,
  password: string,
  configHandle: OpencodeConfigHandle,
  accounts: OpencodeAccountStaging | undefined,
): Record<string, string> {
  return {
    ...cleanEnv(sessionId, processOptions),
    ...(accounts?.env ?? {}),
    OPENCODE_SERVER_PASSWORD: password,
    ...(configHandle.staged ? { OPENCODE_CONFIG: configHandle.configPath } : {}),
  };
}

/**
 * A held server adds the session's configuration to the user's and does not replace it, so it would start the user's
 * servers and plugins. It gets a home and configuration folder of its own, empty, and keeps the usual data folder,
 * where its sign-in is.
 */
function heldLocalServerEnv(dirs: ReturnType<typeof ensureHeldOpencodeDirs>, base: Record<string, string>, configHandle: OpencodeConfigHandle): Record<string, string> {
  const realHome = process.env.HOME ?? os.homedir();
  return heldServerEnvironment(
    base,
    dirs,
    { data: process.env.XDG_DATA_HOME ?? path.join(realHome, ".local", "share"), cache: process.env.XDG_CACHE_HOME ?? path.join(realHome, ".cache") },
    configHandle.staged ? configHandle.configPath : undefined,
  );
}

/** What a held server may have loaded: the gateway's staged file and its MCP servers, and its own empty config folder. No skill (but opencode's own) and no plugin. */
function heldExpectation(configDir: string, resolvedMcp: ResolvedMcpConfig | undefined, configHandle: OpencodeConfigHandle): ScopedReadbackExpectation {
  return {
    held: true,
    mcp: Object.keys(buildOpencodeSessionConfig(resolvedMcp)?.mcp ?? {}),
    skillsDir: path.join(configDir, "opencode", "skills"),
    skills: [],
    configSources: [...(configHandle.staged ? [configHandle.configPath] : []), path.join(configDir, "opencode")],
    plugins: [],
  };
}

/** Why a server of this version cannot be used, or undefined when it can. */
export function unsupportedVersionReason(version: string | undefined): string | undefined {
  if (!version) return `the server did not report its version (server mode needs opencode >= ${MIN_OPENCODE_SERVER_VERSION})`;
  const major = opencodeMajor(version) ?? 0;
  if (major > MAX_OPENCODE_SERVER_MAJOR) return newerMajorReason(version);
  const min = major === 2 ? MIN_OPENCODE_V2_SERVER_VERSION : MIN_OPENCODE_SERVER_VERSION;
  return compareVersions(version, min) < 0
    ? `opencode ${version} is older than ${min}, the oldest version server mode is verified against`
    : undefined;
}

export function basicAuthHeader(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
}

/** A free TCP port on this machine's loopback. Another process can take it
 *  before the server binds it; a start that finds so is made again with a new
 *  port (see {@link OpencodeServerPool.start}). */
export async function freeLocalPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error("no free local port"))));
    });
  });
}

/** What a server's health check said about its version. */
interface HealthReading {
  /** The health answer was not JSON. */
  notJson: boolean;
  version: string | undefined;
}

/** Why a server cannot be used given its health check, or undefined when it can. */
function healthRefusal(health: HealthReading): string | undefined {
  if (health.notJson && !health.version) return notJsonHealthReason();
  return unsupportedVersionReason(health.version);
}

/** A request the server answered with a non-2xx status. */
class RequestStatusError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * The API a local binary speaks, from its version, unless a restage already knows it. A scoped server's binary is also held
 * to the version its confinement was verified on, before anything is staged or started.
 */
async function localServerApi(bin: string, spec: OpencodeServerSpec, knownApi: OpencodeApi | undefined): Promise<OpencodeApi> {
  if (knownApi !== undefined) return knownApi;
  const version = await localOpencodeVersion(bin);
  const tooOld = spec.scoped ? scopedOpencodeVersionProblem(version) : undefined;
  if (tooOld) throw new ScopedServerRefusal(tooOld);
  return opencodeApiOf(version);
}

/**
 * A scoped spec held to what it can be confined on (its MCP set was held to the department's when the spec was built,
 * opencode-scoped-session.ts); any other spec as it is. On a remote host the target must name the same department: staging is
 * keyed on it, and a target that lost it would be staged as an unscoped remote session, with the company's files linked in.
 */
function scopedSpecConfined(spec: OpencodeServerSpec): OpencodeServerSpec {
  if (!isRemoteTarget(spec)) return spec;
  // Staging follows the target's department, the read-back and the version check follow the session's scope: the two must name the same one.
  if (spec.remoteDepartment && !spec.scoped) {
    throw new ScopedServerRefusal("its remote target names a department but the session is not scoped to one, so the server would be staged confined and never read back");
  }
  if (spec.scoped && spec.remoteDepartment !== spec.scoped.department) {
    throw new ScopedServerRefusal("its remote target does not name the session's department, so the host's copy of the department's stage directory cannot be used");
  }
  return spec;
}

/**
 * A department-scoped server that may not be used: its binary is too old, or it loaded something outside the department's set.
 * Distinct from a server that merely would not start, because the turn is then refused, never run another way (opencode.ts).
 */
export class ScopedServerRefusal extends Error {
  /** `unread`: the server did not say what it has loaded, as opposed to having loaded something it may not. */
  constructor(reason: string, readonly unread = false) {
    super(`a department-scoped opencode session cannot use this server: ${reason}`);
    this.name = "ScopedServerRefusal";
  }
}

export class OpencodeServerPool {
  private servers = new Map<string, OpencodeServer>();
  private starting = new Map<string, Promise<OpencodeServer>>();
  /** Callers currently using each session's server: turns, and terminal views. */
  private holds = new ServerHolds();
  /** Hosts whose server was found unusable, and when: their turns use `run`
   *  mode until {@link UNSUPPORTED_RETRY_MS} has passed. */
  private unsupported = new Map<string, { reason: string; at: number }>();
  /** Servers a stop is taking down with their session's scope (see {@link retire}). */
  private retiring = new Map<string, { server: OpencodeServer; settled: Promise<void>; gone: Promise<void>; until: number }>();
  private remoteKills = new RemoteKills("opencode server");
  private startedListeners: Array<(server: OpencodeServer) => void> = [];
  private releasedListeners: Array<(sessionId: string) => void> = [];
  private sessionListeners: Array<(sessionId: string, engineSessionId: string) => void> = [];
  private sweepTimer?: NodeJS.Timeout;

  constructor(private readonly lifecycle: PtyLifecycleManager, private readonly deps: OpencodeServerPoolDeps = {}) {
    lifecycle.onRelease((sessionId) => this.forget(sessionId));
  }

  /** The session's running server, if it has one. */
  get(sessionId: string): OpencodeServer | undefined {
    const server = this.servers.get(sessionId);
    return server && server.ready && !server.exited ? server : undefined;
  }

  /** The session has a server, running or starting. */
  hasServer(sessionId: string): boolean {
    return this.starting.has(sessionId) || this.get(sessionId) !== undefined;
  }

  size(): number {
    return this.servers.size;
  }

  livePids(): number[] {
    return this.lifecycle.livePids();
  }

  onStarted(listener: (server: OpencodeServer) => void): void {
    this.startedListeners.push(listener);
  }

  onReleased(listener: (sessionId: string) => void): void {
    this.releasedListeners.push(listener);
  }

  onEngineSession(listener: (sessionId: string, engineSessionId: string) => void): void {
    this.sessionListeners.push(listener);
  }

  /**
   * The session's server, started if it has none, with a HOLD on it for the
   * caller: a held server is never stopped by an idle cap or the idle age.
   * Every successful acquire must be paired with one {@link release}.
   * Concurrent callers share one start.
   *
   * A turn (`reuseAny` false) needs the server its spec describes, and replaces
   * one started for a different spec — stopping the old one first, because two
   * opencode processes writing one session is the failure this mode exists to
   * remove. A server another turn still holds is never replaced: the turn
   * waits for that hold to drop (turns on one session are serialized by the
   * session queue, so this is the short overlap of one ending as the next
   * begins). What a replacement can cut off is a terminal view, which follows
   * the new server, or a prompt the operator typed there.
   *
   * The terminal view (`reuseAny` true) takes whatever server the session
   * already has: it only watches, and replacing a server mid-turn to suit a
   * viewer would kill the turn. With `existingOnly` it starts nothing either,
   * and fails when the session has no server running or starting.
   *
   * `signal` ends a turn's wait for another turn's hold: the acquire then
   * fails, holding nothing.
   *
   * A department-scoped server that is already running is read back again for
   * each turn, and stopped and refused if it has since loaded something else.
   * One that does not answer is stopped and replaced.
   */
  async acquire(
    sessionId: string,
    requested: OpencodeServerSpec,
    opts: { reuseAny?: boolean; existingOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<OpencodeServer> {
    const spec = scopedSpecConfined(requested);
    const off = this.unsupportedReason(serverHostKey(spec));
    if (off) throw new Error(`server mode is off for this host: ${off}`);
    if (this.retiring.has(sessionId)) await this.retired(sessionId, opts.signal);
    if (opts.existingOnly) return this.hold(sessionId, "view", await this.existingServer(sessionId));
    // Held in the same step that finds it, so no other acquire can see it unheld.
    return await this.acquireServer(sessionId, spec, opts.reuseAny ? "view" : "turn", opts.signal);
  }

  /** Drop one hold taken by {@link acquire}: a terminal view's (`reuseAny` or
   *  `existingOnly`) or a turn's. A no-op once the server is gone. */
  release(sessionId: string, kind: HoldKind = "turn"): void {
    if (!this.holds.drop(sessionId, kind) || this.holds.count(sessionId)) return;
    // Stamp the moment it went idle: the lifecycle measures idleness from the
    // end of the last turn, and a hold is this pool's notion of a turn.
    this.lifecycle.turnStarted(sessionId);
    this.lifecycle.setRuntimeActive(sessionId, false);
    this.lifecycle.turnEnded(sessionId);
    this.enforceIdleLimits();
  }

  holdCount(sessionId: string, kind?: HoldKind): number {
    return this.holds.count(sessionId, kind);
  }

  private hold(sessionId: string, kind: HoldKind, server: OpencodeServer): OpencodeServer {
    this.holds.take(sessionId, kind);
    this.lifecycle.setRuntimeActive(sessionId, true);
    // `start` adopts with turnRunning so nothing can take the server while it
    // comes up; the hold protects it from here on.
    this.lifecycle.turnEnded(sessionId);
    return server;
  }

  /**
   * Take a host off server mode: its server was too old, or its API stopped
   * matching what a turn reads. Later turns on that host run as plain `opencode
   * run` (a server that will not start is the `run` fallback in the engine)
   * rather than risk silently dropping events, until the retry window passes.
   */
  markUnsupported(hostKey: string, reason: string, opts: { now?: number } = {}): void {
    const now = opts.now ?? Date.now();
    if (this.unsupportedReason(hostKey, now) === undefined) {
      logger.warn(`opencode server mode disabled for host ${hostKey} for ${Math.round(UNSUPPORTED_RETRY_MS / 60000)} minutes: ${reason}`);
    }
    this.unsupported.set(hostKey, { reason, at: now });
  }

  /** Why server mode is currently off for this host, if it is. */
  unsupportedReason(hostKey: string, now = Date.now()): string | undefined {
    const entry = this.unsupported.get(hostKey);
    if (!entry) return undefined;
    if (now - entry.at >= UNSUPPORTED_RETRY_MS) {
      this.unsupported.delete(hostKey);
      return undefined;
    }
    return entry.reason;
  }

  /** The session's server, running or once started; never one started here. */
  private async existingServer(sessionId: string): Promise<OpencodeServer> {
    const pending = this.starting.get(sessionId);
    const started = pending ? await pending.catch(() => undefined) : undefined;
    const server = started && !started.exited ? started : this.get(sessionId);
    if (!server) throw new Error("no opencode server is running for this session");
    return server;
  }

  /** The server for an acquire, held as `kind`. A view takes any server. */
  private async acquireServer(
    sessionId: string,
    spec: OpencodeServerSpec,
    kind: HoldKind,
    signal?: AbortSignal,
  ): Promise<OpencodeServer> {
    const fingerprint = serverFingerprint(spec, this.deps.accounts?.({ sessionId, ...(spec.model ? { model: spec.model } : {}) }), !this.disableSubagents());
    const fits = (server: OpencodeServer) => kind === "view" || server.fingerprint === fingerprint;
    for (;;) {
      const running = await this.holdRunning(sessionId, kind, fits);
      if (running) return running;
      // Every await in here lets another acquire in, so each one is followed
      // by a fresh look: another start may have begun meanwhile.
      if (this.starting.has(sessionId)) continue;
      if (!this.get(sessionId)) break;
      if (this.holdCount(sessionId, "turn")) {
        logger.info(`opencode server for session ${sessionId} was started for a different spec, and a turn still holds it; waiting for that turn to end`);
        await this.holds.turnHoldsDropped(sessionId, signal);
        if (signal?.aborted) throw new Error("stopped while waiting for another turn to release the session's opencode server");
        continue;
      }
      logger.info(`opencode server for session ${sessionId} was started for a different spec (MCP set, host or cwd); replacing it`);
      await this.stop(sessionId);
    }
    const start = this.start(sessionId, spec, fingerprint).finally(() => {
      if (this.starting.get(sessionId) === start) this.starting.delete(sessionId);
    });
    this.starting.set(sessionId, start);
    return this.hold(sessionId, kind, await start);
  }

  /**
   * Hold the server that is already running, if it fits. A scoped one is read back again for a turn, held first so nothing
   * stops or replaces it meanwhile; one that does not answer is stopped, for the caller to start another.
   */
  private async holdRunning(sessionId: string, kind: HoldKind, fits: (server: OpencodeServer) => boolean): Promise<OpencodeServer | undefined> {
    const server = await this.fittingServer(sessionId, fits);
    if (!server) return undefined;
    this.hold(sessionId, kind, server);
    if (kind === "view") return server;
    try {
      await this.readBackScoped(server);
      return server;
    } catch (err) {
      await this.stopOnly(sessionId, server);
      if (err instanceof ScopedServerRefusal && err.unread) return undefined;
      throw err;
    }
  }

  /** The session's server, once any start in flight has finished, if it fits. */
  private async fittingServer(sessionId: string, fits: (server: OpencodeServer) => boolean): Promise<OpencodeServer | undefined> {
    const pending = this.starting.get(sessionId);
    const started = pending ? await pending.catch(() => undefined) : undefined;
    if (started && !started.exited && fits(started)) return started;
    const live = this.get(sessionId);
    return live && fits(live) ? live : undefined;
  }

  /** Stop the session's server, and wait (bounded) for it to be gone. */
  async stop(sessionId: string): Promise<void> {
    const server = this.servers.get(sessionId);
    if (!server) return;
    this.lifecycle.releaseSession(sessionId);
    await waitForExit(server, 10_000);
  }

  /**
   * The session was stopped and its scope is about to be ended, with everything in it. A server in that scope outlives a
   * turn, and killed while it answers the interrupt it loses what the turn did. So it goes once `over`, the stopped
   * turn's end, or {@link RETIRE_LIMIT_MS}, whichever is first: what this returns resolves then, for the scope to be ended. The
   * server is stopped here as well, since its host may not end the scope. From now on nothing is given this server: an
   * acquire waits for it to be gone, and starts another. Null when the session has no server that goes with its scope.
   */
  retire(sessionId: string, over: Promise<void>): Promise<void> | null {
    const server = this.servers.get(sessionId);
    if (!server?.inScope || server.exited) return null;
    const known = this.retiring.get(sessionId);
    if (known?.server === server) return known.settled;
    const settled = Promise.race([over, sleep(RETIRE_LIMIT_MS)]);
    const gone = settled.then(() => this.stopOnly(sessionId, server)).finally(() => {
      if (this.retiring.get(sessionId)?.server === server) this.retiring.delete(sessionId);
    });
    this.retiring.set(sessionId, { server, settled, gone, until: Date.now() + RETIRE_LIMIT_MS });
    return settled;
  }

  /** Waits for a server that is going with its session's scope, up to the limit; one still there then is given up. */
  private async retired(sessionId: string, signal?: AbortSignal): Promise<void> {
    const leaving = this.retiring.get(sessionId);
    if (!leaving) return;
    const aborted = new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
    await Promise.race([leaving.gone, sleep(Math.max(0, leaving.until - Date.now())), aborted]);
    if (signal?.aborted) throw new Error("stopped while waiting for the session's stopped opencode server to end");
    if (this.servers.get(sessionId) === leaving.server) this.lifecycle.releaseSession(sessionId);
  }

  /** The session's server, for a message typed in its terminal: one that is going with its scope takes none. */
  private takingMessages(sessionId: string): OpencodeServer {
    const server = this.get(sessionId);
    if (!server) throw new Error("no opencode server for this session");
    if (this.retiring.get(sessionId)?.server === server) throw new Error("the session was stopped, and its opencode server is ending");
    return server;
  }

  /** Stop every server; resolves once they are gone (bounded). The mode
   *  flipped back to `run`, or the gateway is going. */
  async stopAll(): Promise<void> {
    const servers = [...this.servers.values()];
    this.lifecycle.killAll();
    await Promise.all(servers.map((server) => waitForExit(server, 10_000)));
  }

  /** Remote server kills still in flight, for a shutdown to wait on. */
  pendingRemoteKills(): Promise<unknown> {
    return this.remoteKills.pending();
  }

  /** A turn's stream named the opencode session it runs in. */
  noteEngineSession(sessionId: string, engineSessionId: string): void {
    const server = this.get(sessionId);
    if (!server || server.engineSessionId === engineSessionId) return;
    server.engineSessionId = engineSessionId;
    for (const listener of this.sessionListeners) listener(sessionId, engineSessionId);
  }

  /**
   * Stop one turn on the server, and wait until it is certainly stopped.
   *
   * Dropping a client does NOT stop a turn: the server keeps generating and
   * running tools. And an abort posted before opencode has picked the prompt up
   * is silently lost — the session is not busy yet, so there is nothing to
   * abort, and the prompt then starts anyway (verified on 1.18.31: aborted at
   * 0 ms it never ran, at 20 ms it ran to completion, once busy it always
   * stopped). So this keeps aborting the turn's own session until the server
   * has shown it quiet — not busy, and the turn's reply ended or absent — for a
   * whole confirmation window, longer than the slowest pick-up seen (~710 ms).
   * If that cannot be had within the bound, the server itself is stopped,
   * which ends its tools too.
   *
   * Only the turn's own session is aborted. A prompt the operator runs in
   * another session on the same server is theirs.
   */
  async abortTurn(sessionId: string, target: { engineSessionId: string; userMessageId: string }): Promise<void> {
    const server = this.get(sessionId);
    if (!server) return;
    try {
      await (server.api === 2
        ? v2AbortTurn(server, target, { settleMs: ABORT_SETTLE_MS, confirmMs: ABORT_CONFIRM_MS, pollMs: ABORT_POLL_MS })
        : this.abortV1Turn(server, target));
    } catch (err) {
      logger.warn(
        `Could not confirm the abort on the opencode server for session ${sessionId} `
        + `(${err instanceof Error ? err.message : String(err)}); stopping the server instead`,
      );
      await this.stopOnly(sessionId, server);
    }
  }

  /** {@link abortTurn} on a 1.x server. */
  private async abortV1Turn(server: OpencodeServer, target: { engineSessionId: string; userMessageId: string }): Promise<void> {
    const abort = () => this.request(server, `/session/${encodeURIComponent(target.engineSessionId)}/abort`, { method: "POST" });
    await abort();
    const deadline = Date.now() + ABORT_SETTLE_MS;
    let quietSince = 0;
    for (;;) {
      await sleep(ABORT_POLL_MS);
      if (await this.turnStillRunning(server, target)) {
        quietSince = 0;
        await abort();
      } else if (!quietSince) {
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= ABORT_CONFIRM_MS) {
        return;
      }
      if (Date.now() > deadline) throw new Error("the turn was still running after repeated aborts");
    }
  }

  /** Busy, or the turn's reply exists and has not ended. */
  private async turnStillRunning(server: OpencodeServer, target: { engineSessionId: string; userMessageId: string }): Promise<boolean> {
    if ((await this.busySessions(server)).includes(target.engineSessionId)) return true;
    const messages = await this.request(server, `/session/${encodeURIComponent(target.engineSessionId)}/message`, { method: "GET" });
    if (!Array.isArray(messages)) return false;
    return messages.some((m: { info?: { role?: string; parentID?: string; time?: { completed?: number }; error?: unknown } }) =>
      m.info?.role === "assistant" && m.info.parentID === target.userMessageId && !m.info.time?.completed && !m.info.error);
  }

  /**
   * Before a message typed in the terminal's composer: a scoped session's server is read back, against the skills the
   * department lists now (the server takes one added to the stage directory while it runs; its rules keep it from the model
   * until a turn starts a new server). Throws when the message may not be sent. A server that loaded something else is
   * stopped; one that did not answer is left, for the next message to ask again.
   */
  async readBackBeforeMessage(sessionId: string, skills?: readonly string[]): Promise<void> {
    const server = this.takingMessages(sessionId);
    try {
      await this.readBackScoped(server, skills);
    } catch (err) {
      if (!(err instanceof ScopedServerRefusal && err.unread)) await this.stopOnly(sessionId, server);
      throw err;
    }
  }

  /** Send a prompt into an opencode session without waiting for the answer. The caller has read a scoped server back ({@link readBackBeforeMessage}). */
  async promptAsync(sessionId: string, engineSessionId: string, text: string): Promise<void> {
    const server = this.takingMessages(sessionId);
    if (server.api === 2) return await v2Prompt(server, engineSessionId, text);
    await this.request(server, `/session/${encodeURIComponent(engineSessionId)}/prompt_async`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts: [{ type: "text", text }] }),
    });
  }

  /** Stop idle servers past the idle age, then past the per-host count. */
  enforceIdleLimits(now = Date.now()): void {
    const limits = this.deps.limits?.();
    const ttl = idleTtl(limits);
    const byHost = new Map<string, Array<{ sessionId: string; idleSince: number }>>();
    for (const candidate of this.idleServers()) {
      if (now - candidate.idleSince >= ttl) {
        logger.info(`opencode server for session ${candidate.sessionId} idle for ${Math.round((now - candidate.idleSince) / 1000)}s; stopping it`);
        this.lifecycle.releaseSession(candidate.sessionId);
        continue;
      }
      const list = byHost.get(candidate.hostKey) ?? [];
      list.push(candidate);
      byHost.set(candidate.hostKey, list);
    }
    for (const [hostKey, list] of byHost) this.capHost(hostKey, list, idleCapForHost(limits, hostKey));
  }

  /** Servers nobody holds and that are not still starting, with their host. */
  private idleServers(): Array<{ sessionId: string; idleSince: number; hostKey: string }> {
    const out: Array<{ sessionId: string; idleSince: number; hostKey: string }> = [];
    for (const candidate of this.lifecycle.idleCandidates()) {
      const server = this.servers.get(candidate.sessionId);
      if (!server || this.starting.has(candidate.sessionId)) continue;
      out.push({ sessionId: candidate.sessionId, idleSince: candidate.idleSince, hostKey: server.hostKey });
    }
    return out;
  }

  private capHost(hostKey: string, idle: Array<{ sessionId: string; idleSince: number }>, cap: number): void {
    const stalestFirst = [...idle].sort((a, b) => a.idleSince - b.idleSince);
    for (const victim of stalestFirst.slice(0, Math.max(0, stalestFirst.length - cap))) {
      logger.info(`opencode server for session ${victim.sessionId} stopped: over the idle cap of ${cap} for host ${hostKey}`);
      this.lifecycle.releaseSession(victim.sessionId);
    }
  }

  // ── Starting ─────────────────────────────────────────────────────────────

  /** `knownApi`: a restage (see stagedForAnotherApi), with the API the first
   *  server reported. A local config is staged for it outright; a remote one
   *  follows the host's facts, read again. */
  private async start(sessionId: string, spec: OpencodeServerSpec, fingerprint: string, knownApi?: OpencodeApi): Promise<OpencodeServer> {
    const password = crypto.randomBytes(24).toString("base64url");
    const server = await this.spawnHealthy(sessionId, spec, fingerprint, password, knownApi);
    if (await this.stagedForAnotherApi(server)) {
      if (knownApi === undefined) return await this.start(sessionId, spec, fingerprint, server.api);
      throw new Error("opencode server did not start: its config could not be staged for the API it speaks");
    }
    const bootstrapStart = Date.now();
    try {
      await this.waitBootstrapped(server, this.bootstrapTimeoutMs());
      await this.waitMcpConnected(server, spec, bootstrapStart);
      await this.readBackScoped(server);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const output = server.output.trim().split("\n").slice(-5).join(" | ");
      await this.stop(sessionId);
      if (err instanceof ScopedServerRefusal) throw err;
      throw new Error(`opencode server did not start: ${why}${output ? ` (${output})` : ""}`);
    }
    server.ready = true;
    logger.info(
      `opencode server ready for session ${sessionId} on ${server.hostKey} (${server.apiUrl}; `
      + `instance bootstrapped in ${Date.now() - bootstrapStart}ms)`,
    );
    for (const listener of this.startedListeners) listener(server);
    this.enforceIdleLimits();
    return server;
  }

  /**
   * A spawned server that answers its health check. A port is picked, released,
   * and only then bound by the server, so another process can take it in
   * between and the server exits at once. That start, and no other kind of
   * failure, is made again with a new port.
   */
  private async spawnHealthy(
    sessionId: string,
    spec: OpencodeServerSpec,
    fingerprint: string,
    password: string,
    knownApi: OpencodeApi | undefined,
  ): Promise<OpencodeServer> {
    for (let attempt = 1; ; attempt++) {
      const server = isRemoteTarget(spec)
        ? await this.spawnRemote(sessionId, spec, fingerprint, password)
        : await this.spawnLocal(sessionId, spec, fingerprint, password, knownApi);
      this.servers.set(sessionId, server);
      // Adopted as busy, so neither cap can stop it while it is still starting.
      // A remote server is bounded by `maxIdleByHost` alone; only a local one also
      // counts toward the gateway's `maxLivePtys`.
      this.lifecycle.adopt(sessionId, this.handleFor(server), {
        turnRunning: true,
        hostKey: server.hostKey,
        selfCapped: server.hostKey !== LOCAL_HOST_KEY,
      });
      this.armSweep();
      try {
        await this.checkHealth(sessionId, server);
        return server;
      } catch (err) {
        if (!(err instanceof PortTakenError)) throw err;
        if (attempt >= SERVER_START_PORT_ATTEMPTS) {
          throw new Error(`opencode server did not start: its port was already taken by another process on each of ${attempt} attempts (${err.message})`);
        }
        logger.warn(`opencode server for session ${sessionId} found its port taken by another process (attempt ${attempt} of ${SERVER_START_PORT_ATTEMPTS}); starting again on a new port`);
      }
    }
  }

  /** Wait for the server's health check and refuse a server of an unusable version. */
  private async checkHealth(sessionId: string, server: OpencodeServer): Promise<void> {
    let health: HealthReading;
    try {
      health = await this.waitHealthy(server, this.startTimeoutMs());
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const output = server.output.trim().split("\n").slice(-5).join(" | ");
      const portTaken = server.exited && PORT_TAKEN_OUTPUT.test(server.output);
      await this.stop(sessionId);
      const message = `opencode server did not start: ${why}${output ? ` (${output})` : ""}`;
      throw portTaken ? new PortTakenError(message) : new Error(message);
    }
    const refusal = healthRefusal(health);
    if (refusal) {
      this.markUnsupported(server.hostKey, refusal);
      await this.stop(sessionId);
      throw new Error(`opencode server refused: ${refusal}`);
    }
    server.api = opencodeApiOf(health.version);
    const tooOld = server.scoped ? scopedOpencodeVersionProblem(health.version) : undefined;
    if (tooOld) {
      await this.stop(sessionId);
      throw new ScopedServerRefusal(tooOld);
    }
  }

  /**
   * What a scoped server has loaded must be the department's set, or this throws (opencode-scoped-readback.ts). Asked at its
   * start and again before each turn and composer message: OpenCode 2.6 asks the signed-in Console organisation for its
   * configuration again every few minutes, so what the server loaded at its start says nothing of what it holds now. What
   * arrives while a turn is running is found before the next one, not in that turn. `skills`: the department's, when they
   * may have changed since the server was started.
   */
  private async readBackScoped(server: OpencodeServer, skills?: readonly string[]): Promise<void> {
    if (!server.scoped) return;
    const { expect } = server.scoped;
    const fault = await readBackScopedOpencode(server, skills ? { ...expect, skills } : expect);
    if (!fault) return;
    logger.warn(`opencode server for session ${server.sessionId} refused: ${fault.reason}`);
    throw new ScopedServerRefusal(fault.reason, fault.unread);
  }

  /** Stop this server, which drops every hold on it, unless the session has another by now. */
  private async stopOnly(sessionId: string, server: OpencodeServer): Promise<void> {
    if (this.servers.get(sessionId) === server) await this.stop(sessionId);
  }

  /**
   * The config is in the other API's shape: the version read before the start
   * was wrong. A remote host's facts are cached, and its opencode may have been
   * upgraded since; a local `--version` may have failed (read as 1.x). The
   * server is stopped, and a remote host's facts read again.
   */
  private async stagedForAnotherApi(server: OpencodeServer): Promise<boolean> {
    if (!server.stagedApi || server.stagedApi === server.api) return false;
    logger.warn(`opencode server for session ${server.sessionId} speaks API ${server.api} but its config was staged for ${server.stagedApi}; restaging`);
    if (server.remote) forgetRemoteFacts(server.remote.destination);
    await this.stop(server.sessionId);
    return true;
  }

  /** OpenCode 2 connects MCP servers lazily: wait for the staged ones (see
   *  v2WaitMcpReady), within what is left of the bootstrap budget. One that
   *  will not connect costs its tools, not the server; all of them failing
   *  refuses the server. */
  private async waitMcpConnected(server: OpencodeServer, spec: OpencodeServerSpec, since: number): Promise<void> {
    if (server.api !== 2 || !server.stagedApi) return;
    const names = Object.keys(buildOpencodeSessionConfig(spec.resolvedMcp)?.mcp ?? {});
    // A config staged only for a plugin (the command policy) has no MCP servers to wait for.
    if (names.length === 0) return;
    const left = Math.max(1_000, this.bootstrapTimeoutMs() - (Date.now() - since));
    const missing = await v2WaitMcpReady(server, names, { timeoutMs: left, settleMs: V2_MCP_SETTLE_MS });
    if (missing.length) logger.warn(`opencode server for session ${server.sessionId}: MCP server(s) not connected: ${missing.join(", ")}`);
    // One that will not connect costs its tools; none of them connecting (the
    // gateway's own among them) is a server that is not working, which a turn
    // would only find out 15 s later as a stream that never connects.
    if (names.length && missing.length === names.length) throw new Error(`none of its MCP servers connected (${missing.join(", ")})`);
  }

  private startTimeoutMs(): number {
    const ms = this.deps.limits?.()?.startTimeoutMs;
    return typeof ms === "number" && ms > 0 ? ms : DEFAULT_SERVER_START_TIMEOUT_MS;
  }

  private bootstrapTimeoutMs(): number {
    const ms = this.deps.limits?.()?.bootstrapTimeoutMs;
    return typeof ms === "number" && ms > 0 ? ms : DEFAULT_SERVER_BOOTSTRAP_TIMEOUT_MS;
  }

  private disableFff(): boolean {
    return this.deps.disableFff?.() ?? true;
  }

  private disableSubagents(): boolean {
    return this.deps.disableSubagents?.() ?? true;
  }

  /** What Hundredfold's settings put on the server's process (opencode-launch.ts). */
  private processOptions(): OpencodeProcessOptions {
    const commandTimeoutMs = this.deps.commandTimeoutMs?.() ?? 0;
    return { disableFff: this.disableFff(), disableSubagents: this.disableSubagents(), ...(commandTimeoutMs > 0 ? { commandTimeoutMs } : {}) };
  }

  /** What takes every account's key variable out of a process's inherited environment. */
  private scrubOpts(sessionId: string, spec: OpencodeServerSpec): { accounts?: OpencodeAccountStaging } {
    const accounts = this.deps.accounts?.({ sessionId, ...(spec.model ? { model: spec.model } : {}) });
    return accounts ? { accounts } : {};
  }

  /** The staging options a remote server adds to a remote `run` turn's: the accounts (their keys go in a 0600 file of their own, sourced by the remote `serve` and `run` only) and the command-timeout plugin. */
  private accountsOpts(sessionId: string, spec: OpencodeServerSpec): { opencodeAccounts?: OpencodeAccountStaging; opencodeCommandTimeout?: boolean } {
    const accounts = this.deps.accounts?.({ sessionId, ...(spec.model ? { model: spec.model } : {}) });
    return {
      ...(accounts ? { opencodeAccounts: accounts } : {}),
      ...((this.deps.commandTimeoutMs?.() ?? 0) > 0 ? { opencodeCommandTimeout: true } : {}),
    };
  }

  private pickLocalPort(): Promise<number> {
    return (this.deps.pickPort ?? freeLocalPort)();
  }

  /**
   * The staged configuration and the environment of a local server. A held session's server loads no plugin, not even
   * the gateway's own, and has a home and configuration of its own (heldLocalServerEnv). A department-scoped session's
   * server is given its stage directory's files by path and starts from the scoped environment (stageScopedLocalServer).
   */
  private stageLocalServer(
    sessionId: string,
    spec: OpencodeServerSpec,
    from: { api: OpencodeApi; processOptions: OpencodeProcessOptions; accounts: OpencodeAccountStaging | undefined; password: string },
  ): { configHandle: OpencodeConfigHandle; env: Record<string, string>; scoped?: OpencodeServer["scoped"]; held?: OpencodeServer["held"] } {
    if (spec.scoped) return this.stageScopedLocalServer(sessionId, { ...spec, scoped: spec.scoped }, from);
    const { api, processOptions, accounts, password } = from;
    const plugins = spec.held ? [] : localOpencodePlugins(api, processOptions.commandTimeoutMs ?? 0);
    const configHandle = writeOpencodeSessionConfig(spec.resolvedMcp, `${sessionId}.server`, api, plugins, accounts);
    const baseEnv = localServerEnv(sessionId, { ...processOptions, ...(accounts ? { accounts } : {}) }, password, configHandle, accounts);
    if (!spec.held) return { configHandle, env: baseEnv };
    const dirs = ensureHeldOpencodeDirs(sessionId);
    const held = { expect: heldExpectation(dirs.config, spec.resolvedMcp, configHandle) };
    return { configHandle, env: heldLocalServerEnv(dirs, baseEnv, configHandle), held };
  }

  /**
   * A scoped server's staging: the session's own config farm and home (rebuilt each start), the staged config with the stage
   * directory's `CLAUDE.md` and skills added by absolute path, and an environment from the scoped allow-list with discovery
   * off. What the read-back will accept goes with it. The gateway's own plugins (command policy, timeout) stay: they are the
   * session's safeguards, not configuration of the operator's.
   */
  private stageScopedLocalServer(
    sessionId: string,
    spec: OpencodeServerSpec & { scoped: OpencodeScopedSpec },
    from: { api: OpencodeApi; processOptions: OpencodeProcessOptions; accounts: OpencodeAccountStaging | undefined; password: string },
  ): { configHandle: OpencodeConfigHandle; env: Record<string, string>; scoped: NonNullable<OpencodeServer["scoped"]> } {
    const { api, processOptions, accounts, password } = from;
    const dirs = ensureScopedOpencodeDirs(sessionId);
    const plugins = localOpencodePlugins(api, processOptions.commandTimeoutMs ?? 0);
    const config = buildOpencodeSessionConfigFor(spec.resolvedMcp, api, plugins, accounts, scopedOpencodeConfig(spec.scoped.stageDir, spec.scoped.skills));
    const configHandle = writeOpencodeConfigFile(config, `${sessionId}.server`);
    const env = localServerEnv(sessionId, { ...processOptions, ...(accounts ? { accounts } : {}), scoped: dirs }, password, configHandle, accounts);
    const expect: ScopedReadbackExpectation = {
      mcp: Object.keys(buildOpencodeSessionConfig(spec.resolvedMcp)?.mcp ?? {}),
      skillsDir: path.join(spec.scoped.stageDir, ".claude", "skills"),
      skills: spec.scoped.skills,
      configSources: [...(configHandle.staged ? [configHandle.configPath] : []), path.join(dirs.configHome, "opencode")],
      plugins,
    };
    return { configHandle, env, scoped: { dirs, expect } };
  }

  private async spawnLocal(
    sessionId: string,
    spec: OpencodeServerSpec,
    fingerprint: string,
    password: string,
    knownApi?: OpencodeApi,
  ): Promise<OpencodeServer> {
    const bin = resolveBin("opencode", spec.bin || this.deps.bin?.());
    const port = await this.pickLocalPort();
    // A directory of its own, apart from the one a `run` turn stages: the
    // server reads it for its whole life, and a `run` turn deletes its copy
    // when it settles.
    const api = await localServerApi(bin, spec, knownApi);
    const processOptions = this.processOptions();
    const accounts = this.deps.accounts?.({ sessionId, ...(spec.model ? { model: spec.model } : {}) });
    const { configHandle, env, scoped, held } = this.stageLocalServer(sessionId, spec, { api, processOptions, accounts, password });
    logger.info(`opencode server starting for session ${sessionId}: ${bin} serve on 127.0.0.1:${port} (hundredfold tools: ${configHandle.staged ? "on" : "off"})`);
    if (sessionGrants()) Object.assign(env, serverWaitCap(undefined, await localOpencodeVersion(bin)));
    const inScope = startsInScope();
    const launched = sessionLaunch(bin, buildOpencodeServeArgs(port), sessionId, env);
    const proc = spawn(launched.bin, launched.args, {
      cwd: spec.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own group, so a stop reaches the tools it started as well.
      detached: process.platform !== "win32",
    });
    const url = `http://127.0.0.1:${port}`;
    return this.track({
      sessionId,
      hostKey: "local",
      fingerprint,
      apiUrl: url,
      hostUrl: url,
      password,
      bin,
      cwd: spec.cwd,
      proc,
      inScope,
      exited: false,
      ready: false,
      configHandle,
      ...(scoped ? { scoped } : {}),
      ...(held ? { held } : {}),
      ...(configHandle.staged ? { stagedApi: api } : {}),
      output: "",
    });
  }

  /**
   * A server on the employee's own host.
   *
   * It is staged exactly as a remote `run` turn is (same session home, same
   * 0600 env file, same MCP config), and carried by one long-lived ssh that
   * holds the reverse tunnel the MCP servers reach the gateway through, plus a
   * `-L` forward the gateway reaches the server's API through. Turns and the
   * terminal view connect to the server on its own host, over their own ssh.
   */
  private async spawnRemote(
    sessionId: string,
    spec: OpencodeServerSpec & { remoteHost: string },
    fingerprint: string,
    password: string,
  ): Promise<OpencodeServer> {
    const { staging, facts, gatewayPort } = await this.stageRemote(sessionId, spec, password);
    const bin = requireRemoteEngineBin(staging.destination, facts, "opencode");
    const handle: RemoteEngineHandle = { destination: staging.destination, pidFile: remoteServerPidFile(staging.sessionHome), bin };
    await reapStaleRemoteEngine(handle, "opencode server");

    const serverPort = await probeFreePort(staging.destination, facts);
    const localPort = await freeLocalPort();
    // With the accounts: the remote serve lists the key variables its MCP children drop, and the ssh client holds none of them.
    const processOptions = { ...this.processOptions(), ...this.scrubOpts(sessionId, spec) };
    // A scoped serve also starts from the scoped environment, pointed at its folders on the host. The local ssh client does not: it holds no configuration of opencode's.
    const serveOptions: OpencodeProcessOptions = staging.scoped ? { ...processOptions, scoped: staging.scoped.dirs } : processOptions;
    const inScope = startsInScope(staging.destination);
    const args = remoteServeSshArgs({ sessionId, spec, staging, facts, bin, gatewayPort, serverPort, localPort, pidFile: handle.pidFile, processOptions: serveOptions });
    logger.info(
      `opencode server starting REMOTE for session ${sessionId} on ${staging.destination}:${spec.remoteCwd} `
      + `(port ${serverPort}, forwarded from 127.0.0.1:${localPort}, tunnel ${staging.tunnelPort}→${gatewayPort}, `
      + `hundredfold tools: ${staging.opencodeConfigPath ? "on" : "off"})`,
    );
    const proc = spawn(resolveBin("ssh"), args, {
      cwd: HUNDREDFOLD_HOME,
      env: cleanEnv(sessionId, processOptions),
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    return this.track({
      sessionId,
      hostKey: spec.remoteHost,
      fingerprint,
      apiUrl: `http://127.0.0.1:${localPort}`,
      hostUrl: `http://127.0.0.1:${serverPort}`,
      password,
      bin,
      cwd: HUNDREDFOLD_HOME,
      remote: { destination: staging.destination, remoteCwd: spec.remoteCwd!, facts, staging, handle },
      proc,
      inScope,
      exited: false,
      ready: false,
      ...(staging.opencodeConfigPath ? { stagedApi: opencodeApiOf(facts.opencodeVersion) } : {}),
      ...(staging.scoped && spec.scoped ? { scoped: { dirs: staging.scoped.dirs, expect: remoteScopedExpectation(spec, spec.scoped, staging.scoped) } } : {}),
      output: "",
    });
  }

  /** Wake-check the host and stage the session there exactly as a remote `run`
   *  turn is staged, plus the server password in the 0600 env file. */
  private async stageRemote(
    sessionId: string,
    spec: OpencodeServerSpec & { remoteHost: string },
    password: string,
  ): Promise<{ staging: RemoteOpencodeStaging; facts: RemoteFacts; gatewayPort: number }> {
    const remote = this.deps.remote?.();
    assertRemoteTarget(spec, remote);
    const gatewayPort = this.deps.gatewayPort?.() ?? 0;
    if (!gatewayPort) throw new Error("remote spawn needs the gateway's port for the reverse tunnel, and none was provided");
    const readiness = await ensureRemoteReady(spec, remote, { engine: "opencode", allowWake: false });
    if (!readiness.ready) throw new Error(`remote host not ready: ${readiness.reason}`);
    // A scoped server's binary is held to the version its confinement was verified on, from the host's facts, before anything is written there.
    const tooOld = spec.scoped ? scopedOpencodeVersionProblem(readiness.facts.opencodeVersion) : undefined;
    if (tooOld) {
      // The host's facts are cached for the gateway's life: an upgrade of its opencode must be seen at the next turn, not at a restart.
      forgetRemoteFacts(sshDestination(spec));
      throw new ScopedServerRefusal(tooOld);
    }
    const staging = await prepareRemoteSession({
      target: spec,
      remote: remote!,
      facts: readiness.facts,
      engine: "opencode",
      hundredfoldSessionId: sessionId,
      gatewayPort,
      ...(spec.resolvedMcp ? { resolvedMcp: spec.resolvedMcp } : {}),
      sessionEnv: { OPENCODE_SERVER_PASSWORD: password },
      ...this.accountsOpts(sessionId, spec),
    });
    return { staging, facts: readiness.facts, gatewayPort };
  }

  private track(server: OpencodeServer): OpencodeServer {
    const keep = (d: Buffer) => {
      server.output = (server.output + d.toString()).slice(-OUTPUT_MAX);
    };
    server.proc.stdout?.on("data", keep);
    server.proc.stderr?.on("data", keep);
    server.proc.on("error", (err) => {
      server.output = `${server.output}\n${err.message}`.slice(-OUTPUT_MAX);
      this.onExit(server, null);
    });
    server.proc.on("exit", (code) => this.onExit(server, code));
    return server;
  }

  private onExit(server: OpencodeServer, code: number | null): void {
    if (server.exited) return;
    server.exited = true;
    if (this.servers.get(server.sessionId) === server) {
      logger.info(`opencode server for session ${server.sessionId} exited (code ${code ?? "signal"})`);
      this.lifecycle.releaseSession(server.sessionId);
    }
  }

  private handleFor(server: OpencodeServer): PtyHandle {
    return {
      pid: server.proc.pid ?? 0,
      get killed() { return server.exited; },
      kill: (signal?: string) => this.kill(server, (signal as NodeJS.Signals | undefined) ?? "SIGTERM"),
    };
  }

  /** Stop one server. Remote: the server over there first (with its tools),
   *  then the local ssh client — the same order a remote `run` turn is killed
   *  in, and for the same reason. */
  private kill(server: OpencodeServer, signal: NodeJS.Signals): void {
    if (server.exited) return;
    const signalLocal = () => signalGroup(server.proc, signal);
    if (!server.remote || signal === "SIGKILL") {
      signalLocal();
      return;
    }
    void this.remoteKills.start(server.remote.handle, server.sessionId).finally(signalLocal);
  }

  private forget(sessionId: string): void {
    const server = this.servers.get(sessionId);
    if (!server) return;
    this.servers.delete(sessionId);
    this.holds.clear(sessionId);
    cleanupOpencodeSessionConfig(server.configHandle);
    if (server.scoped) removeScopedOpencodeDirs(sessionId);
    for (const listener of this.releasedListeners) listener(sessionId);
    if (this.servers.size === 0) this.disarmSweep();
  }

  private armSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.enforceIdleLimits(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  private disarmSweep(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  // ── HTTP ─────────────────────────────────────────────────────────────────

  /** Wait for the server to answer its health check; resolves to what it says about its version. */
  private async waitHealthy(server: OpencodeServer, timeoutMs: number): Promise<HealthReading> {
    const deadline = Date.now() + timeoutMs;
    let last = "no answer";
    // A server that lost its port exits at once, while the port's new owner may
    // never answer a health check: an exit must end the wait, not the check's timeout.
    const exited = new Promise<never>((_, reject) => {
      const gone = () => reject(new Error("the server process exited"));
      if (server.exited) gone();
      server.proc.on("exit", gone);
      server.proc.on("error", gone);
    });
    exited.catch(() => undefined);
    while (Date.now() < deadline) {
      if (server.exited) throw new Error("the server process exited");
      try {
        const reading = await Promise.race([this.readHealth(server), exited]);
        if ("failed" in reading) last = reading.failed;
        else return reading;
      } catch (err) {
        last = err instanceof Error ? err.message : String(err);
      }
      await sleep(HEALTH_POLL_MS);
    }
    throw new Error(`no healthy answer within ${timeoutMs}ms (${last})`);
  }

  /** One health check: what the server says about its version, or why that could not be read. */
  private async readHealth(server: OpencodeServer): Promise<HealthReading | { failed: string }> {
    const health = await this.request(server, "/global/health", { method: "GET" });
    // Not JSON: an OpenCode 2 server answers every v1 route with its web UI.
    // Its own version is on `/api/info`.
    if (typeof health === "string") {
      const info = await this.apiInfoVersion(server);
      return "failed" in info ? info : { notJson: true, version: info.version };
    }
    const version = health && typeof health === "object" ? (health as { version?: unknown }).version : undefined;
    return { notJson: false, version: typeof version === "string" && version ? version : undefined };
  }

  /** What `/api/info` said: a version (possibly none) from a server that
   *  answered, or `failed` when the request did not get an answer to go by (no
   *  answer, or a status such as 401 or 5xx). Only a route that is not there (404)
   *  or an answer without a version is "no version"; a request that failed says
   *  nothing about the server, so the caller asks again. */
  private async apiInfoVersion(server: OpencodeServer): Promise<{ failed: string } | { version: string | undefined }> {
    let info: unknown;
    try {
      info = await this.request(server, "/api/info", { method: "GET" });
    } catch (err) {
      if (err instanceof RequestStatusError && err.status === 404) return { version: undefined };
      return { failed: err instanceof Error ? err.message : String(err) };
    }
    const version = info && typeof info === "object" ? (info as { version?: unknown }).version : undefined;
    return { version: typeof version === "string" && version ? version : undefined };
  }

  /**
   * Wait until the server's event stream connects, i.e. until opencode has
   * bootstrapped the instance for its directory — which a turn's first request
   * would otherwise pay for inside its own short connect budget.
   *
   * `/global/health` answers without an instance. The first request that needs
   * one (`/event` included: `server.connected` is sent only once it exists)
   * loads the config and the plugins, and a config directory whose plugins'
   * dependencies are not installed yet has them installed first — `npm install
   * @opencode-ai/plugin`, or fetching an npm plugin not yet cached. On
   * harry-box (opencode 1.18.32) that took 5.6–24.5 s against ~0.2 s once
   * installed. Opening the stream is the same request the turn makes, so a
   * server that is ready here answers the turn's at once.
   */
  private async waitBootstrapped(server: OpencodeServer, timeoutMs: number): Promise<void> {
    if (server.exited) throw new Error("the server process exited");
    const controller = new AbortController();
    let why = "";
    const stop = (reason: string) => {
      why ||= reason;
      controller.abort();
    };
    const timer = setTimeout(() => stop(`the instance did not bootstrap within ${timeoutMs}ms`), timeoutMs);
    // A remote server's API is an ssh forward, which can outlive the server.
    const exitWatch = setInterval(() => { if (server.exited) stop("the server process exited"); }, HEALTH_POLL_MS);
    try {
      const res = await fetch(`${server.apiUrl}${server.api === 2 ? "/api/event" : "/event"}`, {
        headers: { authorization: basicAuthHeader(server.password), accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`GET /event answered ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) throw new Error("its event stream closed before the instance bootstrapped");
        buffer = (buffer + decoder.decode(value, { stream: true })).slice(-OUTPUT_MAX);
        if (/"type"\s*:\s*"server\.connected"/.test(buffer)) return;
      }
    } catch (err) {
      if (why) throw new Error(why);
      throw err;
    } finally {
      clearTimeout(timer);
      clearInterval(exitWatch);
      controller.abort();
    }
  }

  private async busySessions(server: OpencodeServer): Promise<string[]> {
    if (server.api === 2) return await v2RunningSessions(server);
    const body = await this.request(server, "/session/status", { method: "GET" });
    const status = body && typeof body === "object" ? body as Record<string, { type?: string }> : {};
    return Object.entries(status)
      .filter(([, value]) => value && typeof value === "object" && value.type && value.type !== "idle")
      .map(([id]) => id);
  }

  private async request(server: OpencodeServer, route: string, init: RequestInit): Promise<unknown> {
    const res = await fetch(`${server.apiUrl}${route}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), authorization: basicAuthHeader(server.password) },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) throw new RequestStatusError(`${init.method ?? "GET"} ${route} answered ${res.status}`, res.status);
    const text = await res.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
}

/**
 * The ssh that carries a remote `opencode serve`.
 *
 * A tty, so a dropped connection reaches the server as a hangup rather than
 * leaving it running with nobody able to reach it; the pid file is for the
 * deliberate stop, which also has to end the tools it started. The reverse
 * tunnel is for its MCP servers, the `-L` forward for the gateway's API calls.
 */
export function remoteServeSshArgs(o: {
  sessionId: string;
  spec: OpencodeServerSpec;
  staging: RemoteOpencodeStaging;
  facts: RemoteFacts;
  bin: string;
  gatewayPort: number;
  serverPort: number;
  localPort: number;
  pidFile: string;
  processOptions: OpencodeProcessOptions;
}): string[] {
  return buildSshSpawnArgs({
    destination: o.staging.destination,
    tunnelPort: o.staging.tunnelPort,
    gatewayPort: o.gatewayPort,
    remoteCwd: o.spec.remoteCwd!,
    remoteEnv: {
      HUNDREDFOLD_HOME: o.staging.sessionHome,
      HUNDREDFOLD_SESSION_ID: o.sessionId,
      ...remoteOpencodeProcessEnv(o.processOptions),
      ...serverWaitCap(o.staging.destination, o.facts.opencodeVersion),
      ...(o.staging.opencodeConfigPath ? { OPENCODE_CONFIG: o.staging.opencodeConfigPath } : {}),
    },
    envFile: o.staging.envFilePath,
    ...(o.staging.accountKeysFilePath ? { extraEnvFile: o.staging.accountKeysFilePath } : {}),
    ...remoteScopedSshOptions(o.processOptions),
    pathPrepend: [remoteNodeDir(o.facts), remoteSessionBinDir(o.staging.sessionHome)],
    bin: o.bin,
    args: buildOpencodeServeArgs(o.serverPort),
    allocateTty: true,
    pidFile: o.pidFile,
    localForwards: [{ localPort: o.localPort, remotePort: o.serverPort }],
  });
}

/**
 * What a scoped server on a host may have loaded: the department's set, by the host's own paths. The server reports its skills
 * and configuration by those, which the gateway's filesystem has no say in, so no path is resolved here.
 */
function remoteScopedExpectation(
  spec: OpencodeServerSpec,
  scoped: OpencodeScopedSpec,
  staged: NonNullable<RemoteOpencodeStaging["scoped"]>,
): ScopedReadbackExpectation {
  return {
    mcp: Object.keys(buildOpencodeSessionConfig(spec.resolvedMcp)?.mcp ?? {}),
    skillsDir: path.posix.join(staged.stageDir, ".claude", "skills"),
    skills: scoped.skills,
    configSources: staged.configSources,
    plugins: staged.plugins,
    resolvePath: (file) => file,
  };
}

function idleTtl(limits: OpencodeServerConfig | undefined): number {
  const ms = limits?.idleTtlMs;
  return typeof ms === "number" && ms > 0 ? ms : DEFAULT_SERVER_IDLE_TTL_MS;
}

/** Where a remote `opencode serve` records its pid — apart from the per-turn
 *  client's `engine.pid`, since both run at once. */
export function remoteServerPidFile(sessionHome: string): string {
  return path.posix.join(sessionHome, "tmp", "opencode-server.pid");
}

function signalGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (process.platform !== "win32" && proc.pid) process.kill(-proc.pid, signal);
    else proc.kill(signal);
  } catch (err) {
    logger.debug(`Failed to send ${signal} to opencode server: ${err instanceof Error ? err.message : err}`);
  }
}

async function waitForExit(server: OpencodeServer, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!server.exited && Date.now() < deadline) await sleep(50);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}
