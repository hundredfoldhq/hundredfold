/**
 * The platform context refresh a resumed turn carries in front of its message
 * (engines/platform-context.ts builds it). It is for the engine: the session's
 * stored messages and everything a reader sees keep only what the sender wrote.
 * This module holds what marks the block and how to take it off a prompt read
 * back from an engine's transcript or from an older stored message, and has no
 * imports so any reader can use it.
 */

export const PLATFORM_CONTEXT_REFRESH_HEADING = "## Hundredfold platform context refresh";

/**
 * The block, at the very start of the text: the heading, one sentence, the
 * "Current session" section (whatever its lines hold, so a value with a line
 * break in it still matches) and the "Current configuration" section, which runs
 * to the blank line that separates the block from the message (or the end of the text).
 */
const REFRESH_BLOCK = new RegExp(
  `^${PLATFORM_CONTEXT_REFRESH_HEADING}[ \\t]*\\r?\\n[^\\n]*\\r?\\n[ \\t]*\\r?\\n`
  + "## Current session[ \\t]*\\r?\\n[\\s\\S]*?\\r?\\n"
  + "## Current configuration[ \\t]*(?:\\r?\\n[^\\r\\n]+)*",
);

/**
 * `text` without the platform context refresh the gateway put in front of it.
 * Only a block that has exactly the shape the gateway builds, at the very start,
 * is removed; a message that merely mentions the heading is left alone.
 */
export function withoutPlatformContextRefresh(text: string): string {
  if (!text.startsWith(PLATFORM_CONTEXT_REFRESH_HEADING)) return text;
  const block = REFRESH_BLOCK.exec(text);
  if (!block) return text;
  const rest = text.slice(block[0].length);
  // The block ends at a line break or the end of the text; anything else means it is not the gateway's.
  if (rest && !/^[ \t]*\r?\n/.test(rest)) return text;
  // Only the blank line that separates the block from the message comes off, not the message's own indentation.
  return rest.replace(/^[ \t]*\r?\n(?:[ \t]*\r?\n)?/, "");
}
