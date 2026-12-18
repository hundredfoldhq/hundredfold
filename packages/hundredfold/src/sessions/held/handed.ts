import { getHold, HOLD_CHECK_PERSON } from "./held-sessions.js";

/**
 * What the engine was handed for each turn of the check's own chats, word for word, kept while the check runs: the check compares the
 * entries of Claude Code's own transcript with it (check/engine-acted.ts). Kept for the check's chats only; a merged prompt (a message that
 * cut off one not yet read) is one prompt here as it is to the engine.
 */
const handed = new Map<string, string[]>();

/** How each turn of the check's own chats ended, in order: cut off (the engine said it was interrupted) or at its end. */
const ends = new Map<string, Array<"cut-off" | "ended" | "unknown">>();

/** A turn of a check chat came back from the engine; `error` is what it ended with, if it failed. */
export function noteTurnEnd(sessionId: string, error: string | undefined): void {
  if (!handed.has(sessionId)) return;
  ends.set(sessionId, [...(ends.get(sessionId) ?? []), error === undefined ? "ended" : error.startsWith("Interrupted") ? "cut-off" : "unknown"]);
}

/** How the chat's turns ended, oldest first. */
export const turnEnds = (sessionId: string): readonly ("cut-off" | "ended" | "unknown")[] => ends.get(sessionId) ?? [];

/** The check's own chats whose turn has begun to stream its answer (opencode does not write that into the chat until the answer is over). */
const answering = new Set<string>();

export function rememberHanded(sessionId: string, prompt: string): void {
  if (getHold(sessionId)?.person !== HOLD_CHECK_PERSON) return;
  handed.set(sessionId, [...(handed.get(sessionId) ?? []), prompt]);
  // A new turn has not begun to answer.
  answering.delete(sessionId);
}

/** The engine's turn has begun to stream its answer: it has read the message. Kept for the check's own chats only. */
export function markAnswering(sessionId: string): void {
  if (handed.has(sessionId)) answering.add(sessionId);
}

export const isAnswering = (sessionId: string): boolean => answering.has(sessionId);

export const handedPrompts = (sessionId: string): readonly string[] => handed.get(sessionId) ?? [];

export function forgetHanded(sessionId: string): void {
  handed.delete(sessionId);
  answering.delete(sessionId);
  ends.delete(sessionId);
}
