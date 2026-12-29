import { APP_MESSAGE_KIND } from "../../shared/full-message.js";
import type { SessionMessage } from "../message-row.js";
import { clipToBytes } from "./clip-to-bytes.js";
import { isSubAgentCall, isToolCallRow, toolTranscriptLine } from "./tool-transcript-line.js";

/**
 * The prompt that brings an engine conversation up to date: a transcript of
 * what it has not seen, then the current message. Shared by the things that
 * owe a conversation a catch-up: a session that switched engines (`preflight.ts`)
 * and a thread a fallback chain hop resumes or starts after other targets
 * served turns (`rate-limit-hop-prompt.ts`).
 */

/** How many prior messages a synthesized catch-up transcript carries. */
export const SYNC_TRANSCRIPT_MESSAGES = 20;

/**
 * The budget of a transcript that travels in one command-line argument (a
 * remote session's system prompt shares that argument, argv-limit.ts), so it
 * stays well short of the 128 KiB limit. Each message is clipped first, so a
 * single long one cannot crowd out the rest.
 */
export const TRANSCRIPT_MAX_BYTES = 24_000;
export const TRANSCRIPT_MESSAGE_MAX_BYTES = 4_000;

/**
 * Tool calls are counted apart from messages, so a turn of many calls does not
 * push out what was said. They take the room the messages leave, and at least
 * `TOOL_CALLS_RESERVED_BYTES`: without it a few long messages would leave none.
 * A sub-agent's calls get what the session's own leave.
 */
const TRANSCRIPT_TOOL_CALLS = 20;
const TOOL_CALLS_RESERVED_BYTES = 4_000;

/** Notification kinds that are a message to answer, from another session or an app; any other is the gateway's own notice. */
const RELAYED_KINDS = new Set(["agent-relay", "child-reply", "child-error", APP_MESSAGE_KIND]);

/** A logged message as the engine would have read it: a notification's full text, not its banner. */
export function engineText(message: Pick<SessionMessage, "content" | "meta">): string {
  const full = message.meta?.["fullMessage"];
  return typeof full === "string" && full.trim() ? full : message.content;
}

export function isRelayedMessage(message: Pick<SessionMessage, "role" | "meta">): boolean {
  const kind = message.meta?.["kind"];
  return message.role === "notification" && typeof kind === "string" && RELAYED_KINDS.has(kind);
}

/** Who a relayed message is from, as a transcript line opens: an app's words are never another session's. */
export function relayLabel(message: Pick<SessionMessage, "meta">): string {
  if (message.meta?.["kind"] !== APP_MESSAGE_KIND) return "MESSAGE FROM ANOTHER SESSION";
  return `MESSAGE FROM THE APP ${JSON.stringify(message.meta["fromLabel"] ?? "")}`;
}

/** Whether the transcript keeps a row. */
export function isTranscriptRow(message: SessionMessage): boolean {
  return message.role === "user" || message.role === "assistant" || isRelayedMessage(message);
}

/**
 * One message as a catch-up transcript line, or nothing for a row the
 * transcript leaves out. A message from another session is kept: an agent's
 * briefs, follow-ups and verdicts arrive that way, and a transcript without
 * them reads as if the last request were still the one to answer. The model's
 * thinking is left out: Claude can refuse a prompt that quotes it, as an attempt
 * to extract its reasoning, and the hop would fail with it.
 */
function syncTranscriptLine(message: SessionMessage, sessionId: string): string | undefined {
  if (!isTranscriptRow(message)) return undefined;
  if (isToolCallRow(message)) return toolTranscriptLine(message, sessionId);
  if (isRelayedMessage(message)) return `${relayLabel(message)}: ${clipToBytes(engineText(message), TRANSCRIPT_MESSAGE_MAX_BYTES)}`;
  return `${message.role.toUpperCase()}: ${clipToBytes(message.content, TRANSCRIPT_MESSAGE_MAX_BYTES)}`;
}

/** How much of a long message from another session is looked for in a prompt that clipped it. */
const CLIPPED_MATCH_CHARS = 200;

/**
 * Whether `message` is the one `prompt` answers. The prompt may carry text added
 * around it: after a user message (the board reminder), or framing around a
 * message from another session (its banner and reply hint). A notification is
 * matched as whole lines, so a short earlier message ("ok") is not mistaken for
 * a prompt that merely contains it. A long one the prompt clipped is matched by
 * its opening lines and the session or app it came from.
 */
export function isCurrentMessage(message: SessionMessage, prompt: string): boolean {
  if (message.role === "user") {
    const content = message.content.trim();
    return content !== "" && prompt.trimStart().startsWith(content);
  }
  return isRelayedMessage(message) && isCurrentRelay(message, prompt);
}

/** What a prompt names the sender of a relayed message by: its session, or an app's name. */
function originOf(meta: NonNullable<SessionMessage["meta"]>): unknown {
  return meta["kind"] === APP_MESSAGE_KIND ? meta["fromLabel"] : (meta["childSessionId"] ?? meta["fromSessionId"]);
}

/** Whether `prompt` carries the message from another session `message`, whole or clipped. */
function isCurrentRelay(message: SessionMessage, prompt: string): boolean {
  const text = engineText(message).trim();
  if (text === "") return false;
  const lines = `\n${prompt}\n`;
  if (lines.includes(`\n${text}\n`)) return true;
  if (text.length <= CLIPPED_MATCH_CHARS) return false;
  const origin = originOf(message.meta ?? {});
  return typeof origin === "string" && origin !== "" && prompt.includes(origin) && lines.includes(`\n${text.slice(0, CLIPPED_MATCH_CHARS)}`);
}

/** `messages` without the one `prompt` answers (the newest that matches), which the prompt carries itself. */
export function withoutCurrentMessage(messages: readonly SessionMessage[], prompt: string): SessionMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isCurrentMessage(messages[i]!, prompt)) return [...messages.slice(0, i), ...messages.slice(i + 1)];
  }
  return [...messages];
}

interface TranscriptLine { at: number; line: string }

/** The transcript lines of the newest `max` rows that `wanted` picks and the transcript keeps, newest first. */
function newestLines(messages: readonly SessionMessage[], sessionId: string, max: number, wanted: (message: SessionMessage) => boolean): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (let at = messages.length - 1; at >= 0 && lines.length < max; at--) {
    const line = wanted(messages[at]!) ? syncTranscriptLine(messages[at]!, sessionId) : undefined;
    if (line !== undefined) lines.push({ at, line });
  }
  return lines;
}

/** The leading `lines` that fit in `maxBytes`, and what they take. */
function leadingWithin(lines: readonly TranscriptLine[], maxBytes: number): { lines: TranscriptLine[]; bytes: number } {
  let bytes = 0;
  let kept = 0;
  for (const { line } of lines) {
    const size = Buffer.byteLength(line) + 2;
    if (bytes + size > maxBytes) break;
    bytes += size;
    kept++;
  }
  return { lines: lines.slice(0, kept), bytes };
}

/**
 * The newest transcript lines of a session's `messages`, oldest first: at most
 * `maxLines` messages and `TRANSCRIPT_TOOL_CALLS` tool calls,
 * `TRANSCRIPT_MAX_BYTES` together, the oldest of each dropped first.
 */
export function syncTranscriptLines(messages: readonly SessionMessage[], sessionId: string, maxLines = SYNC_TRANSCRIPT_MESSAGES): string[] {
  const own = newestLines(messages, sessionId, TRANSCRIPT_TOOL_CALLS, (message) => isToolCallRow(message) && !isSubAgentCall(message));
  const subAgents = newestLines(messages, sessionId, TRANSCRIPT_TOOL_CALLS - own.length, (message) => isToolCallRow(message) && isSubAgentCall(message));
  const calls = [...own, ...subAgents];
  const reserved = leadingWithin(calls, TOOL_CALLS_RESERVED_BYTES).bytes;
  const said = leadingWithin(newestLines(messages, sessionId, maxLines, (message) => !isToolCallRow(message)), TRANSCRIPT_MAX_BYTES - reserved);
  const done = leadingWithin(calls, TRANSCRIPT_MAX_BYTES - said.bytes);
  return [...said.lines, ...done.lines].sort((a, b) => a.at - b.at).map(({ line }) => line);
}

/** The transcript of a session's `messages`, within the budget of `syncTranscriptLines`. */
export function syncTranscript(messages: readonly SessionMessage[], sessionId: string, maxLines = SYNC_TRANSCRIPT_MESSAGES): string {
  return syncTranscriptLines(messages, sessionId, maxLines).join("\n\n");
}

/** The current message as the prompt's last section; nothing for a blank prompt. */
export function currentMessageSection(prompt: string): string {
  return prompt.trim() ? `CURRENT MESSAGE:\n${prompt}` : "";
}

/** The intro, the transcript of `earlier` and the current message, in that order. `earlier` leaves out the message `prompt` answers. */
export function catchUpPrompt(opts: { sessionId: string; earlier: readonly SessionMessage[]; prompt: string; intro: string }): string {
  return [opts.intro, syncTranscript(opts.earlier, opts.sessionId), currentMessageSection(opts.prompt)].filter(Boolean).join("\n\n");
}

/**
 * `recentMessages` is what the conversation has not seen, oldest first; `prompt`
 * is the message to answer. The prompt is not repeated when the newest message
 * already is it.
 */
export function syncTranscriptPrompt(opts: { sessionId: string; recentMessages: readonly SessionMessage[]; prompt: string; intro: string }): string {
  const { sessionId, recentMessages, prompt, intro } = opts;
  const latest = recentMessages.at(-1);
  const promptAlreadyInTranscript = latest?.content === prompt
    && (latest.role === "user" || latest.role === "assistant");
  if (promptAlreadyInTranscript) return [intro, syncTranscript(recentMessages, sessionId)].filter(Boolean).join("\n\n");
  return catchUpPrompt({ sessionId, earlier: withoutCurrentMessage(recentMessages, prompt), prompt, intro });
}
