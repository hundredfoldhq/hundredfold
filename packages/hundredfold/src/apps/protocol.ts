/**
 * The messages between the gateway and an app's worker (research R3). The gateway keeps the database and every side
 * effect; the worker runs the app's code and asks for what it needs by message.
 */

import type { SharedChange, SharedSnapshot } from "./shared-types.js";

/** Who is calling. `page`, `cli` and `http` are declared by the caller and not proven (spec Decision 9). */
export type Caller =
  | { kind: "page" }
  | { kind: "cli"; sessionId?: string }
  | { kind: "http"; sessionId?: string }
  /** Set by the gateway alone. */
  | { kind: "webhook"; name: string }
  | { kind: "background" };

export type CallErrorCode = "not-found" | "failed" | "timeout" | "worker-stopped" | "backpressure" | "unstable" | "load-error";

/** `ctx` requests a worker may have unanswered; the rest wait in the worker, up to `MAX_WAITING`. */
export const MAX_UNACKED = 256;
export const MAX_WAITING = 10_000;

export interface WorkerInit {
  appId: string;
  dataDir: string;
  /** The gateway half, as built. */
  code: string;
  /** Where the worker writes it to import it, and the name its files share. */
  moduleDir: string;
  moduleName: string;
  /** The shared data the app declares, as it is when the worker starts; changes follow by message. */
  shared: SharedSnapshot;
}

export type ToWorker =
  | { type: "call"; callId: number; fn: string; input: unknown; caller: Caller; settings: Record<string, unknown> }
  | { type: "reply"; reqId: number; ok: true; value: unknown }
  | { type: "reply"; reqId: number; ok: false; error: { name: string; message: string; code?: string } }
  | { type: "shared"; change: SharedChange }
  /** The app's settings as they are now, for a background task already running. */
  | { type: "settings"; settings: Record<string, unknown> }
  /** Finish what is running, then say `drained`. */
  | { type: "drain" }
  /** The background task has had its time to stop: do not wait for it. Answered with `abandoned`. */
  | { type: "abandon" };

export type FromWorker =
  | { type: "ready" }
  | { type: "load-error"; message: string; stack?: string }
  | { type: "result"; callId: number; ok: true; json: string }
  | { type: "result"; callId: number; ok: false; code: CallErrorCode; message: string; stack?: string }
  | { type: "request"; reqId: number; op: string; args: unknown[] }
  | { type: "drained" }
  | { type: "abandoned" };
