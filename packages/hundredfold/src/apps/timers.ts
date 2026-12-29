import { logger } from "../shared/logger.js";
import { AppCallFailure } from "./call-failure.js";
import type { CallErrorCode, Caller } from "./protocol.js";
import { claimFiring, dropRow, finishFiring, pendingTimers, pruneTimers, type TimerRow } from "./timer-store.js";
import type { WorkerFailure } from "./worker-host.js";

/**
 * Timers (research R6): one `setTimeout` for the earliest one. Delivery is at least once (spec Decision 11): a row is
 * `firing` while its function runs, keeps its `fireId` however often it is run, and waits as an `armed` one does while its
 * app cannot run. A side session's result is delivered to its callback the same way, told apart by the session id, except
 * that an app turned off gets none.
 */

/** How often a collateral worker stop may re-run one firing. */
const MAX_REFIRES = 3;
/** The longest sleep, so that a machine that was suspended catches up soon after it wakes. */
const MAX_SLEEP_MS = 30_000;
const PRUNE_EVERY_MS = 60 * 60_000;
/** How long before an app that was too slow to load is tried again; each further failure doubles it, up to the longest. */
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;

export interface Clock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms).unref(),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A way to call an app's functions now. `build` names the code that would answer. */
export interface AppRunner {
  build: string;
  /** `onSent` is called once the call has reached a loaded worker, so its function may have run. */
  call(fn: string, payload: unknown, caller: Caller, onSent: () => void): Promise<unknown>;
}

export interface TimersOptions {
  /** Null while the app cannot run: disabled, failing to load, unstable or not installed. */
  ready: (appId: string) => Promise<AppRunner | null>;
  /** A firing ended in an error. */
  onFailed: (appId: string) => void;
  /** Whether the app has been turned off, as against being unable to run for now. */
  isOff: (appId: string) => boolean;
  /** A side session's result has been handed to its callback, or never will be. */
  onCallbackDone: (sessionId: string) => void;
  clock?: Clock;
}

interface Firing {
  row: TimerRow;
  build: string;
  fireId: string;
  sent: boolean;
}

/** Why an app's due rows wait: the build that would not load, if there was one to try, and when to try anyway. */
interface Hold {
  build: string | null;
  until: number | null;
}

/** Whether a firing waits for its app rather than ends: the app may not be started, or the call never reached the
 *  function because the app does not load. */
function mustWait(code: CallErrorCode, sent: boolean, collateral: boolean): boolean {
  return code === "unstable" || code === "load-error" || (!sent && (code === "timeout" || collateral));
}

function callerOf(row: TimerRow, fireId: string, now: number): Caller {
  const origin = row.origin === null ? {} : { origin: JSON.parse(row.origin) };
  if (row.sessionId !== null) return { kind: "session-callback", sessionId: row.sessionId, ...origin };
  return { kind: "timer", timerKey: row.key, fireId, dueAt: row.dueAt, lateMs: Math.max(0, now - row.dueAt), ...origin };
}

/** What a firing is known by when a worker's end names the calls it took down. */
function refOf(caller: Caller): string | null {
  if (caller.kind === "timer") return caller.fireId;
  return caller.kind === "session-callback" ? caller.sessionId : null;
}

function errorText(code: CallErrorCode, err: unknown): string {
  if (code === "timeout") return "timeout";
  return err instanceof Error ? err.message : String(err);
}

export class AppTimers {
  readonly clock: Clock;
  private wake: unknown = null;
  private running = false;
  private stopping = false;
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Apps whose due timers wait. */
  private readonly held = new Map<string, Hold>();
  private readonly retryAfter = new Map<string, number>();
  /** The build each app could last be run on, and its count of changes, so a hold decided on old news is not kept. */
  private readonly seenBuilds = new Map<string, string | null>();
  private readonly changes = new Map<string, number>();
  /** Rows whose function is being called now. A `firing` row not among them was interrupted and waits. */
  private readonly underCall = new Set<string>();
  /** Firings a worker's end took down with it, though they were not its cause. */
  private readonly collateral = new Set<string>();
  private readonly refires = new Map<string, number>();
  private prunedAt = 0;

  constructor(private readonly options: TimersOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** Deliver what is due, `firing` rows left by the last run among them, and wake for the rest. */
  start(): void {
    if (this.stopping) return;
    this.running = true;
    this.pump();
  }

  /** Start no more firings. Those a shutdown interrupts stay `firing`, for the next start. */
  stop(): void {
    this.stopping = true;
    this.clock.clearTimeout(this.wake);
  }

  get calling(): ReadonlySet<string> {
    return this.underCall;
  }

  /** Settled once every firing under way has been recorded. */
  async drain(): Promise<void> {
    await Promise.all(this.inFlight.values());
  }

  /** What an app can be run on now, or null when it cannot. */
  seen(appId: string, build: string | null): void {
    if (this.seenBuilds.get(appId) !== build) {
      this.seenBuilds.set(appId, build);
      this.changed(appId);
    }
    const hold = this.held.get(appId);
    if (build !== null && hold && hold.build !== build) this.release(appId);
  }

  /** The app may run again: it was enabled, or answered a call. */
  release(appId: string): void {
    this.changed(appId);
    this.retryAfter.delete(appId);
    if (this.held.delete(appId)) this.pump();
  }

  /** `retry`: the cause may pass by itself, as a slow load does, so nothing need change before another try. */
  private hold(appId: string, build: string | null, retry: boolean): void {
    // Rows that failed together count once.
    if (this.held.get(appId)?.until) return;
    const delay = this.retryAfter.get(appId) ?? RETRY_FIRST_MS;
    if (retry) this.retryAfter.set(appId, Math.min(delay * 2, RETRY_MAX_MS));
    this.held.set(appId, { build, until: retry ? this.clock.now() + delay : null });
  }

  /** Let go the holds whose time for another try has come; the time of the next, if any. */
  private lapse(now: number): number | null {
    let next: number | null = null;
    for (const [appId, { until }] of this.held) {
      if (until === null) continue;
      if (until <= now) this.held.delete(appId);
      else next = Math.min(next ?? until, until);
    }
    return next;
  }

  private changed(appId: string): void {
    this.changes.set(appId, (this.changes.get(appId) ?? 0) + 1);
  }

  /** A worker ended by a timeout or a crash: the timers that were also running on it are run again. */
  interrupted(failure: WorkerFailure): void {
    for (const { caller } of failure.interrupted) {
      const ref = refOf(caller);
      if (ref !== null) this.collateral.add(ref);
    }
  }

  /** Fire what is due and sleep until the next. Called whenever the rows or the holds change. */
  pump(): void {
    if (!this.running || this.stopping) return;
    this.clock.clearTimeout(this.wake);
    const now = this.clock.now();
    this.prune(now);
    let next = this.lapse(now);
    for (const row of pendingTimers()) {
      if (this.skips(row)) continue;
      if (row.status === "firing" || row.dueAt <= now) this.fire(row);
      else next = Math.min(next ?? row.dueAt, row.dueAt);
    }
    this.wake = next === null ? null : this.clock.setTimeout(() => this.pump(), Math.min(next - now, MAX_SLEEP_MS));
  }

  private prune(now: number): void {
    if (now - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = now;
    pruneTimers(now);
  }

  /** Under way, given up just now, or waiting for its app. */
  private skips(row: TimerRow): boolean {
    return this.inFlight.has(row.id) || this.dropped(row) || this.held.has(row.appId);
  }

  /** A result for an app that is off is given up, not kept until it is on again. */
  private dropped({ id, appId, sessionId }: TimerRow): boolean {
    if (sessionId === null || !this.options.isOff(appId)) return false;
    dropRow(id, this.clock.now());
    logger.info(`App "${appId}" is off, so the result of side session ${sessionId} was not handed to it`);
    this.options.onCallbackDone(sessionId);
    return true;
  }

  private fire(row: TimerRow): void {
    const done = this.deliver(row)
      .catch((err) => {
        logger.error(`App "${row.appId}" timer "${row.key}" could not be delivered: ${err instanceof Error ? err.message : err}`);
        this.hold(row.appId, null, true);
      })
      .finally(() => {
        this.inFlight.delete(row.id);
        this.pump();
      });
    this.inFlight.set(row.id, done);
  }

  private async deliver(row: TimerRow): Promise<void> {
    const changes = this.changes.get(row.appId);
    const runner = await this.options.ready(row.appId);
    if (this.stopping) return;
    if (!runner) {
      // The app changed while it was being read: look again rather than hold it on what was true before.
      if (changes === this.changes.get(row.appId)) this.hold(row.appId, null, false);
      return;
    }
    const fireId = claimFiring(row.id);
    if (fireId === null) return;
    const firing: Firing = { row, build: runner.build, fireId, sent: false };
    const caller = callerOf(row, fireId, this.clock.now());
    this.underCall.add(row.id);
    try {
      await runner.call(row.fn, row.payload === null ? undefined : JSON.parse(row.payload), caller, () => (firing.sent = true));
      this.finish(firing, null);
    } catch (err) {
      this.failed(firing, err);
    } finally {
      this.underCall.delete(row.id);
    }
  }

  private failed(firing: Firing, err: unknown): void {
    const code = err instanceof AppCallFailure ? err.code : "failed";
    const collateral = this.collateral.delete(firing.row.sessionId ?? firing.fireId);
    if (this.stopping && code === "worker-stopped") return;
    if (mustWait(code, firing.sent, collateral)) this.hold(firing.row.appId, firing.build, code === "timeout" || code === "worker-stopped");
    else if (code === "worker-stopped") this.stopped(firing, collateral);
    else this.finish(firing, errorText(code, err));
  }

  /** Its worker ended under it (research R3). Left `firing`, it is run again, at most `MAX_REFIRES` times when a
   *  timeout or crash took it down; a stop on purpose (disabled, rebuilt, data deleted) does not count. */
  private stopped(firing: Firing, collateral: boolean): void {
    if (!collateral) return;
    const times = (this.refires.get(firing.row.id) ?? 0) + 1;
    this.refires.set(firing.row.id, times);
    if (times > MAX_REFIRES) this.finish(firing, "worker-stopped");
  }

  private finish({ row, fireId }: Firing, error: string | null): void {
    this.refires.delete(row.id);
    if (error === null) this.retryAfter.delete(row.appId);
    finishFiring(row.id, fireId, error, this.clock.now());
    if (row.sessionId !== null) this.options.onCallbackDone(row.sessionId);
    if (error === null) return;
    const what = row.sessionId === null ? `timer "${row.key}" (${row.fn})` : `callback "${row.fn}" for side session ${row.sessionId}`;
    logger.warn(`App "${row.appId}" ${what} failed: ${error}`);
    this.options.onFailed(row.appId);
  }
}
