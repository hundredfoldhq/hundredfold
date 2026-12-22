import type { JsonValue } from "../../shared/types.js";
import type { ToolDetail } from "../../shared/tool-detail.js";
import type { SessionMessage } from "../message-row.js";
import { getToolDetail } from "../tool-details.js";
import { clipMiddleToBytes, clipToBytes } from "./clip-to-bytes.js";

/**
 * A tool call as a catch-up transcript line: what it was called with, whether it
 * failed and a short piece of what it returned. It reads what the gateway stored
 * for the call (the row's `meta.tool`, or the tool-details store when that was cut),
 * which was redacted before it was stored (tool-detail.ts), and nothing else: an
 * engine's own transcript holds the same call unredacted.
 *
 * Input and result are written as JSON, so each call is one line. A result is text
 * from anywhere (a page, a file), and a raw line break in it could start a line
 * that reads as the user's.
 */

const INPUT_MAX_BYTES = 800;
const RESULT_MAX_BYTES = 240;
/** A failure's text is what says why the call has to be done another way. */
const FAILED_RESULT_MAX_BYTES = 480;
const NAME_MAX_BYTES = 120;
/** Successive limits on one string, tried until the JSON it is part of fits. */
const STRING_LIMITS = [760, 660, 560, 480, 400, 320, 240, 200, 160, 120, 90, 60, 30];

/** Whether a row is a tool call, not something the assistant said. */
export function isToolCallRow(message: Pick<SessionMessage, "role" | "toolCall">): boolean {
  return message.role === "assistant" && Boolean(message.toolCall);
}

/** Whether a call was a sub-agent's, not the session's own. */
export function isSubAgentCall(message: Pick<SessionMessage, "meta">): boolean {
  return message.meta?.["sidechain"] === true;
}

/** `value` as JSON with no line break of any kind: JSON leaves these three as they are. */
function oneLineJson(value: JsonValue): string {
  return JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function clipStrings(value: JsonValue, max: number): JsonValue {
  if (typeof value === "string") return clipMiddleToBytes(value, max);
  if (Array.isArray(value)) return value.map((item) => clipStrings(item, max));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipStrings(item as JsonValue, max)]));
}

type ToolInput = NonNullable<ToolDetail["input"]>;

/** An input with its own strings (a path, a command) cut to `own`, and those inside its lists and objects to `nested`. */
function clipInput(input: ToolInput, own: number, nested: number): Array<[string, JsonValue]> {
  return Object.entries(input).map(([key, value]) => [key, clipStrings(value as JsonValue, typeof value === "string" ? own : nested)]);
}

/** Only strings over the limit are cut, so a file body shrinks before the path beside it; strings inside a list shrink before either. */
function inputText(input: ToolInput): string {
  for (const own of STRING_LIMITS) {
    for (const nested of STRING_LIMITS.filter((limit) => limit <= own)) {
      const text = oneLineJson(Object.fromEntries(clipInput(input, own, nested)));
      if (Buffer.byteLength(text) <= INPUT_MAX_BYTES) return text;
    }
  }
  // Too many fields or list items: the short ones (a path, a flag) go first, and the end is cut.
  const shortestFirst = clipInput(input, 160, 30).sort(([, a], [, b]) => JSON.stringify(a).length - JSON.stringify(b).length);
  return clipToBytes(oneLineJson(Object.fromEntries(shortestFirst)), INPUT_MAX_BYTES);
}

/** The start and the end of a result (a command's verdict is often its last line), or the start alone when what is stored lost its end. */
function resultText(detail: ToolDetail): string {
  const output = (detail.output ?? "").trim();
  if (!output) return "";
  const max = detail.isError ? FAILED_RESULT_MAX_BYTES : RESULT_MAX_BYTES;
  const clip = detail.outputChars === undefined ? clipMiddleToBytes : clipToBytes;
  const texts = [max, ...STRING_LIMITS.filter((limit) => limit < max)].map((limit) => oneLineJson(clip(output, limit)));
  return texts.find((text) => Buffer.byteLength(text) <= max) ?? texts.at(-1)!;
}

/** What is stored for the call: the row's own detail, or the whole of it when the row's was cut to a card's size. */
function storedDetail(message: SessionMessage, sessionId: string): ToolDetail | undefined {
  const card = message.meta?.["tool"] as ToolDetail | undefined;
  const whole = card?.full && message.toolId ? getToolDetail(sessionId, message.toolId) : undefined;
  if (!card || !whole) return card;
  const { output, outputChars, ...rest } = card;
  return { ...rest, ...(whole.input ? { input: whole.input } : {}), ...(whole.output === undefined ? { output, outputChars } : { output: whole.output, outputChars: whole.outputChars }) } as ToolDetail;
}

/** The tool's name, with what a reader has to know of the call before its input. */
function callLabel(message: SessionMessage, detail: ToolDetail | undefined): string {
  const notes = [
    isSubAgentCall(message) && "by a sub-agent",
    detail?.isError && "failed",
    // The writer settles a call whose result arrived to "Used <tool>". An engine that reports no detail
    // may not name the call its result is for, so its row says nothing about whether one came.
    detail && message.content.startsWith("Using ") && "no result recorded",
  ];
  return [clipToBytes(message.toolCall ?? "", NAME_MAX_BYTES), ...notes.filter(Boolean)].join(", ");
}

export function toolTranscriptLine(message: SessionMessage, sessionId: string): string {
  const detail = storedDetail(message, sessionId);
  const input = detail?.input ? ` ${inputText(detail.input)}` : "";
  const result = detail ? resultText(detail) : "";
  return `TOOL CALL (${callLabel(message, detail)}):${input}${result ? ` RESULT: ${result}` : ""}`;
}
