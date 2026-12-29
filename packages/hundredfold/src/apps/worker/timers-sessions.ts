import { cappedValue } from "../limits.js";
import type { Caller, Origin } from "../protocol.js";
import type { RequestChannel } from "./channel.js";

/** `ctx.timers` and `ctx.sessions` (contract §5, §6). */

/** Who to answer later: the caller itself, or the one a timer or callback was set by. */
export function originOf(caller: Caller): Origin | undefined {
  if (caller.kind === "timer" || caller.kind === "session-callback") return caller.origin;
  // Nobody to answer: whoever rang a webhook has its reply already, and a background task has no caller.
  if (caller.kind === "webhook" || caller.kind === "background") return undefined;
  return caller.kind === "page" ? { kind: "page" } : { ...caller };
}

export function timersOf(channel: RequestChannel, caller: Caller) {
  // What is measured is what is posted, so an oversize payload is never copied to the gateway's thread.
  const set = async (verb: string, when: { at: unknown } | { after: unknown }, fn: unknown, payload: unknown, options?: { key?: unknown }) =>
    channel.send("timers.set", [{ ...when, fn, payload: cappedValue(verb, "payload", payload), key: options?.key, origin: originOf(caller) }]);
  return {
    at: (when: number | Date, fn: string, payload?: unknown, options?: { key?: string }) =>
      set("timers.at", { at: when instanceof Date ? when.getTime() : when }, fn, payload, options),
    after: (ms: number, fn: string, payload?: unknown, options?: { key?: string }) => set("timers.after", { after: ms }, fn, payload, options),
    cancel: (key: string) => channel.send("timers.cancel", [key]),
    list: () => channel.send("timers.list", []),
  };
}

/** A `sessions.start` request with only what is read of it, its prompt and payload capped before they are posted. */
function sentRequest(request: unknown): unknown {
  if (typeof request !== "object" || request === null) return request;
  const { prompt, preset, employee, model, callback, payload } = request as Record<string, unknown>;
  return {
    prompt: cappedValue("sessions.start", "prompt", prompt),
    preset,
    employee,
    model,
    callback,
    payload: cappedValue("sessions.start", "payload", payload),
  };
}

export function sessionsOf(channel: RequestChannel, caller: Caller) {
  return {
    message: (sessionId: string, text: string) => channel.send("sessions.message", [sessionId, text]),
    start: async (request: unknown) => channel.send("sessions.start", [sentRequest(request), originOf(caller)]),
  };
}
