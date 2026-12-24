import { logger } from "../shared/logger.js";
import { scrubSecretValues } from "../shared/secret-values.js";
import { AppCallFailure } from "./call-failure.js";

/**
 * The gateway's ownership of each app's background task (research R3), as long-running watchers are supervised. An app never
 * starts or stops its own: this does, restarts one that crashes with a growing delay, and leaves it down after the cap,
 * where the app's row says so. A worker ended for another reason restarts it at once and is not counted: a worker that
 * keeps failing is stopped by the app's own unstable rule.
 */

export const RESTART_BASE_MS = 1_000;
export const MAX_RESTARTS = 5;

export interface BackgroundStatus {
  state: "running" | "stopped" | "crashed" | "given-up";
  restarts: number;
  error?: string;
}

/** A task the gateway means to have running, for one build of its app. */
export interface WantedTask {
  build: string;
  /** Start it on the app's worker; settles when it ends. */
  run: () => Promise<unknown>;
}

interface Entry extends WantedTask, BackgroundStatus {
  retry?: ReturnType<typeof setTimeout>;
}

export interface BackgroundOptions {
  onChange: (appId: string) => void;
  restartBaseMs?: number;
}

/** A worker that ended took the task with it: not something the task did. */
const collateral = (error: unknown) => error instanceof AppCallFailure && error.code === "worker-stopped";

const reasonOf = (error: unknown) => scrubSecretValues(error instanceof Error ? error.message : String(error));

export class BackgroundTasks {
  /** A task that is stopped has no entry, which is also how a late end of an old one is known to be stale. */
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly options: BackgroundOptions) {}

  status(id: string): BackgroundStatus {
    const entry = this.entries.get(id);
    if (!entry) return { state: "stopped", restarts: 0 };
    return { state: entry.state, restarts: entry.restarts, ...(entry.error ? { error: entry.error } : {}) };
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** Have the app's task as `wanted`, or not at all. The same build is left as it is, crash record and all. */
  sync(id: string, wanted: WantedTask | null): void {
    const current = this.entries.get(id);
    if (!wanted) return this.drop(id);
    if (current?.build === wanted.build) {
      current.run = wanted.run;
      return;
    }
    this.drop(id);
    const entry: Entry = { ...wanted, state: "stopped", restarts: 0 };
    this.entries.set(id, entry);
    this.launch(id, entry);
  }

  /** Forget the app's task. Ending it is the worker's job: a drain asks it to stop. */
  drop(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    clearTimeout(entry.retry);
    this.entries.delete(id);
    this.options.onChange(id);
  }

  /** The app was enabled again: one that is down gets a fresh start. */
  reset(id: string): void {
    const entry = this.entries.get(id);
    if (entry && entry.state !== "running") this.drop(id);
  }

  stopAll(): void {
    for (const id of this.ids()) this.drop(id);
  }

  private launch(id: string, entry: Entry): void {
    if (this.entries.get(id) !== entry) return;
    entry.state = "running";
    entry.error = undefined;
    this.options.onChange(id);
    void entry.run().then(
      () => this.crashed(id, entry, new Error("start() returned while the app is still on")),
      (error: unknown) => {
        // Deferred: the gateway clears the dead worker after it has rejected what ran there.
        if (collateral(error)) setImmediate(() => this.launch(id, entry));
        else this.crashed(id, entry, error);
      },
    );
  }

  private crashed(id: string, entry: Entry, error: unknown): void {
    if (this.entries.get(id) !== entry) return;
    const reason = reasonOf(error);
    const trace = error instanceof AppCallFailure && error.trace ? `\n${error.trace}` : "";
    logger.error(`App "${id}" background task failed: ${reason}${trace}`);
    if (entry.restarts >= MAX_RESTARTS) {
      entry.state = "given-up";
      entry.error = `stayed down after ${MAX_RESTARTS} restarts: ${reason}`;
    } else {
      entry.state = "crashed";
      entry.error = reason;
      entry.retry = setTimeout(() => this.launch(id, entry), (this.options.restartBaseMs ?? RESTART_BASE_MS) * 2 ** entry.restarts);
      entry.retry.unref();
      entry.restarts++;
    }
    this.options.onChange(id);
  }
}
