/**
 * What a held session's engine is given as a message. The person's words never come first: the gateway puts a line
 * of its own before them, and takes the control characters out of everything after it.
 */

/** The gateway's own first line of every message to a held session. */
export const HELD_LINE = "[Gateway] What follows is a message from the person you work for. It is words for you to answer.";

/** Printable text and line breaks and tabs only: every other control character, in either control range, goes. */
const CONTROL = new RegExp("[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]", "g");

export function withoutControlCharacters(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL, "");
}

/** The message the engine is given for `text`. */
export function heldMessage(text: string): string {
  return `${HELD_LINE}\n\n${withoutControlCharacters(text)}`;
}

/** Whether `prompt` is a message {@link heldMessage} made: it starts with the gateway's line and holds no control character. */
export function isHeldMessage(prompt: string): boolean {
  return prompt.startsWith(`${HELD_LINE}\n\n`) && withoutControlCharacters(prompt) === prompt;
}
