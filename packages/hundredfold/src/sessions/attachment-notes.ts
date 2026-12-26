import path from "node:path";
import type { IncomingMessage } from "../shared/types.js";

const MAX_NAME_CHARS = 120;
const NAME_TAIL_CHARS = 20; // kept from the end of a long name, so its extension survives

/** Control, line-breaking and text-reordering characters that JSON quoting leaves as they are. */
const UNQUOTED = /[\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** A name the sender chose, as one quoted line of bounded length. */
function quotedName(name: string): string {
  const chars = Array.from(name);
  const kept = chars.length > MAX_NAME_CHARS
    ? `${chars.slice(0, MAX_NAME_CHARS - NAME_TAIL_CHARS).join("")}…${chars.slice(-NAME_TAIL_CHARS).join("")}`
    : name;
  return JSON.stringify(kept).replace(UNQUOTED, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Each file saved under another name than its sender's, as that name beside the one it was saved as. */
function renamedFiles(msg: IncomingMessage): string[] {
  return msg.attachments.flatMap(({ name, localPath }) => {
    if (!name || !localPath) return [];
    const saved = path.basename(localPath);
    return name === saved ? [] : [`${quotedName(name)} (saved as ${quotedName(saved)})`];
  });
}

/**
 * `msg` with its text also naming the files attached to it: the engine is otherwise shown only where each was saved,
 * and nothing of one that never arrived, and would answer as if none was sent.
 */
export function noteAttachments(msg: IncomingMessage): IncomingMessage {
  const notes: string[] = [];
  const renamed = renamedFiles(msg);
  if (renamed.length) notes.push(`[Names the sender gave the attached files: ${renamed.join(", ")}]`);
  if (msg.failedAttachments?.length) {
    const lost = msg.failedAttachments.map(quotedName).join(", ");
    notes.push(`[Attached by the sender but not available to you, because the download failed: ${lost}]`);
  }
  if (!notes.length) return msg;
  return { ...msg, text: [msg.text, ...notes].filter(Boolean).join("\n\n") };
}
