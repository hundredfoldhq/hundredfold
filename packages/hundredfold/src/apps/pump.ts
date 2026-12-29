import { logger } from "../shared/logger.js";
import { describeThrown } from "./thrown.js";

/**
 * Where the gateway takes `ctx` requests from (research R3, R5): a queue per app, served round robin, for a few
 * milliseconds a loop turn. An app that sends faster than the gateway answers delays its own requests, never the loop.
 */
export class RequestPump {
  /** In service order: a key is moved to the back each time one of its jobs runs. */
  private readonly queues = new Map<string, Array<() => void>>();
  private scheduled = false;

  constructor(private readonly budgetMs = 4) {}

  push(key: string, job: () => void): void {
    const queue = this.queues.get(key);
    if (queue) queue.push(job);
    else this.queues.set(key, [job]);
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled || this.queues.size === 0) return;
    this.scheduled = true;
    setImmediate(() => this.turn());
  }

  private turn(): void {
    const until = performance.now() + this.budgetMs;
    try {
      do this.runNext();
      while (this.queues.size > 0 && performance.now() < until);
    } finally {
      this.scheduled = false;
      this.schedule();
    }
  }

  private runNext(): void {
    const next = this.queues.entries().next().value;
    if (!next) return;
    const [key, queue] = next;
    this.queues.delete(key);
    const job = queue.shift()!;
    if (queue.length > 0) this.queues.set(key, queue);
    try {
      job();
    } catch (error) {
      // A job answers its own failures; one that still throws is a gateway fault, and must not end the process.
      logger.error(`An app request failed in the gateway: ${describeThrown(error)}`);
    }
  }
}
