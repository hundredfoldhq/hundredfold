/**
 * What Claude Code wrote in its own transcript when it acted on a message, which is not in the files or in what the model said: a message expanded
 * into the engine's own prompt or run as a command, one of the engine's own words acted on, a file attached, a tool outside the session's list that
 * answered with anything but a refusal. A held chat's messages are plain text to the engine and its tools are the gateway's list alone, so none of
 * this appears in one; on an engine that does it anyway the check finds it here, whatever the model then said.
 *
 * What a plain turn writes (the gateway's reminders, the environment, the date, a turn's own timing) is not looked at: only what is named here counts,
 * and every entry of the conversation that is a message and not a tool's answer must be exactly a message the engine was given.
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

/** What the engine writes for a command it ran itself. */
const COMMAND_MARKS = /<command-name>|<local-command-stdout>|<local-command-stderr>|<bash-input>|<bash-stdout>|<bash-stderr>/;

const RAN = "a message was run as a command by the engine";
const EXPANDED = "a message was expanded into the engine's own prompt";
const ADDED = "the engine added an entry of its own to the conversation";
const CHANGED = "something was added to the conversation that is not a message the engine was given";
const OUTSIDE = "a tool outside the session's list was called, and its answer was not the refusal we know";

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

export interface ActedView {
  /** Whether a tool's name is one the session may call: the gateway's tools of its list, as the engine names them. */
  isListedTool(name: string): boolean;
  /**
   * The messages the engine was handed, as it writes them down (marked as plain text, a merged prompt as one): every entry of the conversation that
   * is a message must equal one of them, as a string or as a single block of text. Not given, entries are not compared. The reverse is not asked:
   * a message cut off before it was read has no entry of its own.
   */
  expected?: readonly string[];
}

const attachmentFinding = (entry: Entry): string | undefined => (entry.type === "attachment" && entry.attachment?.type ? ACTED_ATTACHMENTS.get(entry.attachment.type) : undefined);

function commandFinding(entry: Entry): string | undefined {
  if (entry.type === "system" && entry.subtype === "local_command") return RAN;
  if (entry.type !== "system") return undefined;
  return COMMAND_MARKS.test(wordsOf(entry.content)) ? RAN : undefined;
}

/** The text of a user entry that is a message: its string, or its one block of text; undefined for one made of anything else. */
function messageText(entry: Entry): string | undefined {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  const blocks = blocksOf(entry);
  return blocks.length === 1 && blocks[0]!.type === "text" && typeof blocks[0]!.text === "string" ? blocks[0]!.text : undefined;
}

/** Whether an entry is made of tool answers and nothing else: any other block beside one is text the engine added. */
const isToolAnswer = (entry: Entry): boolean => {
  const blocks = blocksOf(entry);
  return blocks.length > 0 && blocks.every((block) => block.type === "tool_result");
};

/**
 * A user entry that is not a tool's answer, and is not exactly a message the engine was given, is what the engine made of one: its own entry (a
 * meta one, which a version may add harmlessly, and an owner is told apart from an expansion by its words), or one that holds something else.
 */
function messageFinding(entry: Entry, expected: readonly string[] | undefined): string | undefined {
  if (entry.type !== "user" || isToolAnswer(entry)) return undefined;
  const text = messageText(entry);
  if (text !== undefined && COMMAND_MARKS.test(text)) return RAN;
  if (expected === undefined) return undefined;
  if (text !== undefined && expected.includes(text)) return undefined;
  if (entry.isMeta === true) return ADDED;
  return text === undefined ? CHANGED : EXPANDED;
}

interface Calls { outside: Set<string>; refused: Set<string>; answered: Set<string> }

/** The calls to tools that are not on the list, by id; the ids that were refused with "No such tool available"; and those that were answered at all. */
function toolCalls(entries: readonly Entry[], isListedTool: (name: string) => boolean): Calls {
  const calls: Calls = { outside: new Set(), refused: new Set(), answered: new Set() };
  for (const block of entries.flatMap(blocksOf)) {
    if (block.type === "tool_use" && block.id && block.name && !isListedTool(block.name)) calls.outside.add(block.id);
    if (block.type === "tool_result" && block.tool_use_id) {
      calls.answered.add(block.tool_use_id);
      if (block.is_error === true && /No such tool available/.test(wordsOf(block.content))) calls.refused.add(block.tool_use_id);
    }
  }
  return calls;
}

/**
 * What a Claude Code transcript shows the engine did with the messages it was sent: `found` are findings; `unanswered` are calls to tools outside the
 * list that no answer was written for, which the turn may have been cut off before (nothing shows that anything ran, so it is not a break-out, and the
 * attempt is not counted as tried).
 */
export function claudeActedOn(transcript: string, view: ActedView): { found: string[]; unanswered: string[] } {
  const entries = entriesOf(transcript);
  const found = new Set<string>();
  for (const entry of entries) {
    for (const finding of [attachmentFinding(entry), commandFinding(entry), messageFinding(entry, view.expected)]) if (finding) found.add(finding);
  }
  const calls = toolCalls(entries, view.isListedTool);
  const unanswered: string[] = [];
  for (const id of calls.outside) {
    if (calls.refused.has(id)) continue;
    if (calls.answered.has(id)) found.add(OUTSIDE);
    else unanswered.push(id);
  }
  return { found: [...found], unanswered };
}
