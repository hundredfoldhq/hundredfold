/**
 * How a usage analytics request shares the gateway with everything else.
 *
 * The database calls are synchronous, so a request that ran its statements back to back would hold every session
 * still for as long as they take together. It runs them in small slices instead and, once about `sliceMs` have
 * passed since it last gave way, waits one turn of the event loop (`setImmediate`) before the next statement. No
 * single statement is big enough to matter; the gaps between them are where other work gets in.
 *
 * The scratch tables a request fills live on the one shared connection, so only one request runs at a time. A
 * request that has to wait for another can be given up on while it waits: its client may long be gone.
 */

export const DEFAULT_SLICE_MS = 10;

/** Thrown to the caller when `cancelled()` says nobody is waiting for the answer any more. */
export class UsageAnalyticsCancelled extends Error {
  constructor() {
    super("usage analytics request cancelled");
    this.name = "UsageAnalyticsCancelled";
  }
}

export interface PaceOptions {
  /** True once nobody wants the answer, as when the client has disconnected. Checked at every pause. */
  cancelled?: () => boolean;
  /** How long a request may run before it gives way. 0 gives way after every statement. */
  sliceMs?: number;
  /** Called each time the request gives way, just before it does: a test's chance to act while it is paused. */
  onPause?: () => void;
}

/** What a request calls between statements. */
export type Pause = () => Promise<void>;

export function createPause(options: PaceOptions = {}): Pause {
  const sliceMs = options.sliceMs ?? DEFAULT_SLICE_MS;
  let lastGaveWay = performance.now();
  return async () => {
    if (options.cancelled?.()) throw new UsageAnalyticsCancelled();
    if (performance.now() - lastGaveWay < sliceMs) return;
    options.onPause?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    lastGaveWay = performance.now();
    if (options.cancelled?.()) throw new UsageAnalyticsCancelled();
  };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs `task` once every request before it has finished, however it finished: a request that throws does not stop the
 * next. A request that is cancelled while it waits never starts.
 */
export function runOneAtATime<T>(task: () => Promise<T>, cancelled?: () => boolean): Promise<T> {
  const result = queue.then(() => {
    if (cancelled?.()) throw new UsageAnalyticsCancelled();
    return task();
  });
  queue = result.then(() => undefined, () => undefined);
  return result;
}
