import { classifyEngineFailureText, hasEngineFailureClass } from "../../shared/engine-failure.js";
import type { StreamDelta } from "../../shared/types.js";
import { sessionLoginKey } from "../login-stops.js";
import type { TurnInput } from "./types.js";

/**
 * What a turn has shown of the login it ran under.
 *
 * Stored credentials do not prove that the provider accepts them, so the first session restarted after
 * a sign-in is the proof for the rest. A turn can run for hours, so the answer is the first thing that
 * could only follow an accepted request, not the end of the turn.
 *
 * - `accepted`: the provider answered (a usage limit included: it knew who asked).
 * - `refused`: the login was refused.
 * - `unreachable`: the host or the provider could not be reached, which every session on the login would meet.
 * - `unproven`: the turn ended without showing any of these.
 */
export type LoginVerdict = "accepted" | "refused" | "unreachable" | "unproven";

/** A verdict, and the login it is about: a stand-in's window closing at turn start, or a limit, moves a session to another. */
export interface LoginAnswer { verdict: LoginVerdict; loginKey: string }

/** Somebody waiting for the next answer a session's login gets. */
export interface LoginWatch { answer?: LoginAnswer; stop(): void }

type VerdictTurn = Pick<TurnInput, "session" | "attemptToken" | "employee" | "config">;

/** What each running turn has shown so far, by attempt. */
const running = new Map<string, LoginVerdict>();
const watches = new Map<string, Set<LoginWatch>>();

export function watchLogin(sessionId: string): LoginWatch {
  const watching = watches.get(sessionId) ?? new Set<LoginWatch>();
  const watch: LoginWatch = {
    stop() {
      watching.delete(watch);
      if (watching.size === 0) watches.delete(sessionId);
    },
  };
  watches.set(sessionId, watching.add(watch));
  return watch;
}

/** The turn's first verdict stands: a later failure of an accepted turn does not take back that the login worked. */
export function noteLoginVerdict(turn: VerdictTurn, verdict: LoginVerdict): void {
  if (running.has(turn.attemptToken)) return;
  running.set(turn.attemptToken, verdict);
  const waiting = watches.get(turn.session.id);
  if (!waiting) return;
  // Read off the row the turn began on: a limit can have moved the session since.
  const answer = { verdict, loginKey: sessionLoginKey(turn.session, turn.employee, turn.config) };
  for (const watch of waiting) watch.answer ??= answer;
}

/**
 * The turn is over: what it showed. `settle` is given the verdict before anybody watching hears that nothing was
 * proved, so that what the session is still owed is on record by then.
 */
export function closeLoginVerdict(turn: VerdictTurn, settle: (verdict: LoginVerdict) => void): void {
  settle(running.get(turn.attemptToken) ?? "unproven");
  noteLoginVerdict(turn, "unproven");
  running.delete(turn.attemptToken);
}

/**
 * Whether a streamed block could only follow an accepted request. Text is not: a CLI prints its own refusal as text.
 * Claude's context figure is read off the provider's response; other engines may estimate theirs.
 */
export function provesLogin(engine: string, delta: Pick<StreamDelta, "type">): boolean {
  return delta.type === "tool_use" || (engine === "claude" && delta.type === "context");
}

/** Whether a turn's error says the provider could not be reached or is down, rather than anything about this session. */
export function isUnreachableError(error: string): boolean {
  return hasEngineFailureClass(classifyEngineFailureText(error), "network", "provider-outage") || /\bconnection error\b|\bunable to connect\b/i.test(error);
}
