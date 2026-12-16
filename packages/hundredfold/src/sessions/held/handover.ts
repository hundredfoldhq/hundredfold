/**
 * Whether the gateway's own server has handed a held session's engine its tools.
 *
 * Either engine can send its first request before it has them, and the employee then says it has none. The gateway's
 * server says when it has answered the engine's list of tools; the message is held back until then (on Claude Code
 * in the hook the engine already waits for, on opencode by not posting it), and goes only if the tools came.
 */

/** Gives up by a limit of its own, shorter than the 30 seconds after which Claude Code stops waiting for its hook. */
export const HANDOVER_LIMIT_MS = 20_000;

interface Wait {
  served: boolean;
  waiters: Array<(served: boolean) => void>;
}

const waits = new Map<string, Wait>();

/** A new process of the session is about to start: what an earlier one was handed does not count. */
export function beginHandover(sessionId: string): void {
  const earlier = waits.get(sessionId);
  if (earlier) for (const waiter of earlier.waiters) waiter(false);
  waits.set(sessionId, { served: false, waiters: [] });
}

/** The server answered the engine's list of tools. */
export function toolsServed(sessionId: string): boolean {
  const wait = waits.get(sessionId);
  if (!wait) return false;
  wait.served = true;
  for (const waiter of wait.waiters) waiter(true);
  wait.waiters = [];
  return true;
}

/** Resolves true once the tools were handed over, false at the limit or when the turn was given up. */
export function awaitHandover(sessionId: string, limitMs: number = HANDOVER_LIMIT_MS): Promise<boolean> {
  const wait = waits.get(sessionId);
  if (!wait) return Promise.resolve(false);
  if (wait.served) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wait.waiters = wait.waiters.filter((waiter) => waiter !== done);
      resolve(false);
    }, limitMs);
    const done = (served: boolean): void => {
      clearTimeout(timer);
      resolve(served);
    };
    wait.waiters.push(done);
  });
}

export function endHandover(sessionId: string): void {
  const wait = waits.get(sessionId);
  if (!wait) return;
  for (const waiter of wait.waiters) waiter(false);
  waits.delete(sessionId);
}
