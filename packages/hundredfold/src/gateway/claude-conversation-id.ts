import type { HookPayload } from "./hook-registry.js";

/** Hooks of a turn at work. Each proves a prompt was taken, whether or not its own hook arrived. */
const TURN_AT_WORK = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure", "StopFailure"]);

/** A conversation a hook proves can be resumed. */
export interface ProvenConversation {
  id: string;
  /** Proof for a session that has none filed, whose turn is running; it never replaces an id. A tool's hook can come late, from a process already ended. */
  backup?: true;
}

/**
 * The conversation a Claude Code hook proves can be resumed, or undefined when it proves none.
 *
 * Claude Code names a new conversation in `SessionStart{source:"startup"}`, but writes its transcript only when it takes
 * the first prompt (measured on 2.1.355: nothing on disk up to `UserPromptSubmit`, the file about 90 ms after it). A
 * process ended in between leaves an id with nothing behind it, which `claude --resume` refuses with "No conversation
 * found": filed then, a message that interrupts a chat's first turn made the next one lose a conversation that never
 * was. So a startup's id waits for the prompt.
 *
 * The relay posts each hook once, so the prompt's can be lost. `Stop` ends a turn that ran to its end; a turn that is
 * stopped has none, and there the hooks of its tools stand in, or its whole conversation would be left behind.
 *
 * Any other source is filed at once: a resume or a compaction has a transcript already, and after a `/clear` the id it
 * replaces must not be resumed again.
 */
export function resumableConversationId(hook: HookPayload): ProvenConversation | undefined {
  const id = typeof hook.session_id === "string" ? hook.session_id : "";
  if (!id) return undefined;
  const event = hook.hook_event_name;
  if (event === "UserPromptSubmit" || event === "Stop") return { id };
  if (event === "SessionStart") return hook.source === "startup" ? undefined : { id };
  // A sub-agent's hooks carry an agent_id, and are left to the turn that started it.
  return TURN_AT_WORK.has(event) && typeof hook.agent_id !== "string" ? { id, backup: true } : undefined;
}
