import { describe, expect, it } from "vitest";
import { grantHookReply } from "../claude-hook.js";
import { DEFAULT_HEAVY_RULES } from "../heavy-defaults.js";

const wrapping = { rules: DEFAULT_HEAVY_RULES, cli: ["/opt/app/bin/hundredfold"] };
const hook = (command: unknown, extra: object = {}) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command, ...extra } });

describe("the Claude hook reply for a heavy command", () => {
  it("replaces the command and keeps the rest of the input", () => {
    expect(grantHookReply(hook("pnpm test", { description: "Run tests", run_in_background: true, timeout: 5000 }), wrapping)).toEqual({
      grantCli: wrapping.cli,
      hookOutput: { hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { command: "/opt/app/bin/hundredfold grant run --auto --shell 'pnpm test'", description: "Run tests", run_in_background: true, timeout: 5000 },
      } },
    });
  });

  it.each([
    ["a command that is not heavy", hook("ls")],
    ["another tool", { ...hook("pnpm test"), tool_name: "Read" }],
    ["another event", { ...hook("pnpm test"), hook_event_name: "PostToolUse" }],
    ["no command", hook(undefined)],
    ["no input", { hook_event_name: "PreToolUse", tool_name: "Bash" }],
  ])("says nothing for %s", (_, payload) => {
    expect(grantHookReply(payload, wrapping)).toBeUndefined();
  });

  it("says nothing where commands are not wrapped", () => {
    expect(grantHookReply(hook("pnpm test"), null)).toBeUndefined();
  });
});
