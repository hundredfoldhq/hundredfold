import type { JsonValue } from "../../shared/types.js";
import type { ToolDetail } from "../../shared/tool-detail.js";
import type { SessionMessage } from "../message-row.js";
import { clipToBytes } from "./clip-to-bytes.js";

/**
 * A tool call as a catch-up transcript line: what it was called with, whether it
 * failed and a short piece of what it returned. It reads the detail on the call's
 * row (`meta.tool`), which was redacted before it was stored (tool-detail.ts), and
 * nothing else: an engine's own transcript holds the same call unredacted.
 *
 * Input and result are written as JSON, so each call is one line. A result is text
 * from anywhere (a page, a file), and a raw line break in it could start a line
 * that reads as the user's.
 */

const INPUT_MAX_BYTES = 600;
const RESULT_MAX_BYTES = 240;
/** A failure's text is what says why the call has to be done another way. */
const FAILED_RESULT_MAX_BYTES = 480;
/** Bounds what JSON escapes add to the parts above, each clipped before it is escaped. */
const LINE_MAX_BYTES = 1_200;
/** Successive limits on each string of an input, tried until the whole fits, so a file body cannot push out the path beside it. */
const INPUT_STRING_LIMITS = [560, 240, 120, 60, 30];

/** Whether a row is a tool call, not something the assistant said. */
export function isToolCallRow(message: Pick<SessionMessage, "role" | "toolCall">): boolean {
  return message.role === "assistant" && Boolean(message.toolCall);
}

function clipStrings(value: JsonValue, max: number): JsonValue {
  if (typeof value === "string") return clipToBytes(value, max);
  if (Array.isArray(value)) return value.map((item) => clipStrings(item, max));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipStrings(item as JsonValue, max)]));
}

function inputText(input: NonNullable<ToolDetail["input"]>): string {
  for (const max of INPUT_STRING_LIMITS) {
    const text = JSON.stringify(clipStrings(input, max));
    if (Buffer.byteLength(text) <= INPUT_MAX_BYTES) return text;
  }
  // Too many fields or list items: the short ones (a path, a flag) go first, and the end is cut.
  const shortestFirst = Object.entries(clipStrings(input, INPUT_STRING_LIMITS.at(-1)!) as object)
    .sort(([, a], [, b]) => JSON.stringify(a).length - JSON.stringify(b).length);
  return clipToBytes(JSON.stringify(Object.fromEntries(shortestFirst)), INPUT_MAX_BYTES);
}

/** The start and the end of a result (a command's verdict is often its last line), or the start alone when the stored text already lost its end. */
function resultText(detail: ToolDetail): string {
  const output = (detail.output ?? "").trim();
  const max = detail.isError ? FAILED_RESULT_MAX_BYTES : RESULT_MAX_BYTES;
  if (detail.outputChars !== undefined || Buffer.byteLength(output) <= max) return clipToBytes(output, max);
  const end = Buffer.from(output).subarray(-max / 2).toString("utf8").replace(/^\uFFFD+/, "");
  return `${clipToBytes(output, max / 2)} ${end}`;
}

/** The tool's name, with what a reader has to know of the call before its input. */
function callLabel(message: SessionMessage, failed: boolean): string {
  const notes = [
    message.meta?.["sidechain"] === true && "by a sub-agent",
    failed && "failed",
    // The writer settles a call whose result arrived to "Used <tool>".
    message.content.startsWith("Using ") && "no result recorded",
  ];
  return [message.toolCall, ...notes.filter(Boolean)].join(", ");
}

export function toolTranscriptLine(message: SessionMessage): string {
  const detail = (message.meta?.["tool"] ?? {}) as ToolDetail;
  const input = detail.input ? ` ${inputText(detail.input)}` : "";
  const output = resultText(detail);
  const result = output ? ` RESULT: ${JSON.stringify(output)}` : "";
  return clipToBytes(`TOOL CALL (${callLabel(message, detail.isError === true)}):${input}${result}`, LINE_MAX_BYTES);
}
