import { Worker } from "node:worker_threads";
import { logger } from "../shared/logger.js";
import { AppCallFailure } from "./call-failure.js";
import type { Caller, FromWorker, ToWorker, WorkerInit } from "./protocol.js";
import { PendingSearches } from "./search-pending.js";
import type { SharedChange, SharedSnapshot } from "./shared-types.js";
import { crashReason, readMessage, stopped } from "./worker-messages.js";

/** The gateway's side of one worker: its calls, their deadlines, and how it ends. */

const MAX_OLD_GENERATION_MB = 256;
/** A worker asked to give up on its background task answers at once unless its thread is stuck. */
const ABANDON_ANSWER_MS = 1_000;

export interface CallRequest {
  fn: string;
  input: unknown;
  caller: Caller;
  settings: Record<string, unknown>;
  /** Called once the call is posted to the loaded app: from here its function may have run. */
  onSent?: () => void;
}

/** A call that was running on a worker when it was ended for another call's sake, or crashed. */
export interface InterruptedCall {
  fn: string;
  caller: Caller;
}

export interface InstanceHooks {
  onRequest(instance: WorkerInstance, reqId: number, op: string, args: unknown[]): void;
  /** A call passed its deadline, or the worker ended by itself: a failure of the app. */
  onFailure(instance: WorkerInstance, reason: "timeout" | "crash", detail: string, interrupted: InterruptedCall[]): void;
}

/** An app's shared data for one worker: what it holds now, then every change until the worker ends. */
export type SharedFeed = (send: (change: SharedChange) => void) => { snapshot: SharedSnapshot; stop: () => void };

export interface InstanceOptions {
  /** The built worker entry. */
  entry: string | URL;
  init: Omit<WorkerInit, "shared">;
  feed: SharedFeed;
  callTimeoutMs: number;
  /** How long a background task asked to stop may hold up the worker's end. */
  stopTimeoutMs: number;
}

interface PendingCall extends InterruptedCall {
  resolve: (json: string) => void;
  reject: (failure: AppCallFailure) => void;
  /** None for the background task, which runs for as long as the app is on. */
  timer?: ReturnType<typeof setTimeout>;
}

export class WorkerInstance {
  dead = false;
  private readonly worker: Worker;
  private readonly calls = new Map<number, PendingCall>();
  private nextCall = 1;
  private readonly ready: Promise<void>;
  private markReady: () => void = () => {};
  /** Settled once the worker has said it has nothing left running, or has ended. */
  private readonly drained: Promise<void>;
  private markDrained: () => void = () => {};
  private crash = "it exited";
  private exited: Promise<unknown> | null = null;
  /** Running since the worker was asked to abandon its task, until it answers. */
  private unanswered: ReturnType<typeof setTimeout> | undefined;
  private askedToAbandon = false;
  private overstayed = false;
  private readonly stopFeed: () => void;
  private readonly searches: PendingSearches;

  constructor(
    private readonly options: InstanceOptions,
    private readonly hooks: InstanceHooks,
  ) {
    this.ready = new Promise((resolve) => {
      this.markReady = resolve;
    });
    this.drained = new Promise((resolve) => {
      this.markDrained = resolve;
    });
    this.searches = new PendingSearches((message) => {
      if (!this.dead) this.post(message);
    }, this.ready, options.callTimeoutMs, () => this.overdue("search"));
    const feed = options.feed((change) => {
      if (!this.dead) this.post({ type: "shared", change });
    });
    this.stopFeed = feed.stop;
    this.worker = new Worker(options.entry, {
      workerData: { ...options.init, shared: feed.snapshot } satisfies WorkerInit,
      resourceLimits: { maxOldGenerationSizeMb: MAX_OLD_GENERATION_MB },
      name: `app:${options.init.appId}`,
    });
    this.worker.on("message", (message: unknown) => this.receive(message));
    this.worker.on("error", (thrown: unknown) => {
      this.crash = crashReason(thrown);
    });
    this.worker.on("exit", (code) => this.fail("crash", this.crash === "it exited" ? `it exited with code ${code}` : this.crash));
  }

  get appId(): string {
    return this.options.init.appId;
  }

  call(request: CallRequest): Promise<string> {
    if (this.dead) return Promise.reject(stopped("it was ending"));
    const callId = this.nextCall++;
    const { onSent, ...message } = request;
    return new Promise((resolve, reject) => {
      const timer = request.caller.kind === "background" ? undefined : setTimeout(() => this.expire(callId), this.options.callTimeoutMs);
      this.calls.set(callId, { fn: request.fn, caller: request.caller, resolve, reject, timer });
      // Sent once the app has loaded; the deadline counts the load too, so a module that never finishes is ended.
      void this.ready.then(() => {
        if (!this.calls.has(callId)) return;
        this.post({ type: "call", callId, ...message });
        onSent?.();
      });
    });
  }

  /** The app's `search` as JSON, or null. `signal` is how the caller stops waiting; the search itself keeps a call's
   *  deadline until the worker says it has ended. */
  search(query: string, signal: AbortSignal): Promise<string | null> {
    return this.dead ? Promise.resolve(null) : this.searches.ask(query, signal);
  }

  reply(message: Extract<ToWorker, { type: "reply" }>): void {
    if (!this.dead) this.post(message);
  }

  update(settings: Record<string, unknown>): void {
    // After the calls waiting for the load: one of them carries the settings as they were when it was made.
    void this.ready.then(() => {
      if (!this.dead) this.post({ type: "settings", settings });
    });
  }

  /** Let what is running finish, for at most `withinMs`, then end the worker. A background task is asked to stop and
   *  given less. Safe to ask again, with another limit. */
  async drain(withinMs: number): Promise<void> {
    if (this.dead) return void (await this.exited);
    // After the calls already waiting for the load, which were queued on `ready` first.
    void this.ready.then(() => {
      if (!this.dead) this.post({ type: "drain" });
    });
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const abandon = setTimeout(() => this.abandonBackground(), this.options.stopTimeoutMs);
    await Promise.race([this.drained, new Promise<void>((resolve) => (deadline = setTimeout(resolve, withinMs)))]);
    clearTimeout(deadline);
    clearTimeout(abandon);
    this.noteOverstay(Date.now() - started);
    await this.kill("it was stopped");
  }

  /** End the worker on purpose: not a failure of the app. */
  async kill(why: string): Promise<void> {
    if (!this.dead) this.end(stopped(why));
    await this.exited;
  }

  private get taskRunning(): boolean {
    return [...this.calls.values()].some((call) => call.caller.kind === "background");
  }

  /** The background task has had its time: the worker is asked to drain without it. It still finishes everything else,
   *  and what that has queued. One that cannot answer, with nothing else running, is ended. */
  private abandonBackground(): void {
    if (this.dead || this.askedToAbandon || !this.taskRunning) return;
    this.askedToAbandon = true;
    this.post({ type: "abandon" });
    this.unanswered = setTimeout(() => {
      if ([...this.calls.values()].every((call) => call.caller.kind === "background")) this.markDrained();
    }, ABANDON_ANSWER_MS);
  }

  private noteOverstay(waitedMs: number): void {
    if (this.dead || this.overstayed || !this.taskRunning) return;
    this.overstayed = true;
    logger.warn(`App "${this.appId}" background task did not stop within ${Math.round(waitedMs / 100) / 10} s; ending its worker`);
  }

  private post(message: ToWorker): void {
    try {
      this.worker.postMessage(message);
    } catch (error) {
      // Only a value that cannot be copied to another thread: tell the worker rather than leave it waiting.
      if (message.type === "reply") this.worker.postMessage({ type: "reply", reqId: message.reqId, ok: false, error: { name: "Error", message: String(error) } });
    }
  }

  private receive(raw: unknown): void {
    const message = this.dead ? null : readMessage(raw);
    if (!message) return;
    if (message.type === "ready") this.markReady();
    else if (message.type === "result") this.settle(message);
    else if (message.type === "request") this.hooks.onRequest(this, message.reqId, message.op, message.args);
    else if (message.type === "drained") this.markDrained();
    else if (message.type === "search-result") this.searches.answer(message);
    else if (message.type === "abandoned") clearTimeout(this.unanswered);
    else this.fail("crash", `it does not load: ${message.message}`, message.stack);
  }

  private settle(message: Extract<FromWorker, { type: "result" }>): void {
    const call = this.take(message.callId);
    if (!call) return;
    if (message.ok) call.resolve(message.json);
    else call.reject(new AppCallFailure(message.code, message.message, message.stack));
  }

  private take(callId: number): PendingCall | undefined {
    const call = this.calls.get(callId);
    if (!call) return undefined;
    clearTimeout(call.timer);
    this.calls.delete(callId);
    return call;
  }

  private expire(callId: number): void {
    const call = this.take(callId);
    if (!call) return;
    call.reject(new AppCallFailure("timeout", `did not finish within ${this.options.callTimeoutMs / 1000} s`));
    this.overdue(call.fn);
  }

  /** Something passed its deadline: the worker is ended. Once, however much else was stuck with it. */
  private overdue(what: string): void {
    this.fail("timeout", `${what} did not finish within ${this.options.callTimeoutMs / 1000} s`);
  }

  private fail(reason: "timeout" | "crash", detail: string, trace?: string): void {
    if (this.dead) return;
    const interrupted = [...this.calls.values()].map(({ fn, caller }) => ({ fn, caller }));
    const failure = stopped(detail);
    this.end(trace ? new AppCallFailure(failure.code, failure.message, trace) : failure);
    this.hooks.onFailure(this, reason, detail, interrupted);
  }

  private end(failure: AppCallFailure): void {
    this.dead = true;
    clearTimeout(this.unanswered);
    this.stopFeed();
    this.searches.end();
    for (const callId of [...this.calls.keys()]) this.take(callId)!.reject(failure);
    this.markReady();
    this.markDrained();
    this.exited = this.worker.terminate();
  }
}
