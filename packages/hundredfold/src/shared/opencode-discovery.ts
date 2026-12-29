import { spawn, type ChildProcess } from "node:child_process";
import type { ModelInfo } from "./types.js";
import { logger } from "./logger.js";
import { parseOpencodeModels } from "./opencode-models.js";
import { parseOpencodeApiModels, parseRecord } from "./opencode-model-records.js";
import { adoptClones, newCloneSink, type CloneSink } from "./opencode-clone.js";
import { askServer } from "./opencode-private-server.js";

/** Discovery must never take the gateway with it: it runs on a timer, and an
 *  opencode that hangs is a reason to have no catalog, not a reason to stall. */
const DISCOVERY_TIMEOUT_MS = 14_000;

/** How long a `--verbose` run still going at the discovery timeout may keep
 *  running behind the plain list. The first run on a fresh opencode home
 *  bootstraps its instance before it lists anything, and has been seen to take
 *  about a minute; killing it there cost the windows and effort levels until the
 *  next periodic refresh, hours later. */
export const DETAILS_TIMEOUT_MS = 120_000;

/** What one discovery found. */
export interface OpencodeDiscovery {
  /** The catalogue to serve now. */
  models: ModelInfo[];
  /** Whether `models` came from `--verbose`, with its windows and effort levels. */
  detailed: boolean;
  /** Set when `--verbose` outlived the discovery timeout and `models` is the
   *  plain list: resolves to that run's catalogue once it finishes, or to
   *  undefined when it fails or outlives {@link DETAILS_TIMEOUT_MS} too. */
  details?: Promise<ModelInfo[] | undefined>;
}

/** What shapes one discovery: the two budgets, overridable so tests need not
 *  wait for real ones, and the environment every opencode it starts gets.
 *
 *  `shared/` may not import `engines/`, where Hundredfold's own opencode variables
 *  (`OPENCODE_DISABLE_FFF`) are defined, so the caller builds `env` and hands it
 *  in. It is the whole environment of the child; omitted, the gateway's own is
 *  inherited. */
export interface DiscoveryOptions {
  timeoutMs?: number;
  detailsTimeoutMs?: number;
  env?: Record<string, string>;
  /** Collects the clone records (opencode-clone.ts) of the providers it wants,
   *  from whichever run's catalogue is served. */
  clones?: CloneSink;
}

/** SIGTERM now, SIGKILL a second later if that was not enough. Returns the
 *  pending kill so a close that arrives first can cancel it. */
function killGracefully(proc: ChildProcess): NodeJS.Timeout {
  try {
    proc.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  return setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }, 1000);
}

/** What one `opencode models` run printed on stdout and how it exited. stderr
 *  is for the log only: it is not model output, and a stderr line landing
 *  inside a multi-line JSON record would cost that model its window. */
interface ModelsRun {
  stdout: string;
  /** Exit code, or null when the process was killed or never started. */
  code: number | null;
}

interface RunningModels {
  done: Promise<ModelsRun>;
  /** Stop the run holding the process open: a CLI that served the plain list
   *  exits instead of waiting out a slow `--verbose`. The gateway is kept alive
   *  by its server, so there the run still finishes and lands. */
  detach: () => void;
  /** End the run now; `done` resolves when the process closes. */
  stop: () => void;
}

/** Run `opencode <args>` once. Best-effort, the shape every other discovery in
 *  this directory uses: any failure resolves to an empty run, never a throw.
 *  `env` is the child's whole environment; absent, it inherits the gateway's. */
function startOpencodeModels(bin: string, args: string[], timeoutMs: number, env: Record<string, string> | undefined): RunningModels {
  let proc: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<ModelsRun>((resolve) => {
    let stdout = "";
    let stderr = "";
    let finished = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      if (stderr.trim()) logger.debug(`opencode ${args.join(" ")} stderr: ${stderr.trim().slice(0, 500)}`);
      resolve({ stdout, code });
    };
    const stopTimers = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
    };

    try {
      proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], ...(env ? { env } : {}) });
      const child = proc;
      child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
      timer = setTimeout(() => {
        killTimer = killGracefully(child);
        finish(null);
      }, timeoutMs);
      child.on("close", (code) => {
        stopTimers();
        finish(code);
      });
      child.on("error", (e) => {
        stopTimers();
        logger.warn(`opencode models failed: ${e.message}`);
        stdout = "";
        finish(null);
      });
    } catch (e) {
      stopTimers();
      logger.warn(`opencode models spawn failed: ${e instanceof Error ? e.message : e}`);
      stdout = "";
      finish(null);
    }
  });
  return { done, detach: () => detachRun(proc, timer), stop: () => proc && killGracefully(proc).unref() };
}

function detachRun(proc: ChildProcess | undefined, timer: NodeJS.Timeout | undefined): void {
  proc?.unref();
  for (const stream of [proc?.stdout, proc?.stderr]) (stream as { unref?: () => void } | null | undefined)?.unref?.();
  timer?.unref();
}

/** `done`'s value, or undefined when it has not settled within `ms`. */
export function settledWithin<T>(done: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    void done.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

/** OpenCode 2.x's records, from its server API. 1.x has no `api` command and
 *  exits 1 within a second, so a 1.x build that got this far loses nothing. */
const API_MODELS_ARGS = ["api", "model.list", "--standalone"];
/** How often a private server is asked whether it has loaded its catalogue. */
const LOADING_POLL_MS = 200;
/** How long a loading catalogue must stand unchanged to be taken as whole. */
const SETTLE_MS = 3_000;
/** How long, when a configured provider is still not in it: one that is switched off never will be. */
const SETTLE_WITHOUT_MS = 3 * SETTLE_MS;

/** The plain list, tried in this order when neither run above gave anything.
 *  OpenCode 2.x lists from a private server only with `--standalone` (without
 *  it `models` starts and depends on its background service, which can fail
 *  outright); 1.x rejects that flag, so a build that does is asked again
 *  without it. */
const PLAIN_MODELS_ARGS: string[][] = [["models", "--standalone"], ["models"]];

/** OpenCode 2.x's records out of `output`, or none. Its clone records are collected with them. */
function apiModels(output: string, clones: CloneSink | undefined): ModelInfo[] | undefined {
  const found = clones && newCloneSink(clones.providers);
  const models = parseOpencodeApiModels(output, found);
  if (models.length === 0) return undefined;
  if (clones && found) adoptClones(clones, found);
  return models;
}

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The providers that 2.x's configuration sources give models to (`GET /api/config`). */
function configuredProviders(sources: unknown): string[] {
  return (Array.isArray(sources) ? sources : []).flatMap((source) => {
    const info = asRecord(asRecord(source).info);
    return Object.entries({ ...asRecord(info.provider), ...asRecord(info.providers) })
      .filter(([, provider]) => Object.keys(asRecord(asRecord(provider).models)).length > 0)
      .map(([id]) => id);
  });
}

/**
 * OpenCode 2.6's `api` answers from a private server before it has loaded its
 * catalogue: with nothing. Its plain `models` can answer too early as well, so
 * a server of our own is asked until the list is whole: it has stopped changing
 * and has every provider the configuration gives models to (opencode's own
 * providers load first, the configured ones about a second later), or it has
 * stood long enough without one. When the time runs out, or the server stops
 * answering, a list that has stood is used and one still filling is not.
 */
async function loadedApiModels(bin: string, timeoutMs: number, env: NodeJS.ProcessEnv = process.env, clones: CloneSink | undefined): Promise<ModelInfo[] | undefined> {
  let latest = "";
  let settled = false;
  try {
    await askServer(bin, env, timeoutMs, async (read) => {
      const wanted = configuredProviders(await read("/api/config"));
      let ids = "";
      for (let since = Date.now(); ; await new Promise((resolve) => setTimeout(resolve, LOADING_POLL_MS))) {
        const answer = JSON.stringify(await read("/api/model"));
        const models = parseOpencodeApiModels(answer);
        const now = models.map((m) => m.id).join();
        if (now !== ids) since = Date.now();
        ids = now;
        latest = answer;
        const loaded = new Set(models.map((m) => m.id.slice(0, m.id.indexOf("/"))));
        const stood = Date.now() - since;
        settled = models.length > 0 && stood >= SETTLE_MS;
        if (settled && (stood >= SETTLE_WITHOUT_MS || wanted.every((provider) => loaded.has(provider)))) return;
      }
    });
  } catch (err) {
    logger.warn(`opencode did not finish loading its models${settled ? "; using the list as it stood" : ""}: ${err instanceof Error ? err.message : err}`);
  }
  return settled ? apiModels(latest, clones) : undefined;
}

/** An API that answered, with no record: one asked too early, not one that is missing. */
function answeredEmpty(run: ModelsRun): boolean {
  const data = run.code === 0 ? parseRecord(run.stdout.trim())?.data : undefined;
  return Array.isArray(data) && data.length === 0;
}

/** What to serve when `--verbose` gave nothing (yet): 2.x's API records, with
 *  their windows and variants, else the plain list without them. */
async function fallbackModels(bin: string, timeoutMs: number, env: Record<string, string> | undefined, clones: CloneSink | undefined): Promise<{ models: ModelInfo[]; detailed: boolean }> {
  const api = await startOpencodeModels(bin, API_MODELS_ARGS, timeoutMs, env).done;
  let fromApi = api.code === 0 ? apiModels(api.stdout, clones) : undefined;
  if (!fromApi && answeredEmpty(api)) fromApi = await loadedApiModels(bin, timeoutMs, env, clones);
  if (fromApi) return { models: fromApi, detailed: true };
  for (const args of PLAIN_MODELS_ARGS) {
    const plain = parseOpencodeModels((await startOpencodeModels(bin, args, timeoutMs, env).done).stdout);
    if (plain.length > 0) return { models: plain, detailed: false };
  }
  return { models: [], detailed: false };
}

/** A finished `--verbose` run's catalogue, or undefined when it failed. */
function verboseModels(run: ModelsRun, clones: CloneSink | undefined): ModelInfo[] | undefined {
  const found = clones && newCloneSink(clones.providers);
  const models = parseOpencodeModels(run.stdout, found);
  if (run.code !== 0 || models.length === 0) return undefined;
  if (clones && found) adoptClones(clones, found);
  return models;
}

/** Run `opencode models --verbose` and return what the installed CLI exposes.
 *
 *  `--verbose` is what carries the context windows and variants on 1.x, but
 *  OpenCode 2.x exits 1 with "Unrecognized flag: --verbose". When that run
 *  exits non-zero or lists no models, the same records are asked of 2.x's API.
 *  Only when that gives nothing either is the plain list used, without windows
 *  or variants, so such a build still keeps its catalogue. A `--verbose` that is
 *  merely slow is not given up on: the fallback is served at the discovery
 *  timeout and the run goes on, its catalogue arriving through `details`. */
export async function discoverOpencodeModels(bin: string, options: DiscoveryOptions = {}): Promise<OpencodeDiscovery> {
  const timeoutMs = options.timeoutMs ?? DISCOVERY_TIMEOUT_MS;
  const { env, clones } = options;
  const verbose = startOpencodeModels(bin, ["models", "--verbose"], options.detailsTimeoutMs ?? DETAILS_TIMEOUT_MS, env);
  const finished = await settledWithin(verbose.done, timeoutMs);
  if (!finished) {
    verbose.detach();
    const fallback = await fallbackModels(bin, timeoutMs, env, clones);
    if (fallback.detailed) {
      verbose.stop(); // the API's records answered for it
      return fallback;
    }
    logger.info(`opencode models --verbose is still running after ${timeoutMs} ms; serving the plain list until it finishes`);
    return { ...fallback, details: verbose.done.then((run) => verboseModels(run, clones)) };
  }
  const withWindows = verboseModels(finished, clones);
  if (withWindows) return { models: withWindows, detailed: true };
  const fallback = await fallbackModels(bin, timeoutMs, env, clones);
  return fallback.models.length > 0 ? fallback : { models: parseOpencodeModels(finished.stdout), detailed: false };
}
