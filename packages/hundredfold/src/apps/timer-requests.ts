import { cappedValue } from "./limits.js";
import { AppTimers } from "./timers.js";
import type { Origin } from "./protocol.js";
import { cancelTimer, insertTimer, listTimers, type TimerInfo } from "./timer-store.js";

/** What a worker's `timers.*` requests do. The arguments arrived from an app, so each is checked. */

/** The latest instant a `Date` can name. */
const MAX_TIME = 8.64e15;
const MAX_KEY_LENGTH = 200;

interface SetRequest {
  /** An instant in epoch ms, or a delay from now. */
  at?: unknown;
  after?: unknown;
  fn?: unknown;
  payload?: unknown;
  key?: unknown;
  origin?: Origin;
}

function dueAtOf({ at, after }: SetRequest, now: number): number {
  const due = after === undefined ? at : typeof after === "number" ? now + after : after;
  if (typeof due !== "number" || !Number.isFinite(due) || due > MAX_TIME) throw new TypeError("a timer needs a time: a date, or a number of milliseconds");
  return Math.max(0, due);
}

function keyOf(key: unknown): string | undefined {
  if (key === undefined) return undefined;
  if (typeof key !== "string" || !key || key.length > MAX_KEY_LENGTH) throw new TypeError(`a timer key is a string of 1 to ${MAX_KEY_LENGTH} characters`);
  return key;
}

export interface TimerRequests {
  set(appId: string, request: SetRequest): TimerInfo;
  cancel(appId: string, key: unknown): boolean;
  list(appId: string): TimerInfo[];
}

/** `functions` is what the app's current build declares, internal ones too; null when it has none to check against. */
export function timerRequests(timers: AppTimers, functions: (appId: string) => ReadonlySet<string> | null): TimerRequests {
  return {
    set(appId, request) {
      const { fn } = request;
      if (typeof fn !== "string" || functions(appId)?.has(fn) === false) throw new Error(`there is no server function "${String(fn)}"`);
      const payload = cappedValue(request.after === undefined ? "timers.at" : "timers.after", "payload", request.payload);
      const now = timers.clock.now();
      const timer = insertTimer(appId, { fn, payload, key: keyOf(request.key), dueAt: dueAtOf(request, now), origin: request.origin }, now, timers.calling);
      timers.pump();
      return timer;
    },
    cancel(appId, key) {
      const wanted = keyOf(key);
      return wanted !== undefined && cancelTimer(appId, wanted, timers.clock.now(), timers.calling);
    },
    list: (appId) => listTimers(appId, timers.calling),
  };
}
