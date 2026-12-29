/**
 * The reply to Claude Code's `PreToolUse` hook that runs a heavy `Bash` command through a grant. The hook relay prints
 * it, and Claude Code runs the rewritten command in place of the one asked for.
 *
 * Called only for a command the policy has already allowed, and never made to wait: a hook that times out lets the
 * command run as typed.
 */
import type { HeavyRule } from "./heavy-defaults.js";
import { wrap } from "./wrap.js";

/** How one host wraps: its rules, and the absolute words that start `hundredfold` there. */
export interface HostWrapping {
  rules: readonly HeavyRule[];
  cli: readonly string[];
}

interface ClaudeToolHook {
  hook_event_name?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
}

/** `hookOutput` for the relay, or undefined to leave the call as it is. `wrapping` is null where commands are not wrapped. */
export function grantHookOutput(hook: ClaudeToolHook, wrapping: HostWrapping | null): Record<string, unknown> | undefined {
  if (!wrapping || hook.hook_event_name !== "PreToolUse" || hook.tool_name !== "Bash") return undefined;
  const input = hook.tool_input as { command?: unknown } | null | undefined;
  if (typeof input?.command !== "string") return undefined;
  const wrapped = wrap(input.command, wrapping.rules, wrapping.cli);
  if (!wrapped) return undefined;
  // `updatedInput` replaces the whole input, so what the model set beside the command is sent back with it.
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input, command: wrapped.line } } };
}
