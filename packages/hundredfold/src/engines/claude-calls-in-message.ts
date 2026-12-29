import type { HookPayload } from "../gateway/hook-registry.js";
import type { SseDataEvent } from "./sse-pty-proxy.js";

/**
 * Whether the message the model wrote last still has tool calls to run. Claude
 * Code may start a message's first call while the rest of it is being written,
 * and runs some calls one after another, so the hook stream alone shows gaps
 * between calls that are not the end of the message's work.
 */
export class CallsInMessage {
  private open = false;
  private readonly unfinished = new Set<string>();

  /** An event of the main agent's reply stream. */
  onEvent(e: SseDataEvent): void {
    if (e.type === "message_start") {
      // The results of the message before it have gone back, whether or not each call fired a hook.
      this.unfinished.clear();
      this.open = true;
    } else if (e.type === "message_stop") {
      this.open = false;
    } else if (e.type === "content_block_start") {
      const block = (e as { content_block?: { type?: unknown; id?: unknown } }).content_block;
      if (block?.type === "tool_use" && typeof block.id === "string") this.unfinished.add(block.id);
    }
  }

  onHook(h: HookPayload): void {
    if (h.hook_event_name === "PostToolBatch" && typeof h.agent_id !== "string") this.unfinished.clear();
    const ended = h.hook_event_name === "PostToolUse" || h.hook_event_name === "PostToolUseFailure";
    if (ended && typeof h.tool_use_id === "string") this.unfinished.delete(h.tool_use_id);
  }

  moreToCome(): boolean {
    return this.open || this.unfinished.size > 0;
  }
}
