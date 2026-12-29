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
import type { MemoryBackend, MemoryBackendState } from "./backend/types.js";
import { Indexer } from "./indexer.js";
import { createMemoryService, type MemoryService } from "./service.js";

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
  /** Resolves when no check and no job is in progress. */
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
  private link: { to: BackendLink; target: Target } | null = null;
  private stopped = false;
  readonly now: () => Date;

  constructor(private readonly deps: MemoryRuntimeDeps) {
    this.now = deps.now ?? (() => new Date());
    this.indexer = new Indexer({ backend: () => this.backend(), now: this.now });
  }

  /** The link to the backend the config names now. */
  follow(): BackendLink | null {
    const target = this.stopped ? null : targetOf(this.deps.getConfig());
    if (!sameTarget(target, this.link?.target ?? null)) {
      this.link = target ? { to: this.connect(target), target } : null;
    }
    return this.link?.to ?? null;
  }

  backend(): MemoryBackend | null {
    const link = this.follow();
    return link?.open ? link.gated : null;
  }

  tick(): void {
    try {
      const link = this.follow();
      if (!link) return;
      link.checkIfDue();
      this.indexer.pump();
    } catch (error) {
      logger.warn(`memory: the backend could not be run: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async settle(): Promise<void> {
    await this.link?.to.checking;
    await this.indexer.settle();
    if (this.link?.to.checking) await this.settle();
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.link = null;
    return this.indexer.stop();
  }

  private connect(target: Target): BackendLink {
    const create = this.deps.createBackend ?? ((to: Target) => new Mem0Backend(to));
    return new BackendLink(create(target), {
      now: this.now,
      current: (link) => this.follow() === link,
      ready: () => {
        this.indexer.release();
        this.indexer.pump();
      },
    });
  }
}

let running: Runtime | null = null;

const clock = (): Date => running?.now() ?? new Date();

const service = createMemoryService({ backend: () => running?.backend() ?? null, now: clock });

/** The one service the gateway uses. Without a running backend its recall searches words and its writes wait. */
export function memoryService(): MemoryService {
  return service;
}

/** Jobs waiting, and since when the oldest has: the last change of its entry, or its next try where it has none. */
function pending(now: Date): { pendingJobs: number; oldestPendingAt: string | null } {
  return initDb().prepare(
    `SELECT count(*) AS pendingJobs, min(min(coalesce(entry.updated_at, job.next_at), ?)) AS oldestPendingAt
       FROM memory_index_jobs AS job LEFT JOIN memory_entries AS entry ON entry.id = job.entry_id`,
  ).get(now.toISOString()) as { pendingJobs: number; oldestPendingAt: string | null };
}

export function memoryStatus(): { state: MemoryBackendState; error: string | null; pendingJobs: number; oldestPendingAt: string | null } {
  const link = running?.follow();
  const off = { state: "down" as const, error: running ? "memory is off" : "memory is not running" };
  return { ...(link ? { state: link.state, error: link.error } : off), ...pending(clock()) };
}

/** Start the backend and the indexer for the gateway. A second start stops the first. */
export function startMemoryRuntime(deps: MemoryRuntimeDeps): MemoryRuntime {
  void running?.stop();
  const runtime = new Runtime(deps);
  running = runtime;
  runtime.tick();
  const timer = setInterval(() => runtime.tick(), TICK_MS);
  timer.unref?.();
  return {
    tick: () => runtime.tick(),
    settle: () => runtime.settle(),
    stop: () => {
      clearInterval(timer);
      if (running === runtime) running = null;
      return runtime.stop();
    },
  };
}
