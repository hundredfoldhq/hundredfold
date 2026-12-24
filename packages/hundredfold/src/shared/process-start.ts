/** The last thing a PTY printed, as one plain line: escape sequences and
 *  control characters removed, whitespace collapsed, at most `max` characters
 *  from the end. */
export function plainOutputTail(output: string, max = 300): string {
  const plain = output
    // CSI and OSC sequences (colours, cursor moves, titles), then any other escape.
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g, " ")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length <= max ? plain : `…${plain.slice(-max)}`;
}

/**
 * Why a turn failed when its PTY's process went away before the engine reported
 * that its session had started — so it never ran the turn at all.
 *
 * Deliberately NOT prefixed `Interrupted`: nobody stopped this turn, the
 * process could not start (an `execvp` refusal such as "Argument list too
 * long" or "No such file or directory", an unknown CLI flag, a crash on boot).
 * Read as an interruption, `wasQuietlyPreempted` (sessions/turn/runner.ts)
 * would settle it silently and drop the reason. node-pty forks before it execs, so a refused exec never
 * throws at spawn: the child prints the reason into the PTY and exits 1, which
 * is why the process's own last output is carried here.
 */
export function processStartFailure(engine: string, exit?: { exitCode?: number | null; signal?: number | null }, output?: string, tailChars?: number): string {
  const said = output ? plainOutputTail(output, tailChars) : "";
  return `${engine} did not start: its process exited (code ${exit?.exitCode ?? "unknown"}, signal ${exit?.signal ?? "unknown"}) `
    + `before its session began${said ? `. Its last output: ${said}` : ", with no output"}`;
}

/** Whether an engine error is a {@link processStartFailure}. */
export function isProcessStartFailure(error: string): boolean {
  return /^\S+ did not start: its process exited\b/.test(error);
}

/**
 * The session Claude Code refused to resume because its daemon still holds it
 * as a background session, or undefined when `error` says anything else.
 *
 * Claude Code prints "<title, or "That session"> is running in the background
 * (<short id>). [<what became of the prompt>] Run `claude attach <id>` to open
 * it, or `claude stop <id>` first to resume it here. Add --fork-session to
 * branch off a copy instead." and exits 1 before the session starts, so it
 * arrives as a {@link processStartFailure} carrying that text. The id is the
 * short prefix of the one that was resumed, which is what `claude stop` takes.
 *
 * Keyed on the two stable phrases, not on the subject (a session's own title,
 * up to 60 characters) or on the text between them. A host that cannot name the
 * job prints "Run `claude agents` to find it" with no id: undefined, since
 * there is nothing to stop by.
 */
export function backgroundHeldSessionId(error: string | undefined): string | undefined {
  if (!error || !isProcessStartFailure(error)) return undefined;
  const found = /is running in the background \(([0-9a-f][0-9a-f-]{5,35})\)|claude stop ([0-9a-f][0-9a-f-]{5,35})`? first to resume it here/i.exec(error);
  return found?.[1] ?? found?.[2];
}

/**
 * Whether Claude Code says the prompt it was started with reached the background
 * session it refused to resume: "Your prompt was saved and will be sent to it
 * when you next restart it", "Your prompt was sent to it, but it could not be
 * opened here", "Your prompt may not have reached it". Starting the session
 * again with the same prompt could then deliver it twice, so neither the engine
 * nor the turn runner runs such a turn again. The other outcomes ("Your prompt
 * was not sent to it", "It could not be opened here") mean it did not arrive.
 */
export function backgroundSessionMayHoldPrompt(error: string | undefined): boolean {
  return !!error && /your prompt (?:was saved and will be sent|may not have reached|was sent to it)/i.test(error);
}

/** What each CLI prints when the conversation `id` it was asked to resume is gone. */
function missingConversation(id: string): RegExp[] {
  const quoted = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const end = "(?![\\w-])";
  return [
    // Claude Code: "No conversation found with session ID: <id>"
    new RegExp(`no conversation found with session id:?\\s*${quoted}${end}`, "i"),
    // codex's TUI (`codex resume <id>`, codex-rs/tui/src/lib.rs):
    // "No saved session found with ID <id>. Run `codex resume` without an ID ..."
    new RegExp(`no saved session found with id\\s+${quoted}${end}`, "i"),
  ];
}

/**
 * Whether CLI output says the conversation it was asked to resume, `id`, no
 * longer exists. The id must be in the sentence: what is cleared on a match is
 * that conversation, and a resumed TUI can replay earlier messages, phrase and
 * all, before it dies. grok has no verified wording, so it is never matched.
 */
export function isMissingConversationOutput(text: string, id: string | undefined): boolean {
  if (!id) return false;
  return missingConversation(id).some((pattern) => pattern.test(text));
}

/**
 * The engine's own sentence saying conversation `id` is gone, for the chat and the log to quote: that sentence alone,
 * never the rest of the output, which can name hosts and paths. Undefined when `error` has no such sentence (an adapter
 * that reports it in a typed answer).
 */
export function missingConversationReport(error: string, id: string | undefined): string | undefined {
  if (!id) return undefined;
  for (const pattern of missingConversation(id)) {
    const said = pattern.exec(error)?.[0];
    if (said) return said.replace(/\s+/g, " ");
  }
  return undefined;
}

/**
 * The failure an adapter reports when the conversation it was asked to resume is
 * gone, for an engine that says so in a typed answer rather than in CLI output
 * (Muse Code's `sessionNotFound`). The wording is the adapter's own, so
 * {@link isLostConversationFailure} matches it exactly, and nothing a model or a
 * tool printed can be mistaken for it.
 */
export function lostConversationFailure(engine: string, id: string): string {
  return `${engine} has no conversation ${id} to resume`;
}

/** Whether `error` is {@link lostConversationFailure} for the conversation `id`. */
export function isLostConversationFailure(error: string, id: string | undefined): boolean {
  if (!id) return false;
  return /^\S+ has no conversation (\S+) to resume$/.exec(error)?.[1] === id;
}

/**
 * The failure an adapter reports when the engine will not resume conversation
 * `id` because it was started while signed in to another account (Claude Code's
 * "This session belongs to another account"). The conversation still exists,
 * but only under that account: carrying it over would share its history with
 * the account signed in now, which is not the gateway's decision to make. So it
 * is treated as a conversation this session can no longer resume.
 */
export function conversationOnAnotherAccountFailure(engine: string, id: string): string {
  return `${engine} conversation ${id} belongs to another account`;
}

/** Whether `error` is {@link conversationOnAnotherAccountFailure} for the conversation `id`. */
export function isConversationOnAnotherAccount(error: string, id: string | undefined): boolean {
  if (!id) return false;
  return /^\S+ conversation (\S+) belongs to another account$/.exec(error)?.[1] === id;
}

/** Whether `error` says the conversation `id` cannot be resumed, in any of the ways an engine reports it. */
export function isLostConversationError(error: string, id: string | undefined): boolean {
  return isLostConversationFailure(error, id)
    || isConversationOnAnotherAccount(error, id)
    || (isProcessStartFailure(error) && isMissingConversationOutput(error, id));
}
