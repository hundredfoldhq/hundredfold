/**
 * The running memory backend: the one service the gateway uses, the backend behind it with its last check, and the
 * indexer. It follows the config as it stands, so a new url or key, or memory turned on or off, needs no restart.
 */
import { initDb } from "../shared/db.js";
import { resolveEnvVar } from "../shared/env-ref.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/config-types.js";
import { BackendLink } from "./backend/link.js";
import { Mem0Backend } from "./backend/mem0.js";
import { Checker } from "./checks.js";
import type { MemoryBackend, MemoryBackendState } from "./backend/types.js";
import { Indexer, type ServedBackend } from "./indexer.js";
import { followServerInAll, serverKey } from "./reindex.js";
import { createMemoryService, type MemoryService } from "./service.js";
import type { StoreId } from "./types.js";

/** How often the config is read again and due checks and jobs are started. */
const TICK_MS = 1_000;

type Settings = Pick<HundredfoldConfig, "gateway" | "memory">;

interface Target {
  url: string;
  apiKey: string;
}

export interface MemoryRuntimeDeps {
  getConfig: () => Settings;
  now?: () => Date;
  createBackend?: (target: Target) => MemoryBackend;
}

export interface MemoryRuntime {
  /** What the timer runs. */
  tick(): void;
  /** Resolves when no check of the backend, no job and no check of entries is in progress. */
  settle(): Promise<void>;
  /** Start nothing more. What is in progress ends and records its result. */
  stop(): Promise<void>;
}

/** The backend the config asks for, or null while memory is off. */
function targetOf(config: Settings): Target | null {
  if (!memoryOn(config)) return null;
  const backend = config.memory!.backend!;
  return { url: backend.url!, apiKey: resolveEnvVar(backend.apiKey)! };
}

const sameTarget = (a: Target | null, b: Target | null): boolean => a?.url === b?.url && a?.apiKey === b?.apiKey;

class Runtime {
  readonly indexer: Indexer;
  private readonly checker: Checker;
  private link: { to: BackendLink; target: Target } | null = null;
  private stopped = false;
  readonly now: () => Date;

  constructor(private readonly deps: MemoryRuntimeDeps) {
    this.now = deps.now ?? (() => new Date());
    this.indexer = new Indexer({ backend: () => this.served(), now: this.now });
    this.checker = new Checker({ backend: () => this.served()?.backend ?? null, now: this.now });
  }

  /** The link to the backend the config names now. */
  follow(): BackendLink | null {
    const target = this.stopped ? null : targetOf(this.deps.getConfig());
    if (!sameTarget(target, this.link?.target ?? null)) {
      this.link = target ? { to: this.connect(target), target } : null;
    }
    return this.link?.to ?? null;
  }

  served(): ServedBackend | null {
    const link = this.follow();
    return link?.open ? { backend: link.gated, server: link.server } : null;
  }

  tick(): void {
    try {
      const link = this.follow();
      if (!link) return;
      link.checkIfDue();
      this.indexer.pump();
      this.checker.pump();
    } catch (error) {
      logger.warn(`memory: the backend could not be run: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async settle(): Promise<void> {
    await this.link?.to.checking;
    await this.indexer.settle();
    await this.checker.settle();
    if (this.link?.to.checking) await this.settle();
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.link = null;
    return Promise.all([this.indexer.stop(), this.checker.stop()]).then(() => undefined);
  }

  private connect(target: Target): BackendLink {
    const create = this.deps.createBackend ?? ((to: Target) => new Mem0Backend(to));
    const server = serverKey(target.url);
    const deps = {
      now: this.now,
      current: (link: BackendLink) => this.follow() === link,
      ready: () => {
        followServerInAll(initDb(), server, this.now());
        this.indexer.release();
        this.indexer.pump();
      },
    };
    return new BackendLink(create(target), deps, server);
  }
}

let running: Runtime | null = null;
/** Stops the runtime started last, its timer with it. */
let stopStarted: (() => Promise<void>) | null = null;

const clock = (): Date => running?.now() ?? new Date();

const service = createMemoryService({ backend: () => running?.served()?.backend ?? null, now: clock });

/** The one service the gateway uses. Without a running backend its recall searches words and its writes wait. */
export function memoryService(): MemoryService {
  return service;
}

/**
 * A job is of the store whose namespace it names, the copy a move leaves behind among them, and else of its entry's
 * store. One that is of neither is counted for nobody, since whose it was cannot be told.
 */
const PENDING_SQL = `
SELECT count(*) AS pendingJobs, min(job.created_at) AS oldestPendingAt FROM memory_index_jobs AS job
  LEFT JOIN memory_stores AS held ON held.namespace = job.namespace
  LEFT JOIN memory_entries AS entry ON entry.id = job.entry_id
 WHERE coalesce(held.id, entry.store) IN (SELECT value FROM json_each(?))`;

const EVERY_JOB_SQL = "SELECT count(*) AS pendingJobs, min(created_at) AS oldestPendingAt FROM memory_index_jobs";

/** Jobs waiting, and when the longest-waiting one was queued: those of `stores`, or every one when none are given. */
function pending(stores: readonly StoreId[] | undefined): { pendingJobs: number; oldestPendingAt: string | null } {
  const found = stores ? initDb().prepare(PENDING_SQL).get(JSON.stringify(stores)) : initDb().prepare(EVERY_JOB_SQL).get();
  return found as { pendingJobs: number; oldestPendingAt: string | null };
}

/** The backend's state, and what waits for it: in `stores`, when the answer is for somebody who reads only those. */
export function memoryStatus(stores?: readonly StoreId[]):
{ state: MemoryBackendState; error: string | null; pendingJobs: number; oldestPendingAt: string | null } {
  const link = running?.follow();
  const off = { state: "down" as const, error: running ? "memory is off" : "memory is not running" };
  return { ...(link ? { state: link.state, error: link.error } : off), ...pending(stores) };
}

/** Start the backend and the indexer for the gateway. A second start stops the first. */
export function startMemoryRuntime(deps: MemoryRuntimeDeps): MemoryRuntime {
  void stopStarted?.();
  const runtime = new Runtime(deps);
  running = runtime;
  runtime.tick();
  const timer = setInterval(() => runtime.tick(), TICK_MS);
  timer.unref?.();
  const stop = (): Promise<void> => {
    clearInterval(timer);
    if (running === runtime) running = null;
    return runtime.stop();
  };
  stopStarted = stop;
  return { tick: () => runtime.tick(), settle: () => runtime.settle(), stop };
}
