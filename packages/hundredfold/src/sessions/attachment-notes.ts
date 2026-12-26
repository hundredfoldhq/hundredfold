import path from "node:path";
import type { IncomingMessage } from "../shared/types.js";

const MAX_NAME_CHARS = 120;
const NAME_TAIL_CHARS = 20; // kept from the end of a long name, so its extension survives

/** Unseen, line-breaking and text-reordering characters that JSON quoting leaves as they are; the two joiners are spelling. */
const UNQUOTED = /(?![\u200c\u200d])[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu;

const escaped = (unit: string): string => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** `name` in quotes, on one line. */
function quoted(name: string): string {
  return JSON.stringify(name).replace(UNQUOTED, (char) => char.split("").map(escaped).join(""));
}

/** A name the sender chose, quoted and of bounded length. */
function senderName(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= MAX_NAME_CHARS) return quoted(name);
  const head = chars.slice(0, MAX_NAME_CHARS - NAME_TAIL_CHARS - 1).join("");
  return quoted(`${head}…${chars.slice(-NAME_TAIL_CHARS).join("")}`);
}

/** Each file saved under another name than its sender's, as that name beside the end of the path the engine is given. */
function renamedFiles(msg: IncomingMessage): string[] {
  return msg.attachments.flatMap(({ name, localPath }) => {
    if (!name || !localPath) return [];
    // Never shortened: it has to match the path, and the file system already bounds it.
    const saved = path.basename(localPath);
    return name === saved ? [] : [`${senderName(name)} (path ends in ${quoted(saved)})`];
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
    const lost = msg.failedAttachments.map(senderName).join(", ");
    notes.push(`[Attached by the sender but not available to you, because the download failed: ${lost}]`);
  }
  if (!notes.length) return msg;
  return { ...msg, text: [msg.text, ...notes].filter(Boolean).join("\n\n") };
}
