import { describeThrown } from "../thrown.js";

/**
 * The app's background task inside its worker (contract §7c). `start`'s promise is the task's lifetime. A stop aborts
 * `ctx.signal`, wakes `ctx.sleep` and calls `stop()`; the gateway decides how long to wait, and whether it crashed.
 */

const RELEASE_MS = 5_000;

interface Task {
  start: (ctx: unknown) => unknown;
  stop?: () => unknown;
}

function taskOf(background: unknown): Task {
  const task = background as Partial<Task> | null | undefined;
  if (typeof task?.start !== "function") throw new TypeError("`background` has no start function");
  return task as Task;
}

/** The longest a timer holds; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Waits longer than a timer holds are made of several, so `Infinity` waits for the stop. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const wait = (left: number) => {
      const step = Math.min(left, MAX_TIMER_MS);
      timer = setTimeout(() => (left > step ? wait(left - step) : done()), step);
    };
    signal.addEventListener("abort", done, { once: true });
    wait(ms);
  });
}

/** `stop()`, which must not hold up what comes after for longer than the gateway would wait anyway. */
async function release(task: Task, log: (line: string) => void): Promise<void> {
  if (typeof task.stop !== "function") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, RELEASE_MS);
  });
  const stopped = (async () => task.stop!())().catch((error: unknown) => log(`background stop() failed: ${describeThrown(error)}`));
  await Promise.race([stopped, limit]);
  clearTimeout(timer);
}

export class BackgroundRuns {
  private readonly controllers = new Set<AbortController>();
  private settings: Record<string, unknown> = {};

  async run(background: unknown, ctx: Record<string, unknown>): Promise<void> {
    const task = taskOf(background);
    const controller = new AbortController();
    this.settings = ctx.settings as Record<string, unknown>;
    ctx.signal = controller.signal;
    ctx.sleep = (ms: number) => sleep(ms, controller.signal);
    // The task outlives a settings save, so it reads them as they are now.
    Object.defineProperty(ctx, "settings", { get: () => this.settings, enumerable: true });
    const released = new Promise<void>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve(release(task, ctx.log as (line: string) => void)), { once: true });
    });
    this.controllers.add(controller);
    try {
      await task.start.call(task, ctx);
    } finally {
      this.controllers.delete(controller);
      controller.abort();
      await released;
    }
  }

  stop(): void {
    for (const controller of this.controllers) controller.abort();
  }

  update(settings: Record<string, unknown>): void {
    this.settings = settings;
  }
}
