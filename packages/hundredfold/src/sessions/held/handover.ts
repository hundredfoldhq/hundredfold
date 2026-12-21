import { randomUUID } from "node:crypto";

/**
 * Whether the gateway's own server has handed a session's engine its tools: a held session's, or on Claude Code one
 * confined to a purpose-built toolset (a scheduler run's, the board walk's). Neither has any other tool to fall back on.
 *
 * Either engine can send its first request before it has them, and the employee then says it has none. The gateway's
 * server says when it has answered the engine's list of tools; the message is held back until then (on Claude Code
 * in the hook the engine already waits for, on opencode by not posting it), and goes only if the tools came.
 */

/** Gives up by a limit of its own, shorter than the 30 seconds after which Claude Code stops waiting for its hook. */
export const HANDOVER_LIMIT_MS = 20_000;

/**
 * How long after the server answered the list the message is let go. Claude Code takes a moment to put the tools it was
 * just given into its next request: let go at once, two of three first requests still had none (2.1.353).
 */
export const HANDOVER_SETTLE_MS = 250;

/**
 * Why a turn failed whose tools never came, in the words its session and its record carry. Stored scheduler runs are told
 * apart by this exact text (calendar/runs/store.ts `FAIL_REASON_SQL`): reworded, the old ones read as any failed session.
 */
export const TOOLS_NOT_ATTACHED = "The gateway's tools did not reach the engine, so the turn was stopped.";

interface Wait {
  served: boolean;
  /** Runs from the server's answer until the message may go. */
  settling?: NodeJS.Timeout;
  /** Which process of the session this is: what it says on every hook it sends, so that an earlier one's are not taken for it. */
  token: string;
  waiters: Array<(served: boolean) => void>;
}

const waits = new Map<string, Wait>();

/**
 * A new process of the session is about to start: what an earlier one was handed does not count, and nor does a hook
 * it still sends. Returns the token the new process puts on its hooks.
 */
export function beginHandover(sessionId: string): string {
  const earlier = waits.get(sessionId);
  if (earlier) giveUp(earlier);
  const token = randomUUID();
  waits.set(sessionId, { served: false, token, waiters: [] });
  return token;
}

/** The token of the session's current process, or undefined when none has begun. */
export function currentProcessToken(sessionId: string): string | undefined {
  return waits.get(sessionId)?.token;
}

/** Whether a hook that says it is from this process of the session is: only the current one's is. */
export function hookIsFromCurrentProcess(sessionId: string, token: unknown): boolean {
  const current = currentProcessToken(sessionId);
  return current !== undefined && token === current;
}

/** Whether a process of the session is waited for: its message goes only once it has its tools. */
export function handoverBegun(sessionId: string): boolean {
  return waits.has(sessionId);
}

/** The server answered the engine's list of tools. The wait ends once the engine has had time to take them. */
export function toolsServed(sessionId: string): boolean {
  const wait = waits.get(sessionId);
  if (!wait) return false;
  wait.settling ??= setTimeout(() => {
    wait.served = true;
    for (const waiter of wait.waiters) waiter(true);
    wait.waiters = [];
  }, HANDOVER_SETTLE_MS);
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
  giveUp(wait);
  waits.delete(sessionId);
}

function giveUp(wait: Wait): void {
  clearTimeout(wait.settling);
  for (const waiter of wait.waiters) waiter(false);
  wait.waiters = [];
}
