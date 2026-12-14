import { logger } from "../shared/logger.js";

/** A held reading older than this is read again, behind the answer that serves it. */
export const LIMITS_REVALIDATE_MS = 30_000;
/** A read still out after this long is reported as slow on whatever it would update. */
export const LIMITS_SLOW_MS = 5_000;

export interface SlotTiming {
  revalidateMs: number;
  slowMs: number;
}

export type SlotRead<T> = (fresh: boolean) => Promise<T>;

/**
 * One independently collected reading: the last value taken, and at most one
 * read of it under way. Nothing here blocks: `value` is whatever is held now.
 */
export class Slot<T> {
  value: T | undefined;
  /** The last read threw; `value` is from before it. */
  failed = false;
  private settledAt: number | undefined;
  private startedAt = 0;
  private running: Promise<void> | undefined;
  private runningFresh = false;
  private queued: Promise<void> | undefined;

  constructor(
    private readonly name: string,
    private readonly timing: SlotTiming,
    private readonly merge: (prev: T | undefined, next: T) => T,
  ) {}

  get busy(): boolean {
    return this.running !== undefined || this.queued !== undefined;
  }

  get slow(): boolean {
    return this.running !== undefined && Date.now() - this.startedAt >= this.timing.slowMs;
  }

  /** Start a read if none is out and the held value is old enough. */
  revalidate(read: SlotRead<T>): void {
    if (this.busy) return;
    if (this.settledAt !== undefined && Date.now() - this.settledAt < this.timing.revalidateMs) return;
    void this.refresh(read, false);
  }

  /**
   * Read now, resolving once the value is updated. Joins a read already under
   * way, except that a `fresh` request is not satisfied by one that may answer
   * from a cache: it runs once after it. Never rejects.
   */
  refresh(read: SlotRead<T>, fresh: boolean): Promise<void> {
    if (this.running) {
      if (!fresh || this.runningFresh) return this.running;
      this.queued ??= this.running.then(() => {
        this.queued = undefined;
        return this.refresh(read, true);
      });
      return this.queued;
    }
    this.runningFresh = fresh;
    this.startedAt = Date.now();
    // Started on a later tick, so a collector's synchronous work never delays the answer that asked for it.
    this.running = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => read(fresh))
      .then((next) => {
        this.value = this.merge(this.value, next);
        this.failed = false;
      })
      .catch((error) => {
        this.failed = true;
        logger.warn(`Engine limits read failed (${this.name}): ${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        this.running = undefined;
        this.settledAt = Date.now();
      });
    return this.running;
  }
}
