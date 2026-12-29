/**
 * opencode 1.x installs `@opencode-ai/plugin` from npm into each of its config
 * folders in the background, and waits for that before the first turn whenever a
 * plugin is configured (1.19.6, `plugin/index.ts`). Hundredfold always stages
 * plugins of its own, so a first turn on a fresh home sits in that wait for
 * minutes, saying nothing.
 *
 * So the gateway has the install run ahead of the turn: one `opencode models`
 * with its plugins staged does not finish until the install has, and then exits
 * by itself. A turn that arrives first waits on the same run, and says why.
 * OpenCode 2 installs nothing of the kind.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { engineAvailable } from "../shared/models.js";
import { knownOpencodeVersion, localOpencodeVersion } from "../shared/opencode-bin-version.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { resolveBin } from "../shared/resolve-bin.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { resolveCommandTimeoutMs } from "./opencode-command-timeout.js";
import { localOpencodePlugins } from "./opencode-command-policy.js";
import { opencodeDiscoveryEnv } from "./opencode-launch.js";
import { cleanupOpencodeSessionConfig, writeOpencodeSessionConfig } from "./opencode-mcp.js";
import { opencodeApiOf } from "./opencode-version.js";

const SUPPORT_PACKAGE = "@opencode-ai/plugin";
/** Far past the slowest install seen (about 7 minutes on a very busy host). */
const INSTALL_TIMEOUT_MS = 15 * 60_000;
/** How long after an install that did not finish before another is tried. */
const RETRY_AFTER_MS = 10 * 60_000;
/** How often a waiting turn says so again, for a chat opened part-way through. */
const NOTICE_EVERY_MS = 10_000;
/** How long {@link OpencodeSupportInstall.prepare} waits for the run to take opencode's lock. */
const HEAD_START_MS = 10_000;
const HEAD_START_POLL_MS = 100;

export const SUPPORT_INSTALL_NOTICE =
  "opencode is installing its plugin support (first use only). The reply starts when that finishes, which can take a few minutes.";

/** The config folders opencode installs into from any directory: its global one, `~/.opencode` and `OPENCODE_CONFIG_DIR`. */
function opencodeConfigDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME || os.homedir();
  const dotFolder = path.join(home, ".opencode");
  return [
    path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode"),
    ...(fs.existsSync(dotFolder) ? [dotFolder] : []),
    ...(env.OPENCODE_CONFIG_DIR ? [env.OPENCODE_CONFIG_DIR] : []),
  ];
}

function readRecord(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function dependencyNames(record: Record<string, unknown> | undefined): string[] {
  return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
    .flatMap((key) => Object.keys((record?.[key] as object | undefined) ?? {}));
}

function writable(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    // A folder not made yet is one opencode makes; one that refuses writes it leaves alone.
    return !fs.existsSync(dir);
  }
}

/** opencode's own test of whether a folder needs an install: no `node_modules`, or a wanted package its lockfile lacks. */
function needsInstall(dir: string): boolean {
  if (!writable(dir)) return false;
  if (!fs.existsSync(path.join(dir, "node_modules"))) return true;
  const lock = readRecord(path.join(dir, "package-lock.json")).packages as Record<string, Record<string, unknown>> | undefined;
  const locked = new Set(dependencyNames(lock?.[""]));
  return [SUPPORT_PACKAGE, ...dependencyNames(readRecord(path.join(dir, "package.json")))].some((name) => !locked.has(name));
}

/**
 * Whether an opencode process has taken its install lock for one of these folders since `since` (1.19.6, `npm.ts` and
 * `util/effect-flock.ts`). An older lock is one a killed run left behind, and says nothing about this one.
 */
function lockTaken(env: NodeJS.ProcessEnv, since: number): boolean {
  const state = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state");
  return opencodeConfigDirs(env).some((dir) => {
    const lock = `${createHash("sha1").update(`npm-install:${dir}`).digest("hex")}.lock`;
    try {
      // A second's slack for a file system that keeps coarse times.
      return fs.statSync(path.join(state, "opencode", "locks", lock, "meta.json")).mtimeMs >= since - 1_000;
    } catch {
      return false;
    }
  });
}

/** Stop the run and anything it started. */
function killTree(proc: ChildProcess): void {
  try {
    if (process.platform !== "win32" && proc.pid) process.kill(-proc.pid, "SIGKILL");
    else proc.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

/** Who is waiting on a run: told while it does, and able to give up. */
interface Waiter {
  onWaiting?: () => void;
  signal?: AbortSignal;
}

export class OpencodeSupportInstall {
  private running?: { done: Promise<void>; kill: () => void };
  private failedAt?: number;
  private stopped = false;

  constructor(
    private readonly deps: { config: () => HundredfoldConfig; timeoutMs?: number; noticeEveryMs?: number; headStartMs?: number },
    /** The environment the gateway's opencode processes start from, which says where their folders are. */
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** Whether the install is still to be done. Synchronous, so a turn with nothing to wait for starts straight away. */
  pending(binOverride?: string): boolean {
    // `OPENCODE_PURE` loads no external plugin, so opencode waits for nothing. Nor does a binary already read as not 1.x.
    if (this.stopped || this.env.OPENCODE_PURE) return false;
    const version = knownOpencodeVersion(this.bin(binOverride));
    if (version !== undefined && opencodeApiOf(version) !== 1) return false;
    return opencodeConfigDirs(this.env).some(needsInstall);
  }

  private bin(binOverride?: string): string {
    return resolveBin("opencode", binOverride ?? this.deps.config().engines.opencode?.bin);
  }

  /**
   * Start the install ahead of the first turn, on a gateway that has opencode. Never rejects.
   *
   * Resolves once the run holds opencode's install lock (or there is no run, or after a few seconds). Any other opencode
   * started on an unfilled folder begins the same install, and one that exits part-way, as a model listing does, leaves
   * the lock behind for a minute: so model discovery is started after this.
   */
  async prepare(): Promise<void> {
    if (!engineAvailable(this.deps.config(), "opencode") || !this.pending()) return;
    let ended = false;
    void this.wait(undefined)
      .catch((err) => logger.warn(`opencode plugin support install failed: ${String(err)}`))
      .finally(() => { ended = true; });
    const since = Date.now();
    while (!ended && !lockTaken(this.env, since) && Date.now() - since < (this.deps.headStartMs ?? HEAD_START_MS)) {
      await new Promise((resolve) => setTimeout(resolve, HEAD_START_POLL_MS));
    }
  }

  /**
   * Resolves once there is no install to wait for: at once for an OpenCode 2
   * binary, else when the shared run ends, however it ends. `onWaiting` is
   * called while this caller waits; `signal` ends its wait and not the run.
   */
  async wait(binOverride: string | undefined, waiter: Waiter = {}): Promise<void> {
    const bin = this.bin(binOverride);
    if (!(await this.installsFor(bin)) || waiter.signal?.aborted) return;
    const done = this.install(bin);
    if (done) await this.waitFor(done, waiter);
  }

  /** Whether a turn on `bin` would install first: a 1.x binary with a folder still to fill. */
  private async installsFor(bin: string): Promise<boolean> {
    const version = await localOpencodeVersion(bin);
    return version !== undefined && opencodeApiOf(version) === 1 && this.pending(bin);
  }

  private async waitFor(done: Promise<void>, { onWaiting = () => {}, signal }: Waiter): Promise<void> {
    onWaiting();
    const repeat = setInterval(onWaiting, this.deps.noticeEveryMs ?? NOTICE_EVERY_MS);
    const aborted = new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
    try {
      await Promise.race([done, aborted]);
    } finally {
      clearInterval(repeat);
    }
  }

  /** The gateway is going: no opencode process of this one is left behind. */
  stop(): void {
    this.stopped = true;
    this.running?.kill();
  }

  /** The run under way, else a new one; undefined when there is none to be had. */
  private install(bin: string): Promise<void> | undefined {
    if (this.running) return this.running.done;
    if (this.failedAt !== undefined && Date.now() - this.failedAt < RETRY_AFTER_MS) return undefined;
    const plugins = localOpencodePlugins(1, resolveCommandTimeoutMs(this.deps.config().engines.opencode));
    if (plugins.length === 0) return undefined;
    const handle = writeOpencodeSessionConfig(undefined, "plugin-support-install", 1, plugins);
    if (!handle.staged) return undefined;

    logger.info("opencode is installing its plugin support; turns wait for it");
    const started = Date.now();
    const proc = spawn(bin, ["models"], {
      cwd: HUNDREDFOLD_HOME,
      // Project folders are the sessions' own business; only the folders every turn shares are installed ahead.
      env: { ...opencodeDiscoveryEnv(this.deps.config()), OPENCODE_CONFIG: handle.configPath, OPENCODE_DISABLE_PROJECT_CONFIG: "1" },
      stdio: "ignore",
      detached: process.platform !== "win32",
    });
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(() => killTree(proc), this.deps.timeoutMs ?? INSTALL_TIMEOUT_MS);
      timer.unref?.();
      const finish = () => {
        clearTimeout(timer);
        if (this.running?.done !== done) return;
        this.running = undefined;
        cleanupOpencodeSessionConfig(handle);
        this.report(Date.now() - started);
        resolve();
      };
      proc.once("error", finish);
      proc.once("close", finish);
    });
    this.running = { done, kill: () => killTree(proc) };
    return done;
  }

  private report(ms: number): void {
    if (this.stopped) return;
    if (!this.pending()) {
      logger.info(`opencode plugin support installed in ${Math.round(ms / 1000)}s`);
      return;
    }
    this.failedAt = Date.now();
    logger.warn(`opencode did not finish installing its plugin support (after ${Math.round(ms / 1000)}s); turns no longer wait for it`);
  }
}
