import { AppCallFailure } from "./call-failure.js";
import type { CallErrorCode, FromWorker } from "./protocol.js";
import { describeThrown } from "./thrown.js";

/**
 * Reading what comes out of a worker. The app's code runs there and can throw or post anything, so nothing here trusts
 * the shape of what it is given, and nothing here throws.
 */

const CODES: ReadonlySet<unknown> = new Set<CallErrorCode>(["not-found", "failed", "timeout", "worker-stopped", "backpressure", "unstable", "load-error"]);

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The messages that say nothing but their type. */
const BARE = new Set<unknown>(["ready", "drained", "abandoned"]);

type Fields = Partial<Record<"type" | "callId" | "searchId" | "ok" | "json" | "code" | "message" | "stack" | "reqId" | "op" | "args", unknown>>;

/** The message, or null for anything that is not one the worker sends. */
export function readMessage(message: unknown): FromWorker | null {
  if (typeof message !== "object" || message === null) return null;
  const fields = message as Fields;
  if (BARE.has(fields.type)) return { type: fields.type as "ready" | "drained" | "abandoned" };
  if (fields.type === "request") return readRequest(fields);
  if (fields.type === "result") return readResult(fields);
  if (fields.type === "search-result") return readSearch(fields);
  if (fields.type !== "load-error") return null;
  return { type: "load-error", message: text(fields.message) ?? "an unreadable error", stack: text(fields.stack) };
}

function readSearch({ searchId, json }: Fields): FromWorker | null {
  return typeof searchId === "number" ? { type: "search-result", searchId, json: text(json) } : null;
}

function readRequest({ reqId, op, args }: Fields): FromWorker | null {
  return typeof reqId === "number" && typeof op === "string" && Array.isArray(args) ? { type: "request", reqId, op, args } : null;
}

function readResult({ callId, ok, json, code, message, stack }: Fields): FromWorker | null {
  if (typeof callId !== "number") return null;
  if (ok === true && typeof json === "string") return { type: "result", callId, ok, json };
  return { type: "result", callId, ok: false, code: CODES.has(code) ? (code as CallErrorCode) : "failed", message: text(message) ?? "returned nothing that can be read", stack: text(stack) };
}

/** Why a worker ended on its own, from what its `error` event carried. */
export function crashReason(thrown: unknown): string {
  const code = (thrown as { code?: unknown } | null | undefined)?.code;
  return code === "ERR_WORKER_OUT_OF_MEMORY" ? "it ran out of memory" : `it threw ${describeThrown(thrown)}`;
}

export function stopped(why: string): AppCallFailure {
  return new AppCallFailure("worker-stopped", `the app's worker stopped (${why}); the call was not run again`);
}
