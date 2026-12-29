import { AppCallFailure } from "./call-failure.js";
import { RequestPump } from "./pump.js";
import { WorkerInstance, type CallRequest, type InterruptedCall, type SharedFeed } from "./worker-instance.js";

/**
 * The workers of every app (research R3): one per app, started on first need, replaced on a rebuild while the old one
 * finishes, and not started again for an app that keeps failing until it is edited or re-enabled.
 */

export const CALL_TIMEOUT_MS = 30_000;
export const STOP_TIMEOUT_MS = 5_000;
/** Shorter at shutdown, where the gateway forces its exit 5 s after the signal. */
export const SHUTDOWN_TIMEOUT_MS = 2_000;
const UNSTABLE_AFTER = 5;
const UNSTABLE_WINDOW_MS = 10 * 60_000;

export type StopReason = "disable" | "shutdown" | "data-delete";

/** A worker ended by a timeout or a crash, with what else was running on it. Timers and the background task act on it. */
export interface WorkerFailure {
  appId: string;
  reason: "timeout" | "crash";
  detail: string;
  interrupted: InterruptedCall[];
}

/** What it takes to run an app's code. `key` changes whenever the app is rebuilt. */
export interface WorkerApp {
  id: string;
  key: string;
  code: string;
  dataDir: string;
  moduleDir: string;
  moduleName: string;
  feed: SharedFeed;
}

export interface WorkerHostOptions {
  entry: string | URL;
  /** Answer one `ctx` request. */
  handle: (appId: string, op: string, args: unknown[]) => unknown;
  onUnstable: (appId: string) => void;
  onFailure?: (failure: WorkerFailure) => void;
  callTimeoutMs?: number;
  stopTimeoutMs?: number;
}

interface Slot {
  key: string;
  current: WorkerInstance | null;
  draining: Set<WorkerInstance>;
  failures: number[];
  unstable: boolean;
}

function errorReply(reqId: number, error: unknown) {
  const { name, message, code } = (error ?? {}) as { name?: string; message?: string; code?: string };
  return { type: "reply" as const, reqId, ok: false as const, error: { name: name ?? "Error", message: message ?? String(error), ...(typeof code === "string" ? { code } : {}) } };
}

export class WorkerHost {
  private readonly slots = new Map<string, Slot>();
  private readonly pump = new RequestPump();

  constructor(private readonly options: WorkerHostOptions) {}

  call(app: WorkerApp, request: CallRequest): Promise<string> {
    const slot = this.adopt(app.id, app.key);
    if (slot.unstable) return Promise.reject(new AppCallFailure("unstable", `is unstable: ${UNSTABLE_AFTER} timeouts or crashes in 10 minutes. Edit the app or enable it again`));
    slot.current ??= this.start(app);
    return slot.current.call(request);
  }

  /** Ask the app's `search`, starting its worker if none runs; null for an unstable app. */
  search(app: WorkerApp, query: string, signal: AbortSignal): Promise<string | null> {
    const slot = this.adopt(app.id, app.key);
    if (slot.unstable) return Promise.resolve(null);
    slot.current ??= this.start(app);
    return slot.current.search(query, signal);
  }

  /** Tell the app's running worker its settings. */
  update(id: string, settings: Record<string, unknown>): void {
    this.slots.get(id)?.current?.update(settings);
  }

  isUnstable(id: string): boolean {
    return this.slots.get(id)?.unstable ?? false;
  }

  /** The app is now `key`. Calls from here run on a new worker; the old one finishes what it has. A new build also gets a
   *  clean record of failures. */
  adopt(id: string, key: string): Slot {
    let slot = this.slots.get(id);
    if (!slot) {
      slot = { key, current: null, draining: new Set(), failures: [], unstable: false };
      this.slots.set(id, slot);
    }
    if (slot.key === key) return slot;
    if (slot.current) void this.retire(slot, slot.current, this.options.callTimeoutMs ?? CALL_TIMEOUT_MS);
    Object.assign(slot, { key, current: null, failures: [], unstable: false });
    return slot;
  }

  /** Forget an app's failures: it has been enabled again. */
  reset(id: string): void {
    const slot = this.slots.get(id);
    if (slot) Object.assign(slot, { failures: [], unstable: false });
  }

  /** End every worker of the app. Deleting its data keeps the record of its failures: an unstable app stays unstable
   *  until it is edited or enabled again (research R3). */
  async stop(id: string, reason: StopReason): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) return;
    if (reason !== "data-delete") this.slots.delete(id);
    const within = this.options.stopTimeoutMs ?? (reason === "shutdown" ? SHUTDOWN_TIMEOUT_MS : STOP_TIMEOUT_MS);
    const current = slot.current;
    slot.current = null;
    if (current) void this.retire(slot, current, within);
    await Promise.all([...slot.draining].map((worker) => worker.drain(within)));
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.slots.keys()].map((id) => this.stop(id, "shutdown")));
  }

  private async retire(slot: Slot, worker: WorkerInstance, within: number): Promise<void> {
    slot.draining.add(worker);
    await worker.drain(within);
    slot.draining.delete(worker);
  }

  private start(app: WorkerApp): WorkerInstance {
    const init = { appId: app.id, dataDir: app.dataDir, code: app.code, moduleDir: app.moduleDir, moduleName: app.moduleName };
    return new WorkerInstance(
      { entry: this.options.entry, init, feed: app.feed, callTimeoutMs: this.options.callTimeoutMs ?? CALL_TIMEOUT_MS, stopTimeoutMs: this.options.stopTimeoutMs ?? STOP_TIMEOUT_MS },
      {
        onRequest: (instance, reqId, op, args) => this.pump.push(app.id, () => this.serve(instance, reqId, op, args)),
        onFailure: (instance, reason, detail, interrupted) => this.failed(instance, { appId: app.id, reason, detail, interrupted }),
      },
    );
  }

  private serve(instance: WorkerInstance, reqId: number, op: string, args: unknown[]): void {
    if (instance.dead) return;
    const ok = (value: unknown) => instance.reply({ type: "reply", reqId, ok: true, value });
    const refuse = (error: unknown) => instance.reply(errorReply(reqId, error));
    try {
      const value = this.options.handle(instance.appId, op, args);
      if (value instanceof Promise) void value.then(ok, refuse);
      else ok(value);
    } catch (error) {
      refuse(error);
    }
  }

  private failed(instance: WorkerInstance, failure: WorkerFailure): void {
    this.options.onFailure?.(failure);
    const slot = this.slots.get(failure.appId);
    // A worker already replaced ran old code: its failure says nothing about this build.
    if (slot?.current !== instance) return;
    slot.current = null;
    const now = Date.now();
    slot.failures = [...slot.failures.filter((at) => now - at < UNSTABLE_WINDOW_MS), now];
    if (slot.failures.length < UNSTABLE_AFTER) return;
    slot.unstable = true;
    this.options.onUnstable(failure.appId);
  }
}
