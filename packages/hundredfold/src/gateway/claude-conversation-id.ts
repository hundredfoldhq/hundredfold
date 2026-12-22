import type { HookPayload } from "./hook-registry.js";

/**
 * The conversation id a Claude Code hook proves can be resumed, or undefined when it proves none.
 *
 * Claude Code names a new conversation in `SessionStart{source:"startup"}`, but writes its transcript only when it takes
 * the first prompt (measured on 2.1.355: nothing on disk up to `UserPromptSubmit`, the file about 90 ms after it). A
 * process ended in between leaves an id with nothing behind it, which `claude --resume` refuses with "No conversation
 * found": filed then, a message that interrupts a chat's first turn made the next one lose a conversation that never
 * was. So a startup's id waits for the prompt. `Stop` is the backup for a prompt hook that was lost.
 *
 * Any other source is filed at once: a resume or a compaction has a transcript already, and after a `/clear` the id it
 * replaces must not be resumed again.
 */
export function resumableConversationId(hook: HookPayload): string | undefined {
  const id = typeof hook.session_id === "string" ? hook.session_id : "";
  if (!id) return undefined;
  switch (hook.hook_event_name) {
    case "UserPromptSubmit":
    case "Stop":
      return id;
    case "SessionStart":
      return hook.source === "startup" ? undefined : id;
    default:
      return undefined;
  }
}
