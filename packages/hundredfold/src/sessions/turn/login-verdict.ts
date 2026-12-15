import type { StreamDelta } from "../../shared/types.js";

/**
 * What a watched session's turn has shown of the login it runs under.
 *
 * Stored credentials do not prove that the provider accepts them, so the first session restarted after
 * a sign-in is the proof for the rest. A turn can run for hours, so the answer is the first thing that
 * could only follow an accepted request, not the end of the turn. Only a session somebody is watching is noted.
 *
 * - `accepted`: the provider answered (a usage limit included: it knew who asked).
 * - `refused`: the login was refused.
 * - `unproven`: the turn ended without saying either.
 */
export type LoginVerdict = "accepted" | "refused" | "unproven";

const watched = new Map<string, LoginVerdict | undefined>();

export function watchLoginVerdict(sessionId: string): void {
  watched.set(sessionId, undefined);
}

/** The first verdict stands: a later failure of an accepted turn does not take back that the login worked. */
export function noteLoginVerdict(sessionId: string, verdict: LoginVerdict): void {
  if (watched.has(sessionId) && watched.get(sessionId) === undefined) watched.set(sessionId, verdict);
}

export function readLoginVerdict(sessionId: string): LoginVerdict | undefined {
  return watched.get(sessionId);
}

export function unwatchLoginVerdict(sessionId: string): void {
  watched.delete(sessionId);
}

/**
 * Whether a streamed block could only follow an accepted request. Text is not: a CLI prints its own refusal as text.
 * Claude's context figure is read off the provider's response; other engines may estimate theirs.
 */
export function provesLogin(engine: string, delta: Pick<StreamDelta, "type">): boolean {
  return delta.type === "tool_use" || (engine === "claude" && delta.type === "context");
}
