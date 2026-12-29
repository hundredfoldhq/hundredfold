/**
 * What a turn carries when a newer message cut an earlier turn off before the
 * engine read that turn's prompt: the unread messages lead, oldest first, with
 * the current message last (sessions/turn/preflight.ts puts it in front of the
 * engine prompt). It is for the engine: the engine's transcript holds it, and a
 * transcript sync that stored it would show the gateway's wording as the
 * operator's own message. This module builds the wrapper and takes it off again,
 * and has no imports so any reader can use it.
 */

const EARLIER_LABEL = "EARLIER MESSAGE:\n";
const CURRENT_LABEL = "CURRENT MESSAGE:\n";

/** The prompt with the messages an interrupt kept from the engine put in front of it. */
export function withInterruptedPrompts(prompt: string, unseen: string[]): string {
  if (unseen.length === 0) return prompt;
  const intro = `You were interrupted before reading ${unseen.length === 1 ? "this message" : "these messages"}, so respond to ${unseen.length === 1 ? "it" : "them"} too, not only to the current one.`;
  const earlier = unseen.map((text) => `${EARLIER_LABEL}${text}`).join("\n\n");
  const current = prompt.trim() ? `${CURRENT_LABEL}${prompt}` : "";
  return [intro, earlier, current].filter(Boolean).join("\n\n");
}

const WRAPPER_START = new RegExp(
  "^You were interrupted before reading (?:this message|these messages), so respond to (?:it|them) too, not only to the current one\\.\\r?\\n\\r?\\n"
  + EARLIER_LABEL,
);

/**
 * `text` without the wrapper {@link withInterruptedPrompts} puts on it: what
 * stands after "CURRENT MESSAGE:". A prompt that held only earlier messages has
 * no message of its own (they are stored already), which is the empty string.
 */
export function withoutInterruptedPrompts(text: string): string {
  if (!WRAPPER_START.test(text)) return text;
  const at = text.search(/\r?\n\r?\nCURRENT MESSAGE:\r?\n/);
  if (at === -1) return "";
  return text.slice(at).replace(/^\r?\n\r?\nCURRENT MESSAGE:\r?\n/, "");
}
