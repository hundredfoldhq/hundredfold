import { execFileSync, execSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_PATH, PID_FILE, GATEWAY_INFO_FILE, HUNDREDFOLD_HOME, HUNDREDFOLD_HOME_IDENTITY } from "../shared/paths.js";
import { envAliases, setEnv } from "../shared/codename-env.js";
import { resolveHomeIdentity } from "../shared/home.js";
import { HUNDREDFOLD_INSTANCE_IDENTITY_ENV_KEYS } from "../shared/sandbox-env.js";
import { logger, writeLogSynchronously } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { startGateway } from "./server.js";
import { loadConfig } from "../shared/config.js";
import { gatewayBaseUrl, readGatewayInfo, recordedByAnotherHome } from "./gateway-info.js";
import { ensureGatewayAuthToken } from "./auth.js";
import { buildRestartEntryArgv } from "./restart-entry-options.js";
import { describePortHolder, formatOwnHomeHeldError, formatPortHeldError, formatPortUncheckedError } from "./port-holder.js";
import { syncShippedSkills } from "../migrations/sync-on-boot.js";
import { readProcessHundredfoldHome, type ProcessHundredfoldHomeLookup } from "./process-home.js";
import { withOpencodeAccountKeys } from "../shared/child-env.js";
import { pidsHoldingSockets, readProcListeners } from "./proc-port-owner.js";
import { parseNetstatListeners, readNetstatTable } from "./netstat.js";
import { launchUnderway, recordLaunch } from "./launch-record.js";
import { homeServedByDaemon, isGatewayPidOfHome, isShownGatewayOfHome, readPidFile, shownGatewaysOf } from "./home-gateway.js";
import { readProcessIdentity } from "./recorded-process.js";

export { resolveLocalGatewayConnection, type LocalGatewayConnection } from "./local-gateway-connection.js";
export { parseNetstatAddress } from "./netstat.js";
export { readProcessHundredfoldHome, type ProcessHundredfoldHomeLookup } from "./process-home.js";

export async function startForeground(config: HundredfoldConfig): Promise<void> {
  // Before anything of a session can run: see recordLaunch.
  recordLaunch({ home: HUNDREDFOLD_HOME_IDENTITY });
  syncShippedSkills();
  writeLogSynchronously(true);
  const cleanup = await startGateway(config).finally(() => writeLogSynchronously(false));

  let shuttingDown = false;
  // At exit and no sooner: until then this gateway may still hold the port. Nothing else withdraws the file
  // when a signal ends the daemon, as at a reboot, and the number is another process's after it.
  process.on("exit", () => removePidFileOf(process.pid));

  const shutdown = async () => {
    if (shuttingDown) {
      logger.info("Forced exit");
      process.exit(1);
    }
    shuttingDown = true;
    logger.info("Shutting down gateway...");

    // Force exit if graceful shutdown takes too long
    const forceTimer = setTimeout(() => {
      logger.warn("Graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, 5000);
    forceTimer.unref();

    await cleanup();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** Tells the daemon to leave the home to a gateway that began to start while it was loading. */
const IF_STOPPED_FLAG = "--if-stopped";

/** Whether this daemon was told to give way and another launch is under way. It then withdraws its PID file. */
export function daemonGivesWay(argv: string[] = process.argv): boolean {
  if (!argv.includes(IF_STOPPED_FLAG) || !launchUnderway(HUNDREDFOLD_HOME_IDENTITY)) return false;
  removePidFileOf(process.pid);
  return true;
}

/**
 * Remove the PID file if it still names `pid`. It may go at any moment, as the gateway it names exits, or
 * name a fresh daemon already; one that cannot be removed is stale and is judged as that when it is read.
 */
function removePidFileOf(pid: number): void {
  if (!Object.is(readPidFile(HUNDREDFOLD_HOME), pid)) return;
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch { /* best effort */ }
}

/** Built layout puts this file at dist/src/gateway/; the fallback covers the rest. */
function resolveEntryScript(name: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, name),
    path.resolve(here, "..", "..", "dist", "src", "gateway", name),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

export function startDaemon(config: HundredfoldConfig, options: { ifStopped?: boolean } = {}): ChildProcess {
  const entryScript = resolveEntryScript("daemon-entry.js");

  const child = spawn(process.execPath, [entryScript, ...(options.ifStopped ? [IF_STOPPED_FLAG] : [])], {
    detached: true,
    stdio: "ignore",
    env: buildGatewayChildEnv(config),
  });

  if (child.pid) {
    fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
    fs.writeFileSync(PID_FILE, String(child.pid));
    logger.info(`Gateway daemon started with PID ${child.pid}`);
  }

  child.unref();
  return child;
}

/**
 * Restart the gateway from a DETACHED, reparented helper process.
 *
 * The whole point: a `hundredfold stop && hundredfold start` run from *inside* a gateway
 * session fails because `stop` kills the gateway, whose shutdown kills all PTYs
 * — including the very session running the command — so `start` never executes.
 * This spawns a helper (restart-entry.js) detached + unref'd with no IPC, so it
 * is reparented to launchd/init and SURVIVES the gateway's killAll(). The
 * helper does stop → waitForPortFree → startDaemon out of band. The returning
 * gateway then resumes the interrupted session.
 */
export interface LifecycleKillOptions {
  takePort?: boolean;
}

export interface RestartDetachedOptions extends LifecycleKillOptions {
  port?: number;
}

export const CONTAINER_RESTART_UNSUPPORTED_MESSAGE =
  "Gateway self-restart is unsupported inside Docker; use docker compose restart hundredfold instead.";

export function restartDetached(options: RestartDetachedOptions = {}): void {
  if (process.env.HUNDREDFOLD_CONTAINER === "1") {
    throw new Error(CONTAINER_RESTART_UNSUPPORTED_MESSAGE);
  }
  assertContainerTakeoverSafe(options);
  const loadedConfig = loadConfig();
  const port = options.port ?? loadedConfig.gateway.port ?? 7777;
  const config: HundredfoldConfig = {
    ...loadedConfig,
    gateway: { ...loadedConfig.gateway, port },
  };
  const entryScript = resolveEntryScript("restart-entry.js");

  const args = buildRestartEntryArgv(entryScript, { port, takePort: options.takePort });

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    env: buildGatewayChildEnv(config),
  });

  if (child.pid) {
    logger.info(`Gateway restart helper started with PID ${child.pid}`);
  }

  child.unref();
}

export function buildGatewayChildEnv(
  config: HundredfoldConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const port = config.gateway.port || 7777;
  const host = config.gateway.host || "127.0.0.1";
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (shouldScrubGatewayChildEnv(key)) continue;
    if (value !== undefined) env[key] = value;
  }
  setEnv(env, "HOME", HUNDREDFOLD_HOME);
  setEnv(env, "HOME_IDENTITY", HUNDREDFOLD_HOME_IDENTITY);
  setEnv(env, "BINDING_HOME", HUNDREDFOLD_HOME_IDENTITY);
  setEnv(env, "HOST", host);
  setEnv(env, "PORT", String(port));
  setEnv(env, "GATEWAY_URL", gatewayBaseUrl({ port, host }));
  setEnv(env, "GATEWAY_TOKEN", ensureGatewayAuthToken(HUNDREDFOLD_HOME));
  // The successor gateway reads the account keys at its own config load; this one took them out of its environment.
  return withOpencodeAccountKeys(env);
}

const GATEWAY_CHILD_ENV_SCRUB_EXACT: ReadonlySet<string> = new Set([
  // A restart re-launches the SAME instance, so its name stays; every other identity
  // variable is re-derived below from this gateway's own home and config.
  ...HUNDREDFOLD_INSTANCE_IDENTITY_ENV_KEYS.filter((key) => !envAliases("INSTANCE").includes(key)),
  "CODEX",
  "CLAUDECODE",
  "ANTHROPIC_BASE_URL",
  "GROK_CLAUDE_MCPS_ENABLED",
  "GROK_CURSOR_MCPS_ENABLED",
  "HERMES_YOLO_MODE",
  "HERMES_ACCEPT_HOOKS",
  // `hundredfold restart` from an opencode session re-launches the daemon as that
  // session's child, so without this the new daemon inherits the parent
  // session's staged OPENCODE_CONFIG — which cleanEnv then passes to every
  // opencode turn that stages none of its own. Exact names only: the operator's
  // OPENCODE_CONFIG_DIR / OPENCODE_DISABLE_* settings must survive.
  "OPENCODE",
  "OPENCODE_PID",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_CONFIG",
]);

function shouldScrubGatewayChildEnv(key: string): boolean {
  return (
    GATEWAY_CHILD_ENV_SCRUB_EXACT.has(key) ||
    key.startsWith("CODEX_") ||
    key.startsWith("CLAUDE_CODE_")
  );
}

/**
 * Send SIGTERM to the running gateway. Returns the PID that was signaled (or
 * was found already gone), or null if nothing was running.
 *
 * Deliberately does NOT delete the PID file after a successful SIGTERM: the
 * gateway keeps shutting down (gracefully, up to ~5s) after the signal, and
 * unlinking early opens a race window where the gateway is still running and
 * holding the port but a concurrent start/status sees "not running". The file
 * is removed by the gateway as it exits. One left by a gateway that was killed is
 * stale: getStatus() and stop() check whose the number is, and startDaemon()
 * overwrites the file. stopAndWait() removes it once the process has exited.
 */
export type PortOwnerLookup =
  | { status: "found"; pid: number }
  | { status: "none" }
  | { status: "unknown" };

export function selectPortOwnerPid(
  pids: number[],
  commandLooksLikeGateway: (pid: number) => boolean = pidLooksLikeGateway,
): number | undefined {
  return pids.find(commandLooksLikeGateway) ?? pids[0];
}

export class PortOwnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortOwnershipError";
  }
}

export class UnsafeContainerTakeoverError extends Error {
  constructor() {
    super(
      "--take-port is disabled inside Docker because one-off commands use the shared container home and Claude volume. Stop the container, or run the other instance in its own container with dedicated volumes and a published port.",
    );
    this.name = "UnsafeContainerTakeoverError";
  }
}

function assertContainerTakeoverSafe(options: LifecycleKillOptions): void {
  if (options.takePort && process.env.HUNDREDFOLD_CONTAINER === "1") {
    throw new UnsafeContainerTakeoverError();
  }
}

export function shouldSignalPidFileProcess(
  pid: number,
  portOwner: PortOwnerLookup,
  commandLooksLikeGateway: boolean,
): boolean {
  if (portOwner.status === "found") return portOwner.pid === pid;
  return commandLooksLikeGateway;
}

export function assertPortTakeoverAllowed(port: number, options: LifecycleKillOptions = {}): void {
  assertContainerTakeoverSafe(options);
  if (options.takePort) return;

  const portOwner = lookupPidOnPort(port);
  if (portOwner.status === "none") return;
  if (portOwner.status === "unknown") throw new PortOwnershipError(formatPortUncheckedError(port));

  assertPidBelongsToThisInstance(portOwner.pid, port, options);
}

/** The home `pid` runs for: the one a daemon serves, else the one its environment names. */
function homeOfProcess(pid: number): ProcessHundredfoldHomeLookup {
  const served = homeServedByDaemon(pid);
  if (served === undefined) return readProcessHundredfoldHome(pid);
  return { status: "found", hundredfoldHome: served, identity: resolveHomeIdentity(served) };
}

/**
 * Only what is shown to be this home's gateway is signalled, or sent its token, without --take-port. An
 * environment naming this home is not enough: everything its agents start inherits it.
 */
function assertPidBelongsToThisInstance(
  pid: number,
  port: number,
  options: LifecycleKillOptions,
): void {
  if (options.takePort) return;
  if (isShownGatewayOfHome(HUNDREDFOLD_HOME, pid)) return;
  if (!pidIsAlive(pid)) return;

  const owner = homeOfProcess(pid);
  // A gateway.json copied from a running instance's home records THAT gateway's pid
  // and port; it vouches for nothing here, but it does say whose gateway it is.
  const info = owner.status === "found" ? null : readGatewayInfo(GATEWAY_INFO_FILE);
  const copied = info?.pid === pid && info.port === port && recordedByAnotherHome(info, HUNDREDFOLD_HOME_IDENTITY);
  const holder = describePortHolder({ pid, port, env: owner, copiedFrom: copied ? info.home : undefined });
  if (holder.kind === "instance" && resolveHomeIdentity(holder.home) === HUNDREDFOLD_HOME_IDENTITY) {
    throw new PortOwnershipError(formatOwnHomeHeldError(port, pid, CONFIG_PATH));
  }
  throw new PortOwnershipError(formatPortHeldError(port, holder, CONFIG_PATH));
}

/**
 * Whether the gateway listening on `port` is this instance's own. Nothing listening, a
 * listener that belongs to another home, or one that cannot be attributed is not —
 * callers use this before handing that listener this instance's bearer token.
 */
export function portOwnedByThisInstance(port: number): boolean {
  const owner = lookupPidOnPort(port);
  if (owner.status !== "found") return false;
  try {
    assertPidBelongsToThisInstance(owner.pid, port, {});
    return true;
  } catch {
    return false;
  }
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A process sent SIGTERM, as it was just before. */
interface Signalled {
  pid: number;
  identity: string | undefined;
  /** Shown to be this home's gateway, rather than stopped for --take-port. */
  shown: boolean;
}

function identify(pid: number): Signalled {
  return { pid, identity: readProcessIdentity(pid), shown: isShownGatewayOfHome(HUNDREDFOLD_HOME, pid) };
}

/** SIGTERM; a process that has already gone is as good as stopped. */
function terminate(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
    logger.info(`Sent SIGTERM to gateway process ${pid}`);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    logger.warn(`Process ${pid} already gone.`);
  }
}

/**
 * Signals this home's gateway wherever it listens, as `start --port` puts it off the configured port. What
 * else holds `port` is signalled only with --take-port. Returns what was signalled.
 */
function signalGateway(port?: number, options: LifecycleKillOptions = {}): Signalled[] {
  assertContainerTakeoverSafe(options);
  const targetPort = port ?? resolvePort();

  const own = shownGatewaysOf(HUNDREDFOLD_HOME);
  if (own.length === 0) {
    const found = signalUnshown(targetPort, options);
    return found ? [found] : [];
  }

  // A daemon that has withdrawn its PID file and record is named by the port alone.
  const holder = lookupPidOnPort(targetPort);
  const alsoHolding = holder.status === "found" && !own.includes(holder.pid)
    && (options.takePort || isShownGatewayOfHome(HUNDREDFOLD_HOME, holder.pid));
  return (alsoHolding ? [...own, holder.pid] : own).map((pid) => {
    const found = identify(pid);
    terminate(pid);
    return found;
  });
}

/** With no gateway shown to be this home's: what the PID file names, else what holds `targetPort`. */
function signalUnshown(targetPort: number, options: LifecycleKillOptions): Signalled | null {
  // Try PID file first
  const pid = readPidFile(HUNDREDFOLD_HOME);
  if (pid !== undefined) {
    const portOwner = lookupPidOnPort(targetPort);
    const commandLooksLikeGateway = pidLooksLikeGateway(pid);
    // A PID file copied along with another instance's home names that instance's
    // gateway. It does not hold our port, so --take-port gives no licence to stop it.
    const owner = homeOfProcess(pid);
    const foreignAndOffPort = portOwner.status !== "found" && owner.status === "found"
      && owner.identity !== HUNDREDFOLD_HOME_IDENTITY && !isShownGatewayOfHome(HUNDREDFOLD_HOME, pid);
    if (foreignAndOffPort || !shouldSignalPidFileProcess(pid, portOwner, commandLooksLikeGateway)) {
      logger.warn(
        foreignAndOffPort
          ? `PID file points to ${pid}, which belongs to another instance and does not own port ${targetPort}. Cleaning up stale PID file.`
          : portOwner.status === "none"
          ? `PID file points to ${pid}, but no process owns port ${targetPort}. Cleaning up stale PID file.`
          : portOwner.status === "unknown"
            ? `PID file points to ${pid}, but port ${targetPort} ownership could not be verified and the process does not look like Hundredfold. Cleaning up stale PID file.`
            : `PID file points to ${pid}, but port ${targetPort} is owned by ${portOwner.pid}. Cleaning up stale PID file.`,
      );
      removePidFileOf(pid);
    } else {
      assertPidBelongsToThisInstance(pid, targetPort, options);
      const found = identify(pid);
      try {
        process.kill(pid, "SIGTERM");
        logger.info(`Sent SIGTERM to gateway process ${pid}`);
        return found;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ESRCH") {
          logger.warn(`Process ${pid} not found. Cleaning up stale PID file.`);
          removePidFileOf(pid);
        } else {
          throw err;
        }
      }
    }

    // PID file existed but was stale; fall through to kill by port.
  }

  // No PID file — try to kill whatever is listening on the port
  const portOwner = lookupPidOnPort(targetPort);
  if (portOwner.status === "found") {
    const pid = portOwner.pid;
    assertPidBelongsToThisInstance(pid, targetPort, options);
    const found = identify(pid);
    try {
      process.kill(pid, "SIGTERM");
      logger.info(`Killed process ${pid} on port ${targetPort}`);
      return found;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") {
        logger.warn(`Process ${pid} already gone.`);
        return found;
      }
      throw err;
    }
  }
  if (portOwner.status === "unknown") {
    logger.warn(`Could not determine process listening on port ${targetPort}.`);
    return null;
  }

  logger.warn(`No PID file found and nothing listening on port ${targetPort}.`);
  return null;
}

export function stop(port?: number, options: LifecycleKillOptions = {}): boolean {
  return signalGateway(port, options).length > 0;
}

/**
 * Stop the gateway and wait until the process has actually exited (bounded by
 * `timeoutMs`), then remove the PID file. This is the race-free variant used
 * by the restart path: the PID file stays on disk for the whole shutdown so a
 * concurrent start/status keeps seeing "running" until the port is truly
 * released. Returns true if something was signaled, false if nothing was
 * running.
 */
export async function stopAndWait(
  port?: number,
  timeoutMs = 10_000,
  options: LifecycleKillOptions = {},
): Promise<boolean> {
  const targetPort = port ?? resolvePort();
  // The port is taken next, so refuse before anything is stopped when it cannot be.
  const holder = lookupPidOnPort(targetPort);
  if (holder.status === "found") assertPidBelongsToThisInstance(holder.pid, targetPort, options);

  const signalled = signalGateway(targetPort, options);
  await Promise.all(signalled.map((each) => waitOrKill(each, targetPort, timeoutMs, options)));
  return signalled.length > 0;
}

async function waitOrKill(
  { pid, identity, shown }: Signalled,
  targetPort: number,
  timeoutMs: number,
  options: LifecycleKillOptions,
): Promise<void> {
  const exited = await waitForPidExit(pid, timeoutMs);
  if (!exited && (identity === undefined || readProcessIdentity(pid) === identity)) {
    // One shown to be the gateway when signalled is still it, though it may since have withdrawn its
    // record and closed its port. Where that cannot be told, it has to verify again.
    if (!shown || identity === undefined) {
      const portOwner = lookupPidOnPort(targetPort);
      if (!shouldSignalPidFileProcess(pid, portOwner, pidLooksLikeGateway(pid))) {
        logger.warn(`Process ${pid} no longer verifies as the gateway for port ${targetPort} after SIGTERM — not force-killing it`);
        removePidFileOf(pid);
        return;
      }
      assertPidBelongsToThisInstance(pid, targetPort, options);
    }
    logger.warn(`Process ${pid} still alive after ${timeoutMs}ms — forcing exit`);
    try {
      process.kill(pid, "SIGKILL");
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ESRCH") throw err;
    }
    const killed = await waitForPidExit(pid, 3_000);
    if (!killed) {
      logger.warn(`Process ${pid} still alive after SIGKILL — leaving PID file in place`);
      return;
    }
  }

  // Only remove the PID file if it still refers to the process we stopped —
  // a fresh daemon may have overwritten it already.
  removePidFileOf(pid);
}

/** Poll kill(pid, 0) until the process is gone, or `timeoutMs` elapses. */
async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true; // ESRCH (or EPERM on a recycled PID) — treat as exited
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function resolvePort(): number {
  try {
    const config = loadConfig();
    return config.gateway?.port || 7777;
  } catch {
    return 7777;
  }
}

function resolveHost(): string {
  try {
    const config = loadConfig();
    return config.gateway?.host || "127.0.0.1";
  } catch {
    return "127.0.0.1";
  }
}

function lsofListenerHost(name: string): string {
  const ipv6 = name.match(/^\[([^\]]+)\]:\d+$/);
  if (ipv6) return ipv6[1];
  const portSeparator = name.lastIndexOf(":");
  return portSeparator === -1 ? name : name.slice(0, portSeparator);
}

function listenerOverlapsHost(listenerHost: string, configuredHost: string): boolean {
  if (
    listenerHost === "*" ||
    configuredHost === "0.0.0.0" ||
    configuredHost === "::"
  ) {
    return true;
  }
  if (configuredHost === "localhost") {
    return listenerHost === "127.0.0.1" || listenerHost === "::1";
  }
  // lsof -n reports numeric addresses. Stay conservative for configured
  // hostnames that cannot be compared without DNS resolution.
  return net.isIP(configuredHost) === 0 || listenerHost === configuredHost;
}

function selectLsofPortOwnerPid(output: string, host: string): number | undefined {
  let pid: number | undefined;
  const matchingPids = new Set<number>();
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      const parsed = parseInt(line.slice(1), 10);
      pid = isNaN(parsed) ? undefined : parsed;
    } else if (
      pid !== undefined &&
      line.startsWith("n") &&
      listenerOverlapsHost(lsofListenerHost(line.slice(1)), host)
    ) {
      matchingPids.add(pid);
    }
  }
  return selectPortOwnerPid([...matchingPids]);
}

/** Pick the pid listening on `port` at an address that overlaps `host`.
 *
 *  The previous Windows lookup took the pid from the first `findstr LISTENING`
 *  row and ignored the address entirely, so a listener bound to a DIFFERENT
 *  interface (a proxy on ::1, say) was reported as owning the configured
 *  loopback address — the same defect that was fixed for lsof but never here. */
export function selectNetstatPortOwnerPid(output: string, host: string, port: number): PortOwnerLookup {
  const listeners = parseNetstatListeners(output, port);
  if (!listeners) return { status: "unknown" };
  // lsof -n renders a wildcard bind as "*"; netstat spells it 0.0.0.0 or [::].
  // Normalise so both platforms share listenerOverlapsHost's semantics.
  const matching = listeners.filter((listener) =>
    listenerOverlapsHost(listener.host === "0.0.0.0" || listener.host === "::" ? "*" : listener.host, host));
  const pid = selectPortOwnerPid([...new Set(matching.map((listener) => listener.pid))]);
  return pid === undefined ? { status: "none" } : { status: "found", pid };
}

/** `host` is this home's configured one unless the caller is asking about another instance's gateway. */
export function lookupPidOnPort(port: number, host = resolveHost()): PortOwnerLookup {
  try {
    if (process.platform === "win32") {
      const output = readNetstatTable();
      if (!output) return { status: "unknown" }; // netstat always prints a header
      return selectNetstatPortOwnerPid(output, host, port);
    } else if (process.platform === "linux") {
      return lookupPidInProc(port, host);
    } else {
      const output = execFileSync(
        process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
        ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"],
        { encoding: "utf-8" },
      ).trim();
      if (!output) return { status: "none" };
      const pid = selectLsofPortOwnerPid(output, host);
      return pid === undefined ? { status: "none" } : { status: "found", pid };
    }
  } catch (err: unknown) {
    const status = (err as { status?: number | null }).status;
    return status === 1 ? { status: "none" } : { status: "unknown" };
  }
}

function lookupPidInProc(port: number, host: string): PortOwnerLookup {
  const listeners = readProcListeners(port).filter((listener) => listenerOverlapsHost(listener.host, host));
  if (listeners.length === 0) return { status: "none" };
  const pid = selectPortOwnerPid(pidsHoldingSockets(listeners.map((listener) => listener.inode)));
  return pid === undefined ? { status: "unknown" } : { status: "found", pid };
}

function findPidOnPort(port: number): number | null {
  const lookup = lookupPidOnPort(port);
  return lookup.status === "found" ? lookup.pid : null;
}

function pidLooksLikeGateway(pid: number): boolean {
  try {
    if (process.platform === "win32") return false;
    const output = execSync(`ps -p ${pid} -o command=`, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return output.includes("daemon-entry.js");
  } catch {
    return false;
  }
}

/**
 * Poll until nothing is listening on `port`, or `timeoutMs` elapses.
 * Returns true if the port became free, false on timeout (caller should start
 * anyway — startGateway will surface EADDRINUSE if it's still bound). This is
 * the race-killer: it prevents a fresh daemon from racing the old one's
 * graceful shutdown (up to 5s) into an EADDRINUSE crash.
 */
export async function waitForPortFree(port: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (findPidOnPort(port) === null) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

export async function waitForPortListening(port: number, host = "127.0.0.1", timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ port, host });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => {
        socket.destroy();
        resolve(false);
      });
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

/** `gaveUp` ends the wait early: what was to serve the dashboard is no longer running. */
export async function waitForDashboardReady(port: number, host = "127.0.0.1", timeoutMs = 20_000, gaveUp: () => boolean = () => false): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !gaveUp()) {
    if (await dashboardIsReady(port, host)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function dashboardIsReady(port: number, host: string): Promise<boolean> {
  try {
    const baseUrl = gatewayBaseUrl({ port, host });
    const root = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(1_000) });
    if (!root.ok) return false;

    const html = await root.text();
    if (!html.includes('id="root"')) return false;

    const assetRefs = new Set([...html.matchAll(/["']\/assets\/([^"']+)["']/g)].map((match) => match[1]));
    if (assetRefs.size === 0) return false;

    for (const assetRef of assetRefs) {
      const asset = await fetch(`${baseUrl}/assets/${assetRef}`, { signal: AbortSignal.timeout(1_000) });
      if (!asset.ok) return false;
    }

    return true;
  } catch {
    return false;
  }
}

export interface GatewayStatus {
  running: boolean;
  pid: number | null;
}

/** The pid gateway.json records, when it is shown to be this home's gateway: on whatever port it listens. */
export function recordedGatewayPid(): number | undefined {
  const pid = readGatewayInfo(GATEWAY_INFO_FILE)?.pid;
  return isShownGatewayOfHome(HUNDREDFOLD_HOME, pid) ? pid : undefined;
}

/** `port` is the one the caller is about to act on (start --port); config otherwise. */
export function getStatus(port?: number): GatewayStatus {
  const targetPort = port ?? resolvePort();

  const pid = readPidFile(HUNDREDFOLD_HOME);
  if (pid !== undefined && isGatewayPidOfHome(HUNDREDFOLD_HOME, pid)) return { running: true, pid };

  // A foreground gateway writes no PID file and may be off the port asked about; its record names it.
  const recorded = recordedGatewayPid();
  if (recorded !== undefined) return { running: true, pid: recorded };

  // No PID file, or a stale one: what holds the port is this home's gateway only when shown to be.
  const portPid = findPidOnPort(targetPort);
  if (portPid && isShownGatewayOfHome(HUNDREDFOLD_HOME, portPid)) return { running: true, pid: portPid };
  return { running: false, pid: pid ?? null };
}
