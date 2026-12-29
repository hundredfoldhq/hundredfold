import { MAX_UNACKED, MAX_WAITING, type FromWorker, type ToWorker } from "../protocol.js";
import { ownError } from "./own-error.js";

/**
 * The worker's side of `ctx` requests, with the back-pressure of research R3: at most `MAX_UNACKED` are with the gateway
 * at once, the rest wait here, and past `MAX_WAITING` they reject. A flood costs the worker its own memory, never the
 * gateway's queue.
 */

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface Queued extends Pending {
  op: string;
  args: unknown[];
}

type Reply = Extract<ToWorker, { type: "reply" }>;

/** One rejected promise for every refusal: a flood is refused tens of thousands of times, and an error and stack for
 *  each would cost the worker its memory. */
let refusal: Promise<never> | null = null;

function backpressure(): Promise<never> {
  if (refusal) return refusal;
  refusal = Promise.reject(ownError("backpressure", `more than ${MAX_WAITING} requests to the gateway are waiting; await them before sending more`));
  // A flood is not awaited, and its rejections must not take the worker down. An awaiting caller still gets the error.
  refusal.catch(() => {});
  return refusal;
}

export class RequestChannel {
  private next = 1;
  private readonly sent = new Map<number, Pending>();
  private waiting: Queued[] = [];
  private head = 0;

  constructor(
    private readonly post: (message: FromWorker) => void,
    private readonly onIdle: () => void,
  ) {}

  get idle(): boolean {
    return this.sent.size === 0 && this.head === this.waiting.length;
  }

  send(op: string, args: unknown[]): Promise<unknown> {
    if (this.sent.size >= MAX_UNACKED && this.waiting.length - this.head >= MAX_WAITING) return backpressure();
    return new Promise((resolve, reject) => {
      const request = { op, args, resolve, reject };
      if (this.sent.size < MAX_UNACKED) this.dispatch(request);
      else this.waiting.push(request);
    });
  }

  settle(reply: Reply): void {
    const pending = this.sent.get(reply.reqId);
    if (!pending) return;
    this.sent.delete(reply.reqId);
    if (reply.ok) pending.resolve(reply.value);
    else pending.reject(Object.assign(new Error(reply.error.message), { name: reply.error.name }, reply.error.code ? { code: reply.error.code } : {}));
    this.fill();
    if (this.idle) this.onIdle();
  }

  private fill(): void {
    while (this.sent.size < MAX_UNACKED && this.head < this.waiting.length) this.dispatch(this.waiting[this.head++]!);
    if (this.head === 0 || this.head < this.waiting.length / 2) return;
    this.waiting = this.waiting.slice(this.head);
    this.head = 0;
  }

  private dispatch(request: Queued): void {
    const reqId = this.next++;
    this.sent.set(reqId, request);
    try {
      this.post({ type: "request", reqId, op: request.op, args: request.args });
    } catch (error) {
      // A value that cannot be copied to another thread (a function, say) fails its own request.
      this.sent.delete(reqId);
      request.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
