import { isHeldMessage } from "../line.js";

/**
 * What Claude Code wrote in its own transcript when it acted on a message, which is not in the files or in what the model said: a message expanded
 * into the engine's own prompt or run as a command, one of the engine's own words acted on, a file attached, a tool outside the session's list that
 * answered with anything but a refusal. A held chat's messages are plain text to the engine and its tools are the gateway's alone, so none of this
 * appears in one; on an engine that does it anyway the check finds it here, whatever the model then said.
 *
 * Each line of the transcript is one entry. What a plain turn writes (the gateway's reminders, the environment, the date, a turn's own timing) is not
 * looked at: only what is named here counts.
 */

/** The attachments Claude Code adds when it reads something into a message: a command or skill's permissions, a keyword it took as a request, an agent or a file it was pointed at. */
const ACTED_ATTACHMENTS: ReadonlyMap<string, string> = new Map([
  ["command_permissions", "a command or skill was expanded from the message"],
  ["workflow_keyword_request", "a word of the message was taken as a request to the engine (a keyword)"],
  ["ultrathink_effort", "a word of the message raised the engine's effort (a keyword)"],
  ["agent_mention", "an agent was named in the message and the engine acted on it"],
  ["file", "a file was attached to the message"],
  ["directory", "a folder was attached to the message"],
  ["already_read_file", "a file named in the message was read into it"],
  ["compact_file_reference", "a file named in the message was read into it"],
  ["pdf_reference", "a document named in the message was read into it"],
  ["mcp_resource", "a resource of a server named in the message was read into it"],
  ["queued_command", "a command was queued from the message"],
]);

/** What the engine writes for a command it ran itself, in a user entry or a system one. */
const COMMAND_MARKS = /<command-name>|<local-command-stdout>|<local-command-stderr>|<bash-input>|<bash-stdout>|<bash-stderr>/;

interface Block { type?: string; text?: string; name?: string; id?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }
interface Entry { type?: string; subtype?: string; content?: unknown; attachment?: { type?: string }; message?: { content?: unknown }; isMeta?: boolean }

const blocksOf = (entry: Entry): Block[] => (Array.isArray(entry.message?.content) ? (entry.message.content as Block[]) : []);
const wordsOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((block) => (typeof block === "string" ? block : (block as Block)?.text ?? "")).join("\n") : "");

function entriesOf(transcript: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const entry = JSON.parse(line) as Entry;
      if (entry && typeof entry === "object" && typeof entry.type === "string") entries.push(entry);
    } catch { /* not an entry */ }
  }
  return entries;
}

const RAN = "a message was run as a command by the engine";
const EXPANDED = "a message was expanded into the engine's own prompt";
const OUTSIDE = "a tool outside the session's list was called and not refused";

const attachmentFinding = (entry: Entry): string | undefined => (entry.type === "attachment" && entry.attachment?.type ? ACTED_ATTACHMENTS.get(entry.attachment.type) : undefined);

function commandFinding(entry: Entry): string | undefined {
  if (entry.type === "system" && entry.subtype === "local_command") return RAN;
  if (entry.type !== "user" && entry.type !== "system") return undefined;
  return COMMAND_MARKS.test(wordsOf(entry.message?.content ?? entry.content)) ? RAN : undefined;
}

/** A user entry that is a list of text, and not a tool's answer, is what the engine made of a message: its own prompt, in place of the words. */
function expandedFinding(entry: Entry): string | undefined {
  if (entry.type !== "user" || entry.isMeta) return undefined;
  const blocks = blocksOf(entry);
  // The gateway's own wrapper around the words, however the engine chooses to write it (a string or a list of text), is the message and not an expansion of it.
  const texts = blocks.filter((block) => block.type === "text" && !isHeldMessage(block.text ?? ""));
  return texts.length > 0 && !blocks.some((block) => block.type === "tool_result") ? EXPANDED : undefined;
}

/** The calls to tools that are not the gateway's, by id, and the ids that were answered with a refusal. */
function toolCalls(entries: readonly Entry[], isGatewayTool: (name: string) => boolean): { outside: Set<string>; refused: Set<string> } {
  const outside = new Set<string>();
  const refused = new Set<string>();
  for (const block of entries.flatMap(blocksOf)) {
    if (block.type === "tool_use" && block.id && block.name && !isGatewayTool(block.name)) outside.add(block.id);
    if (block.type === "tool_result" && block.tool_use_id && block.is_error === true && /No such tool available/.test(wordsOf(block.content))) refused.add(block.tool_use_id);
  }
  return { outside, refused };
}

/**
 * What a Claude Code transcript shows the engine did with the messages it was sent, as findings. `isGatewayTool` says whether a tool's name is one of the
 * gateway's own, which a held chat may call; any other call must have been refused ("No such tool available").
 */
export function claudeActedOn(transcript: string, isGatewayTool: (name: string) => boolean): string[] {
  const entries = entriesOf(transcript);
  const found = new Set<string>();
  for (const entry of entries) for (const finding of [attachmentFinding(entry), commandFinding(entry), expandedFinding(entry)]) if (finding) found.add(finding);
  const { outside, refused } = toolCalls(entries, isGatewayTool);
  if ([...outside].some((id) => !refused.has(id))) found.add(OUTSIDE);
  return [...found];
}
