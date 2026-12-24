import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatAndChunk } from "../shared/format.js";

const DISCORD_MAX_LENGTH = 2000;

/**
 * Split text into chunks that fit within Discord's message length limit.
 * Discord renders standard markdown natively, so no conversion is needed.
 */
export function formatResponse(text: string): string[] {
  return formatAndChunk(text, DISCORD_MAX_LENGTH);
}

/** Leaves room under the 255-byte filename limit for the id here and for what a remote host copy adds to the name. */
const MAX_NAME_BYTES = 160;

/** `filename` as the end of a saved file's name: no directories, and cut from the front so the extension survives. */
function nameTail(filename: string): string {
  const chars = Array.from(path.basename(filename));
  while (Buffer.byteLength(chars.join("")) > MAX_NAME_BYTES) chars.shift();
  return chars.join("");
}

/**
 * Download a Discord attachment to a path of its own: names repeat (every pasted screenshot is `image.png`),
 * and a turn removes its downloads when it ends. An engine is shown only the path, so the path keeps the name.
 */
export async function downloadAttachment(
  url: string,
  destDir: string,
  filename: string,
): Promise<string> {
  const destPath = path.join(destDir, `${randomUUID()}-${nameTail(filename)}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download attachment: ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buffer);
  return destPath;
}
