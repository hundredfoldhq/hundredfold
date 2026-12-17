import { describe, expect, it } from "vitest";
import { buildSessionSettings, HOLD_HOOK_TIMEOUT_S } from "../../../shared/claude-settings.js";
import { confinedClaudePermissions } from "../../../board-walk/confined-permissions.js";
import type { Employee } from "../../../shared/types.js";
import { heldEmployee } from "../employee.js";
import { HELD_CLAUDE_ENV, HELD_CLAUDE_FLAGS, HELD_OPENCODE_FLAGS, isHeldEngine } from "../flags.js";
import { heldSystemPrompt } from "../context.js";
import { claudeToolNames, opencodeToolNames } from "../tools.js";

const base = { sessionId: "s1", relayScript: "/relay.mjs" };

describe("a held Claude Code session's settings", () => {
  it("denies the engine's own tools by name, states the startup warning is answered, and carries none of the operator's hooks", () => {
    const settings = buildSessionSettings({ ...base, held: true, carry: { skipDangerousModePermissionPrompt: false, preToolUse: [{ hooks: [{ type: "command", command: "operator-hook" }] }] } });
    expect(settings.permissions).toEqual(confinedClaudePermissions());
    expect(settings.skipDangerousModePermissionPrompt).toBe(true);
    expect(JSON.stringify(settings.hooks.PreToolUse)).not.toContain("operator-hook");
  });

  it("waits on a hook that refuses the message, with a limit of its own", () => {
    const hook = buildSessionSettings({ ...base, held: true }).hooks.UserPromptSubmit[0]!.hooks[0]!;
    expect(hook.command).toMatch(/--hold$/);
    expect(hook.timeout).toBe(HOLD_HOOK_TIMEOUT_S);
    expect(HOLD_HOOK_TIMEOUT_S).toBeLessThan(30);
  });

  it("leaves an ordinary session's settings as they were", () => {
    const settings = buildSessionSettings({ ...base, carry: { skipDangerousModePermissionPrompt: false, preToolUse: [{ hooks: [{ type: "command", command: "operator-hook" }] }] } });
    expect(settings.permissions).toBeUndefined();
    expect(settings.skipDangerousModePermissionPrompt).toBe(false);
    expect(settings.hooks.UserPromptSubmit[0]!.hooks[0]).toEqual({ type: "command", command: "node '/relay.mjs' 's1'" });
    expect(JSON.stringify(settings.hooks.PreToolUse)).toContain("operator-hook");
  });
});

describe("whom a held session's turn runs as", () => {
  const written: Employee = {
    name: "helper", displayName: "Helper", department: "personal", rank: "employee", engine: "claude", persona: "You help.",
    remoteHost: "elsewhere", remoteUser: "someone", remoteCwd: "/x", mcp: ["other"], hundredfoldMcp: true, cliFlags: ["--other-flag"], effortLevel: "high", closeTodos: true, claudeConfigDir: "/profile",
  };

  it("keeps the employee's name, display name and persona, and the session's engine and model, and nothing else of the file", () => {
    const employee = heldEmployee({ engine: "claude", model: "haiku" }, written, { toolset: "held-chat" });
    expect(employee).toMatchObject({ name: "helper", displayName: "Helper", persona: "You help.", engine: "claude", model: "haiku", mcp: false, hundredfoldMcp: false, toolset: "held-chat" });
    for (const field of ["remoteHost", "remoteUser", "remoteCwd", "effortLevel", "closeTodos", "claudeConfigDir"]) expect(employee).not.toHaveProperty(field);
    expect(employee.cliFlags).toEqual([...HELD_CLAUDE_FLAGS]);
  });

  it("is given the held agent, and not the employee's flags, on opencode", () => {
    const employee = heldEmployee({ engine: "opencode", model: "mock/m1" }, { ...written, engine: "opencode" }, { toolset: "held-chat" });
    expect(employee.cliFlags).toEqual([...HELD_OPENCODE_FLAGS]);
  });

  it("holds Claude Code to no browser, no tools of its own, only the gateway's server, no settings read and no commands", () => {
    expect(HELD_CLAUDE_FLAGS).toEqual(expect.arrayContaining(["--no-chrome", "--tools", "", "--strict-mcp-config", "--setting-sources", "--disable-slash-commands"]));
    expect(HELD_CLAUDE_ENV).toMatchObject({ ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1" });
  });

  it("can be held on Claude Code and opencode only", () => {
    expect(isHeldEngine("claude")).toBe(true);
    expect(isHeldEngine("opencode")).toBe(true);
    for (const other of ["codex", "pi", "grok", "hermes", "mock", "antigravity", "musecode", ""]) expect(isHeldEngine(other)).toBe(false);
  });

  it("tells its employee what it is and what it has, and nothing of the company's", () => {
    const prompt = heldSystemPrompt(written, ["held_check"]);
    expect(prompt).toContain("Helper");
    expect(prompt).toContain("held_check");
    expect(prompt).toContain("You help.");
    expect(prompt).not.toMatch(/roster|skills|notes|COO/i);
  });

  it("names the tools as each engine does", () => {
    expect(claudeToolNames(["a", "b"], "srv")).toEqual(["mcp__srv__a", "mcp__srv__b"]);
    expect(opencodeToolNames(["a", "b"], "srv")).toEqual(["srv_a", "srv_b"]);
  });
});
