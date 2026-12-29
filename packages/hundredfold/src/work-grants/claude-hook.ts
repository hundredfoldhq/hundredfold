/**
 * The reply to Claude Code's `PreToolUse` hook that runs a heavy `Bash` command through a grant. The hook relay prints
 * it, and Claude Code runs the rewritten command in place of the one asked for.
 *
 * Called only for a command the policy has already allowed, and never made to wait: a hook that times out lets the
 * command run as typed.
 */
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { RemoteTarget } from "../shared/types.js";
import type { HeavyRule } from "./heavy-defaults.js";
import { sessionGrants } from "./session-launch.js";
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

/** What the relay is sent for a rewritten call. */
export interface GrantHookReply {
  /** Printed for Claude Code, which acts on it. */
  hookOutput: Record<string, unknown>;
  /** What starts `hundredfold` in the rewritten line. The relay, which runs on that machine, drops the rewrite where one of them is gone. */
  grantCli: readonly string[];
}

/** The reply for the relay, or undefined to leave the call as it is. `wrapping` is null where commands are not wrapped. */
export function grantHookReply(hook: ClaudeToolHook, wrapping: HostWrapping | null): GrantHookReply | undefined {
  if (!wrapping || hook.hook_event_name !== "PreToolUse" || hook.tool_name !== "Bash") return undefined;
  const input = hook.tool_input as { command?: unknown } | null | undefined;
  if (typeof input?.command !== "string") return undefined;
  const wrapped = wrap(input.command, wrapping.rules, wrapping.cli);
  if (!wrapped) return undefined;
  // `updatedInput` replaces the whole input, so what the model set beside the command is sent back with it.
  const hookOutput = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input, command: wrapped.line } } };
  return { hookOutput, grantCli: wrapping.cli };
}

/** What the running Claude engine knows of who answers a session's safety prompts. */
export interface PromptAnswering {
  readonly autoApproveSafetyPrompts: boolean;
  hasOpenTypedTurn(sessionId: string): boolean;
}

/** The session a hook came from. */
export interface HookSession {
  id: string;
  /** Confined to what it was given. */
  held: boolean;
  engine: PromptAnswering | undefined;
}

/**
 * Claude asks about some removals even in bypass mode, and would not see one inside a wrapped line. A person answers
 * where the setting leaves it to them, and in a turn they typed into the terminal.
 */
const personAnswers = ({ id, engine }: HookSession): boolean =>
  engine !== undefined && (!engine.autoApproveSafetyPrompts || engine.hasOpenTypedTurn(id));

/**
 * {@link grantHookReply} with what the gateway says of the host the session's employee runs on. A held session is
 * not wrapped, nor is one whose safety prompts a person answers.
 */
export function sessionHookReply(hook: ClaudeToolHook, employee: RemoteTarget | undefined, session: HookSession): GrantHookReply | undefined {
  if (session.held || hook.hook_event_name !== "PreToolUse" || personAnswers(session)) return undefined;
  const host = isRemoteTarget(employee) ? sshDestination(employee) : undefined;
  return grantHookReply(hook, sessionGrants(host)?.wrap ?? null);
}
