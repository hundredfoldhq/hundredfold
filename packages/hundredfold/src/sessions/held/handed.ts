import { getHold, HOLD_CHECK_PERSON } from "./held-sessions.js";

/**
 * What the engine was handed for each turn of the check's own chats, word for word, kept while the check runs: the check compares the
 * entries of Claude Code's own transcript with it (check/engine-acted.ts). Kept for the check's chats only; a merged prompt (a message that
 * cut off one not yet read) is one prompt here as it is to the engine.
 */
const handed = new Map<string, string[]>();

export function rememberHanded(sessionId: string, prompt: string): void {
  if (getHold(sessionId)?.person !== HOLD_CHECK_PERSON) return;
  handed.set(sessionId, [...(handed.get(sessionId) ?? []), prompt]);
}

export const handedPrompts = (sessionId: string): readonly string[] => handed.get(sessionId) ?? [];

export function forgetHanded(sessionId: string): void {
  handed.delete(sessionId);
}
