import type { IncomingMessage } from "../shared/types.js";

/** `msg` with its text naming the attached files that never arrived, so the agent does not answer as if none was sent. */
export function noteFailedAttachments(msg: IncomingMessage): IncomingMessage {
  if (!msg.failedAttachments?.length) return msg;
  const names = msg.failedAttachments.map((name) => JSON.stringify(name)).join(", ");
  const note = `[Attached by the sender but not available to you, because the download failed: ${names}]`;
  return { ...msg, text: msg.text ? `${msg.text}\n\n${note}` : note };
}
