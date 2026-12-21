/**
 * The framing the gateway puts around a message when the engine conversation
 * that answers it has to be brought up to date: a fallback hop's handoff or
 * catch-up (`rate-limit-hop-prompt.ts`), an engine switch's transcript sync or
 * history pointer (`preflight.ts`, `history-pointer.ts`), a lost conversation's
 * new one. Each is a sentence from the gateway, usually a transcript, then
 * "CURRENT MESSAGE:" and the message itself.
 *
 * The framing is for the engine. A reader of the engine's own transcript (the
 * external-turn sync, the transcript backfill) finds it in the user entry and
 * must keep only what the sender wrote, as it does for the board reminder.
 * This module holds what opens the framing, so the writers and that reader
 * share one list, and has no imports so any reader can use it.
 */

export const HANDOFF_INTRO = "Continue this conversation and respond to the current message.";
export const RESUMED_INTRO = "This session moved between engines or accounts after usage limits, so this conversation missed some of what was said. "
  + "Sync your context with this transcript (most recent last), then respond to the current message.";
export const ENGINE_SWITCH_INTRO = "We switched engines in this Hundredfold session. Sync your context with this transcript (most recent last), then respond to the current message.";
export const ACCOUNT_SWAP_INTRO = "We temporarily ran this session on another Claude account due to a usage limit. Sync your context with this transcript (most recent last), then respond to the current message.";
export const ENGINE_SWAP_INTRO = "We temporarily ran this session on another engine due to a Claude usage limit. Sync your context with this transcript (most recent last), then respond to the current message.";
export const LOST_CONVERSATION_INTRO = "The conversation this Hundredfold session was running could not be resumed, so this is a new one. "
  + "Sync your context with this transcript of the session (most recent last), then respond to the current message.";
/** The history pointer's two openings (`pointerIntro`); the rest of the line varies with the session. */
export const POINTER_RETURN_INTRO = "This session was switched back to this conversation";
export const POINTER_NEW_INTRO = "This session was switched to another engine or Claude profile, so this conversation starts without the earlier history.";

const INTROS = [
  HANDOFF_INTRO, RESUMED_INTRO, ENGINE_SWITCH_INTRO, ACCOUNT_SWAP_INTRO, ENGINE_SWAP_INTRO, LOST_CONVERSATION_INTRO,
  POINTER_RETURN_INTRO, POINTER_NEW_INTRO,
];

const CURRENT_MESSAGE = /\r?\n\r?\nCURRENT MESSAGE:\r?\n/g;

/**
 * `text` without the framing around it: the message after the last "CURRENT
 * MESSAGE:" of a text the gateway's own intro opens, the empty string when the
 * framing carries no message (a blank prompt, or one the transcript already
 * held). The last marker, because the transcript ahead of it quotes what was
 * said and may itself contain the label; the message that follows is the part
 * the sender wrote. Any other text, including one that merely quotes an intro
 * further in, is returned as it is.
 */
export function withoutCatchUpFraming(text: string): string {
  if (!INTROS.some((intro) => text.startsWith(intro))) return text;
  let end = -1;
  for (const match of text.matchAll(CURRENT_MESSAGE)) end = match.index + match[0].length;
  return end === -1 ? "" : text.slice(end);
}
