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
  const set = (when: { at: unknown } | { after: unknown }, fn: unknown, payload: unknown, options?: { key?: unknown }) =>
    channel.send("timers.set", [{ ...when, fn, payload, key: options?.key, origin: originOf(caller) }]);
  return {
    at: (when: number | Date, fn: string, payload?: unknown, options?: { key?: string }) =>
      set({ at: when instanceof Date ? when.getTime() : when }, fn, payload, options),
    after: (ms: number, fn: string, payload?: unknown, options?: { key?: string }) => set({ after: ms }, fn, payload, options),
    cancel: (key: string) => channel.send("timers.cancel", [key]),
    list: () => channel.send("timers.list", []),
  };
}

export function sessionsOf(channel: RequestChannel, caller: Caller) {
  return {
    message: (sessionId: string, text: string) => channel.send("sessions.message", [sessionId, text]),
    start: (request: unknown) => channel.send("sessions.start", [request, originOf(caller)]),
  };
}
