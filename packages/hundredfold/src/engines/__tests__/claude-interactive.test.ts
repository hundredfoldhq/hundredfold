import { afterEach, describe, it, expect, vi } from "vitest";

// claude-interactive.ts imports node-pty at the top level. node-pty loads its
// native module at import time and that fails on Linux CI runners (looks for
// prebuilds/linux-x64/pty.node under a wrong relative path). TurnResolver is a
// pure-JS class with zero PTY dependency, so mocking the module keeps the test
// focused and CI-portable.
vi.mock("node-pty", () => ({ spawn: vi.fn() }));

import { SUBMIT_ACK_HOOKS, InteractiveClaudeEngine, TurnResolver, buildAttachmentSuffix, buildInteractiveArgs, claudeDisallowedTools, claudeHookToDeltas, neutralizeImagePathsForPaste, pasteAndSubmit, sanitizeAssistantText, shouldSettleStalledTurn, stripSuggestionBlocks } from "../claude-interactive.js";
import { turnSpend } from "../claude-turn-cost.js";
import { costOfUsage } from "../../shared/model-pricing.js";
import { MAIN_AGENT_SENTINEL } from "../sse-pty-proxy.js";
import { buildPromptWithPlatformContext } from "../platform-context.js";
import { createSessionCommGuards, prepareLateralSend } from "../../gateway/session-comm-guards.js";

afterEach(() => {
  vi.useRealTimers();
});


const TOOL_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("picture")]).toString("base64");
const TOOL_IMAGE = { mimeType: "image/png", data: TOOL_PNG };

describe("claudeHookToDeltas", () => {
  it("emits a tool_use for PreToolUse, which the turn dedupes by id against the SSE proxy's", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "call-1",
      tool_input: { command: "printf ok" },
    })).toEqual([{ type: "tool_use", content: "Bash", toolName: "Bash", toolId: "call-1", toolDetail: { input: { command: "printf ok" } } }]);
  });

  it("marks a sub-agent's PreToolUse (it carries agent_id) as a sidechain call", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "call-2",
      agent_id: "agent-1",
      agent_type: "general-purpose",
    })).toEqual([{ type: "tool_use", content: "Bash", toolName: "Bash", toolId: "call-2", sidechain: true }]);
  });

  it("emits nothing for a PreToolUse with no tool id: it could not be deduped", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "printf ok" },
    })).toEqual([]);
  });

  it("carries the picture an MCP screenshot tool returned, and keeps its bytes out of the card's detail", () => {
    const [delta] = claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "mcp__browser__screenshot",
      tool_use_id: "call-shot",
      tool_input: {},
      tool_response: [
        { type: "text", text: "Captured screenshot" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: TOOL_PNG } },
      ],
    });
    expect(delta.toolImages).toEqual([TOOL_IMAGE]);
    expect(delta.toolDetail).toEqual({ output: "Captured screenshot" });
    expect(JSON.stringify(delta.toolDetail)).not.toContain(TOOL_PNG);
  });

  it("carries the picture a Read of an image file returned, with no base64 in the card's output", () => {
    const [delta] = claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "Read",
      tool_use_id: "call-read",
      tool_input: { file_path: "/work/shot.png" },
      tool_response: { type: "image", file: { base64: TOOL_PNG, type: "image/png", originalSize: 20, dimensions: { originalWidth: 1, originalHeight: 1 } } },
    });
    expect(delta.toolImages).toEqual([TOOL_IMAGE]);
    expect(delta.toolDetail).toEqual({ input: { file_path: "/work/shot.png" } });
  });

  it("carries no picture for a call that failed", () => {
    const [delta] = claudeHookToDeltas({
      hook_event_name: "PostToolUseFailure",
      tool_name: "Read",
      tool_use_id: "call-bad",
      error: "File does not exist.",
    });
    expect(delta.toolImages).toBeUndefined();
  });

  it("emits a tool_result for PostToolUse", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
    })).toEqual([{ type: "tool_result", content: "Bash", toolName: "Bash" }]);
  });

  it("correlates a successful MCP receipt with the native Claude tool id", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "mcp__hundredfold__update_work_item",
      tool_use_id: "call-1",
      tool_response: {
        content: [{ type: "text", text: '{"activityReceiptId":"todo:wi_release"}' }],
      },
    })).toEqual([{
      type: "tool_result",
      content: "mcp__hundredfold__update_work_item",
      toolName: "mcp__hundredfold__update_work_item",
      toolId: "call-1",
      activityReceiptId: "todo:wi_release",
      toolDetail: { output: '{"activityReceiptId":"todo:wi_release"}' },
    }]);
  });

  it("carries a background Agent launch's sub-agent id out of its result", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "Agent",
      tool_use_id: "call-agent",
      tool_response: { status: "async_launched", agentId: "agent-9" },
    })).toEqual([{
      type: "tool_result",
      content: "Agent",
      toolName: "Agent",
      toolId: "call-agent",
      agentId: "agent-9",
      toolDetail: { output: '{"status":"async_launched","agentId":"agent-9"}' },
    }]);
  });

  it("carries no sub-agent id for a foreground Agent/Task result", () => {
    expect(claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "Task",
      tool_response: { content: [{ type: "text", text: "done" }] },
    })).toEqual([{ type: "tool_result", content: "Task", toolName: "Task", toolDetail: { output: "done" } }]);
  });

  it("carries no sub-agent id for an Agent launch made inside a sub-agent", () => {
    // A sub-agent's own call carries `agent_id`, so its background launch is that
    // sub-agent's and not the session's — the rule `launchedBackgroundTask` applies.
    expect(claudeHookToDeltas({
      hook_event_name: "PostToolUse",
      tool_name: "Agent",
      tool_use_id: "call-nested",
      agent_id: "agent-inner",
      tool_response: { status: "async_launched", agentId: "agent-9" },
    })).toEqual([{
      type: "tool_result",
      content: "Agent",
      toolName: "Agent",
      toolId: "call-nested",
      toolDetail: { output: '{"status":"async_launched","agentId":"agent-9"}' },
    }]);
  });
});

describe("TurnResolver", () => {
  it("resolves only after BOTH SessionStart and Stop", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    let resolved: any;
    r.promise.then((v) => { resolved = v; });
    r.onHook({ hook_event_name: "Stop", last_assistant_message: "done" });
    await new Promise((res) => setTimeout(res, 5));
    expect(resolved).toBeUndefined(); // Stop alone is not enough
    r.onHook({ hook_event_name: "SessionStart", session_id: "claude-123" });
    await new Promise((res) => setTimeout(res, 5));
    expect(resolved.result).toBe("done");
    expect(resolved.sessionId).toBe("claude-123");
    expect(resolved.numTurns).toBe(1);
  });

  it("settles with an Interrupted error when killed", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    r.onHook({ hook_event_name: "SessionStart", session_id: "c1" });
    r.interrupt("Interrupted: user");
    const v = await r.promise;
    expect(v.error).toMatch(/^Interrupted/);
  });

  it("does not report a new conversation that was cut off before it took a prompt", async () => {
    const r = new TurnResolver({ fallbackSessionId: undefined });
    r.onHook({ hook_event_name: "SessionStart", source: "startup", session_id: "announced" });
    r.interrupt("Interrupted: new message received");
    expect(await r.promise).toMatchObject({ sessionId: "", error: "Interrupted: new message received" });
  });

  it("reports the conversation once a prompt was taken, and a resumed one at once", async () => {
    const fresh = new TurnResolver({ fallbackSessionId: undefined });
    fresh.onHook({ hook_event_name: "SessionStart", source: "startup", session_id: "minted" });
    fresh.onHook({ hook_event_name: "UserPromptSubmit", prompt: "hi", session_id: "minted" });
    fresh.interrupt("Interrupted: new message received");
    expect((await fresh.promise).sessionId).toBe("minted");

    const resumed = new TurnResolver({ fallbackSessionId: "kept" });
    resumed.onHook({ hook_event_name: "SessionStart", source: "resume", session_id: "kept" });
    resumed.interrupt("Interrupted: new message received");
    expect((await resumed.promise).sessionId).toBe("kept");
  });

  it("does not take an earlier process's buffered start for its own, so a refused resume still says why", async () => {
    const r = new TurnResolver({ fallbackSessionId: "gone" });
    expect(r.onHook({ hook_event_name: "SessionStart", source: "startup", session_id: "gone" }, { replayed: true })).toBe("foreign");
    expect(r.started).toBe(false);
    r.processExited({ exitCode: 1, signal: 0 }, "No conversation found with session ID: gone");
    expect((await r.promise).error).toContain("claude did not start");
  });

  it("treats a missing session id as a hard error", async () => {
    const r = new TurnResolver({ fallbackSessionId: undefined });
    r.onHook({ hook_event_name: "SessionStart" }); // no session_id
    r.onHook({ hook_event_name: "Stop", last_assistant_message: "x" });
    const v = await r.promise;
    expect(v.error).toMatch(/session id/i);
  });

  it("with assumeStarted, resolves on Stop alone using fallbackSessionId", async () => {
    const r = new TurnResolver({ fallbackSessionId: "warm-sid", assumeStarted: true });
    r.onHook({ hook_event_name: "Stop", last_assistant_message: "ok" });
    const v = await r.promise;
    expect(v.result).toBe("ok");
    expect(v.sessionId).toBe("warm-sid");
    expect(v.numTurns).toBe(1);
  });

  it("strips leaked thinking blocks from Stop hook assistant text", async () => {
    const r = new TurnResolver({ fallbackSessionId: "warm-sid", assumeStarted: true });
    r.onHook({
      hook_event_name: "Stop",
      last_assistant_message: "<thinking>private reasoning</thinking>\n\nVisible answer.",
    });
    const v = await r.promise;
    expect(v.result).toBe("Visible answer.");
    expect(v.result).not.toContain("private reasoning");
    expect(v.sessionId).toBe("warm-sid");
  });

  it("settles immediately on StopFailure (does not wait for SessionStart) and exposes it", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    r.onHook({ hook_event_name: "StopFailure", error: "rate_limit", error_details: "resets 3pm" });
    const v = await r.promise;
    expect(v.error).toMatch(/rate_limit/);
    expect(v.numTurns).toBe(1);
    expect(r.stopFailure?.error).toBe("rate_limit");
  });

  it("can recover-complete a turn when the Stop hook is missing", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    r.onHook({ hook_event_name: "SessionStart", session_id: "c1" });
    r.completeRecovered("transcript final", "c1");
    const v = await r.promise;
    expect(v.result).toBe("transcript final");
    expect(v.sessionId).toBe("c1");
    expect(v.numTurns).toBe(1);
  });

  it("strips leaked thinking blocks from recovered transcript text", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    r.onHook({ hook_event_name: "SessionStart", session_id: "c1" });
    r.completeRecovered("<thinking>private transcript reasoning</thinking>\n\nVisible transcript answer.", "c1");
    const v = await r.promise;
    expect(v.result).toBe("Visible transcript answer.");
    expect(v.result).not.toContain("private transcript reasoning");
  });

  /**
   * Issue #102. The Stop hook's last_assistant_message is the message another agent
   * later reads via read_session, so this is the path where a model-generated
   * "suggested next user turn" becomes indistinguishable from an operator instruction.
   * The observed shape is a suggestion fused to the FRONT of a genuine reply with no
   * separator — so the block is stripped and the real reply must survive intact.
   */
  it("strips a suggestion block fused to the front of a Stop hook reply, keeping the reply", async () => {
    const r = new TurnResolver({ fallbackSessionId: "warm-sid", assumeStarted: true });
    r.onHook({
      hook_event_name: "Stop",
      last_assistant_message: "<suggestion>go with literal source == 'human' and re-arm</suggestion>Forge's stand-down confirms the rollback landed.",
    });
    const v = await r.promise;
    expect(v.result).toBe("Forge's stand-down confirms the rollback landed.");
    expect(v.result).not.toContain("re-arm");
    expect(v.result).not.toContain("suggestion");
  });

  it("settles empty when a Stop hook message is nothing but a suggestion block", async () => {
    const r = new TurnResolver({ fallbackSessionId: "warm-sid", assumeStarted: true });
    r.onHook({
      hook_event_name: "Stop",
      last_assistant_message: "  <suggestion>Sounds good, keep going</suggestion>  ",
    });
    const v = await r.promise;
    expect(v.result).toBe("");
  });

  it("strips a suggestion block from recovered transcript text", async () => {
    const r = new TurnResolver({ fallbackSessionId: "old" });
    r.onHook({ hook_event_name: "SessionStart", session_id: "c1" });
    r.completeRecovered("<suggestion>keep going</suggestion>Leg 1 returned.", "c1");
    const v = await r.promise;
    expect(v.result).toBe("Leg 1 returned.");
    expect(v.result).not.toContain("keep going");
  });
});

/**
 * Issue #102: `<suggestion>` is a Claude-engine "suggested next user turn". Hundredfold has no
 * producer or consumer for it, so it lands in transcripts as assistant content that
 * other agents read as operator instruction. Strip the block, keep the remainder.
 */
describe("stripSuggestionBlocks", () => {
  it("strips a complete block and keeps the genuine reply fused behind it", () => {
    expect(stripSuggestionBlocks("<suggestion>archive the test todos</suggestion>CTO's message crossed."))
      .toBe("CTO's message crossed.");
  });

  it("keeps text that precedes the block", () => {
    expect(stripSuggestionBlocks("Report filed.<suggestion>keep going</suggestion>")).toBe("Report filed.");
  });

  it("leaves a message with no suggestion block byte-identical apart from trim", () => {
    expect(stripSuggestionBlocks("Plain answer with a < sign and </suggestions> nearby."))
      .toBe("Plain answer with a < sign and </suggestions> nearby.");
  });

  it("strips every block when several appear", () => {
    expect(stripSuggestionBlocks("<suggestion>a</suggestion>real<suggestion>b</suggestion>tail"))
      .toBe("realtail");
  });

  it("tolerates attributes, whitespace and mixed case in the tag", () => {
    expect(stripSuggestionBlocks('<Suggestion type="reply" >keep going< / SUGGESTION >Answer.'))
      .toBe("Answer.");
  });

  /** Edge case from the report: message ends inside an open block. Fail closed. */
  it("strips to end of string for an unterminated block", () => {
    expect(stripSuggestionBlocks("Answer.<suggestion>wrap up and report to Onyx when"))
      .toBe("Answer.");
  });

  /** Edge case from the report: message ends part-way through the opening tag. */
  it("strips a truncated opening tag at end of string", () => {
    expect(stripSuggestionBlocks("Answer.<sugges")).toBe("Answer.");
    expect(stripSuggestionBlocks("Answer.<suggestion")).toBe("Answer.");
  });

  it("returns empty for a standalone block so callers can drop the message", () => {
    expect(stripSuggestionBlocks("<suggestion>Onyx will handle archiving those</suggestion>")).toBe("");
  });
});

describe("sanitizeAssistantText", () => {
  it("strips reasoning and suggestion blocks together", () => {
    expect(sanitizeAssistantText("<thinking>private</thinking><suggestion>keep going</suggestion>Visible answer."))
      .toBe("Visible answer.");
  });
});

describe("buildInteractiveArgs — the quick preset", () => {
  const base = { prompt: "q", settingsPath: "/tmp/s.json", model: "haiku", effortLevel: "low" };

  it("runs with no tools of any kind, a replaced system prompt and no project instructions", () => {
    const args = buildInteractiveArgs({ ...base, quick: true, appendSystemPrompt: "Answer only." });
    expect(args).toEqual([
      "--no-chrome", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--setting-sources", "user",
      "--effort", "low", "--model", "haiku", "--dangerously-skip-permissions", "--disallowedTools", ...claudeDisallowedTools(true),
      "--settings", "/tmp/s.json", "--system-prompt", "Answer only.", "--", "q",
    ]);
  });

  it("leaves every other session's arguments as they were", () => {
    const args = buildInteractiveArgs({ ...base, appendSystemPrompt: "You are the COO." });
    expect(args).toEqual([
      "--chrome", "--effort", "low", "--model", "haiku", "--dangerously-skip-permissions", "--disallowedTools", ...claudeDisallowedTools(true),
      "--settings", "/tmp/s.json", "--append-system-prompt", "You are the COO.", "--", "q",
    ]);
  });
});

describe("buildInteractiveArgs — system prompt + sentinel via CLI flag", () => {
  // Regression guard: the claude CLI ignores the settings-file `appendSystemPrompt`
  // KEY (≥2.1.x), so the persona + MAIN_AGENT_SENTINEL MUST go via the
  // --append-system-prompt FLAG, or the SSE proxy never tees and live streaming dies.
  const flagValue = (args: string[]): string | undefined => {
    const i = args.indexOf("--append-system-prompt");
    return i >= 0 ? args[i + 1] : undefined;
  };
  const trailingPositional = (args: string[]): string | undefined => args[args.indexOf("--") + 1];

  it("emits --append-system-prompt carrying the persona AND the sentinel", () => {
    const args = buildInteractiveArgs({
      prompt: "hi",
      settingsPath: "/tmp/s.json",
      appendSystemPrompt: `You are Hundredfold's COO.\n\n${MAIN_AGENT_SENTINEL}`,
    });
    const v = flagValue(args);
    expect(v).toBeDefined();
    expect(v).toContain("You are Hundredfold's COO.");
    expect(v).toContain(MAIN_AGENT_SENTINEL);
  });

  it("omits the flag when no appendSystemPrompt is given", () => {
    const args = buildInteractiveArgs({ prompt: "hi", settingsPath: "/tmp/s.json" });
    expect(args).not.toContain("--append-system-prompt");
  });

  it("leaves an unchanged positional resume prompt raw", () => {
    const prompt = buildPromptWithPlatformContext({
      prompt: "spawn the child now",
      resumeSessionId: "original-claude-id",
      systemPrompt: [
        "# You are Jimbo",
        "## Current session",
        "- Session ID: duplicated-hundredfold-session",
        "## Current configuration",
        "- Gateway: http://127.0.0.1:7777",
        "## Organization",
        "- Should not be repeated on resume",
      ].join("\n"),
    });
    const args = buildInteractiveArgs({ prompt, settingsPath: "/tmp/s.json", resumeSessionId: "original-claude-id" });
    expect(trailingPositional(args)).toBe("spawn the child now");
  });

  it("can carry an explicit platform context refresh in the positional resume prompt", () => {
    const refresh = "## Hundredfold platform context refresh\n- Active model: opus";
    const prompt = buildPromptWithPlatformContext({
      prompt: "spawn the child now",
      resumeSessionId: "original-claude-id",
      systemPrompt: "# Full system context",
      platformContextRefresh: refresh,
    } as any);
    const args = buildInteractiveArgs({ prompt, settingsPath: "/tmp/s.json", resumeSessionId: "original-claude-id" });
    expect(trailingPositional(args)).toBe(`${refresh}\n\nspawn the child now`);
  });
});

describe("buildInteractiveArgs — Claude Code's own subagents", () => {
  const disallowed = (args: string[]): string[] => {
    const i = args.indexOf("--disallowedTools");
    const rest = args.slice(i + 1);
    return rest.slice(0, rest.findIndex((a) => a.startsWith("--")));
  };

  it("disallows the subagent tool under both of its names, and Workflow, by default", () => {
    const tools = disallowed(buildInteractiveArgs({ prompt: "hi", settingsPath: "/tmp/s.json" }));
    expect(tools).toEqual(["AskUserQuestion", "ExitPlanMode", "Agent", "Task", "Workflow"]);
    expect(disallowed(buildInteractiveArgs({ prompt: "hi", settingsPath: "/tmp/s.json", disableSubagents: true }))).toEqual(tools);
  });

  it("leaves them available when the switch is off", () => {
    expect(disallowed(buildInteractiveArgs({ prompt: "hi", settingsPath: "/tmp/s.json", disableSubagents: false }))).toEqual(["AskUserQuestion", "ExitPlanMode"]);
  });

  it("keeps the list ahead of --settings and the prompt behind --", () => {
    const args = buildInteractiveArgs({ prompt: "- ", settingsPath: "/tmp/s.json", resumeSessionId: "r" });
    expect(args.indexOf("--disallowedTools")).toBeLessThan(args.indexOf("--settings"));
    expect(args.slice(args.indexOf("--") + 1)).toEqual(["- "]);
  });
});

/**
 * A prompt starting with `-` is read by the claude CLI's parser as a flag
 * (`error: unknown option '- '`) and the PTY dies before the turn starts. The
 * prompt therefore trails the whole flag list behind `--`, which is also the only
 * placement that leaves the variadic `--mcp-config` its value.
 */
describe("buildInteractiveArgs — dash-leading prompts", () => {
  it.each(["- ", "-p do the thing", "--json output please", "-"])(
    "passes %j as a positional, not a flag",
    (prompt) => {
      const args = buildInteractiveArgs({
        prompt,
        settingsPath: "/tmp/s.json",
        mcpConfigPath: "/tmp/mcp.json",
        resumeSessionId: "claude-id",
      });
      const separator = args.indexOf("--");
      expect(separator).toBeGreaterThanOrEqual(0);
      expect(args.slice(separator + 1)).toEqual([prompt]);
    },
  );

  it("keeps the variadic --mcp-config and its value ahead of the separator", () => {
    const args = buildInteractiveArgs({
      prompt: "- ",
      settingsPath: "/tmp/s.json",
      mcpConfigPath: "/tmp/mcp.json",
    });
    const separator = args.indexOf("--");
    const configFlag = args.indexOf("--mcp-config");
    expect(configFlag).toBeGreaterThanOrEqual(0);
    expect(args[configFlag + 1]).toBe("/tmp/mcp.json");
    expect(configFlag + 1).toBeLessThan(separator);
  });
});

describe("pasteAndSubmit", () => {
  it("waits for multiline bracketed paste to settle before submitting", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const proc = { write: (data: string) => { writes.push(data); } };
    const text = `Describe this image${buildAttachmentSuffix(["/tmp/image.png"])}`;

    pasteAndSubmit(proc as any, text);

    expect(writes).toEqual([`\x1b[200~${text}\x1b[201~`]);
    vi.advanceTimersByTime(149);
    expect(writes).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(writes).toEqual([`\x1b[200~${text}\x1b[201~`, "\r"]);
  });

  it("stops after one CR when no confirmation is requested", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "hello");
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
  });

  it("re-sends CR until the engine acknowledges the prompt", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const retries: number[] = [];
    let submitted = false;
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => submitted,
      onRetry: (n) => retries.push(n),
      onUnconfirmed: () => { throw new Error("must not give up — the prompt was acknowledged"); },
      intervalMs: 1000,
      attempts: 3,
    });
    vi.advanceTimersByTime(150);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1); // the optimistic CR

    // The swallowed-CR case: nothing acknowledges, so the loop retries.
    vi.advanceTimersByTime(1000);
    expect(retries).toEqual([1]);
    expect(writes.filter((w) => w === "\r")).toHaveLength(2);

    // The CLI finally takes it — retries must stop immediately, and no further CR
    // may be written (an extra CR would submit an empty prompt on the next turn).
    submitted = true;
    vi.advanceTimersByTime(10_000);
    expect(retries).toEqual([1]);
    expect(writes.filter((w) => w === "\r")).toHaveLength(2);
  });

  it("gives up after the retry budget so the turn can be failed instead of hanging", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const gaveUp: number[] = [];
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      onUnconfirmed: (n) => gaveUp.push(n),
      intervalMs: 1000,
      attempts: 3,
    });
    vi.advanceTimersByTime(150 + 3 * 1000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(4); // initial + 3 retries
    expect(gaveUp).toEqual([]);
    vi.advanceTimersByTime(1000); // the sweep after the budget is spent
    expect(gaveUp).toEqual([3]);
    // And it must stop writing — not spin CRs into the PTY forever.
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(4);
  });

  it("cancel() stops the retry loop, so a settled turn cannot type into the next one", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const cancel = pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      onUnconfirmed: () => { throw new Error("cancelled loops must not report"); },
      intervalMs: 1000,
      attempts: 5,
    });
    vi.advanceTimersByTime(150);
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
  });

  it("treats a settled turn as no longer needing submission", () => {
    // run() wires `submitted` to include resolver.isSettled, so an early interrupt
    // stops the retry loop immediately rather than typing into a dead turn.
    vi.useFakeTimers();
    const writes: string[] = [];
    let settled = false;
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => settled, // stands in for `promptSubmitted || resolver.isSettled`
      onUnconfirmed: () => { throw new Error("a settled turn must not be reported unconfirmed"); },
      intervalMs: 1000,
      attempts: 3,
    });
    vi.advanceTimersByTime(150);
    settled = true;
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
  });

  it("does not retry or report while the CLI is busy", () => {
    // Claude Code queues a pasted prompt behind a turn already running and fires
    // no UserPromptSubmit until it dequeues, so a queued prompt looks exactly
    // like a swallowed CR. Spraying CRs at a busy TUI, then declaring a live
    // turn lost, is the failure mode this gate exists to prevent.
    vi.useFakeTimers();
    const writes: string[] = [];
    const retries: number[] = [];
    let busy = true;
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      busy: () => busy,
      onRetry: (n) => retries.push(n),
      onUnconfirmed: () => { throw new Error("must not report while the CLI is busy"); },
      intervalMs: 1000,
      attempts: 2,
    });
    vi.advanceTimersByTime(150);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1); // the optimistic CR

    // Long enough to burn the whole budget if the gate were not honoured.
    vi.advanceTimersByTime(60_000);
    expect(retries).toEqual([]);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);

    // Work finishes without an acknowledgement: now retrying is correct.
    busy = false;
    vi.advanceTimersByTime(1000);
    expect(retries).toEqual([1]);
    expect(writes.filter((w) => w === "\r")).toHaveLength(2);
  });

  it("reports rather than settling, leaving the verdict to the stall backstop", () => {
    // pasteAndSubmit must never decide a turn is dead: it has only the absence of
    // a signal to go on, and that signal is legitimately absent for live work.
    vi.useFakeTimers();
    const writes: string[] = [];
    const reported: number[] = [];
    const cancel = pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      onUnconfirmed: (n) => reported.push(n),
      intervalMs: 1000,
      attempts: 2,
    });
    vi.advanceTimersByTime(150 + 3 * 1000);
    expect(reported).toEqual([2]);
    // Reporting is terminal for the loop — no further CRs, and no side effect
    // beyond the callback.
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(3); // initial + 2 retries
    expect(reported).toEqual([2]);
    cancel();
  });

  it("cancel() before the initial CR suppresses the submit entirely", () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const cancel = pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
    });
    cancel(); // turn died inside the 150ms paste-settle beat
    vi.advanceTimersByTime(60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(0);
  });

  it("abortSubmit blocks the first CR entirely, handing off instead", async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const gaveUp: number[] = [];
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      abortSubmit: async () => true,
      onUnconfirmed: (n) => gaveUp.push(n),
      intervalMs: 1000,
      attempts: 3,
    });
    await vi.advanceTimersByTimeAsync(150 + 60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(0);
    expect(gaveUp).toEqual([0]);
  });

  it("abortSubmit blocks a retry after the first CR went through", async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    const gaveUp: number[] = [];
    let blocked = false;
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      abortSubmit: async () => blocked,
      onUnconfirmed: (n) => gaveUp.push(n),
      intervalMs: 1000,
      attempts: 5,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
    blocked = true;
    await vi.advanceTimersByTimeAsync(1000 + 60_000);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1); // the retry was never written
    expect(gaveUp).toEqual([0]);
  });

  it("an abortSubmit that rejects falls back to the normal path (fail open)", async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => false,
      abortSubmit: async () => { throw new Error("screen gone"); },
      onUnconfirmed: () => { throw new Error("a rejected probe must not report"); },
      intervalMs: 1000,
      attempts: 3,
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
  });

  it("re-checks the acknowledgement after the screen read, so a late ack stops the retry CR", async () => {
    vi.useFakeTimers();
    const writes: string[] = [];
    let submitted = false;
    let release!: () => void;
    let first = true;
    pasteAndSubmit({ write: (d: string) => writes.push(d) } as any, "queued work", {
      submitted: () => submitted,
      abortSubmit: () => {
        if (first) { first = false; return Promise.resolve(false); }
        return new Promise<boolean>((resolve) => { release = () => resolve(false); });
      },
      onUnconfirmed: () => { throw new Error("must not report: the prompt was acknowledged"); },
      intervalMs: 1000,
      attempts: 5,
    });
    await vi.advanceTimersByTimeAsync(150); // the first CR; its probe resolves false
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000); // the retry tick's screen read is now pending
    submitted = true; // UserPromptSubmit lands during the read
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes.filter((w) => w === "\r")).toHaveLength(1);
  });

  it("accepts only hooks that prove THIS prompt is running", () => {
    // What run() feeds the confirmation: any of these arriving means the pasted
    // prompt reached the CLI. SessionStart must NOT count — the idle spawn that
    // warmed this PTY fires it before the paste, so accepting it would confirm a
    // submit that never happened and strand the text in the composer, which is
    // the exact failure this whole path exists to catch.
    for (const hook of ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "StopFailure"]) {
      expect(SUBMIT_ACK_HOOKS.has(hook)).toBe(true);
    }
    expect(SUBMIT_ACK_HOOKS.has("SessionStart")).toBe(false);
    expect(SUBMIT_ACK_HOOKS.has("Notification")).toBe(false);
  });
});

/**
 * Regression guard for the silently-unsubmitted warm-PTY paste.
 *
 * Claude Code's TUI auto-attaches any bracketed-pasted token that resolves to a
 * real image file, entering an async encode during which keypresses — including
 * pasteAndSubmit's submit CR, fired on a fixed 150ms timer — are DISCARDED. Any
 * real screenshot takes longer than 150ms to encode, so the turn hung forever
 * with no error. Verified live: a 5.8MB PNG hangs at 150ms, submits at 400ms,
 * and submits at 150ms once backticked.
 *
 * This asserts on the composed bytes so it needs no live PTY. Newlines are NOT
 * the trigger (a zero-newline prompt with a real image path hangs too), so do
 * not "simplify" this into a newline check.
 */
// A bare absolute image path is what the TUI auto-attaches on.
const BARE_IMAGE_PATH = /(^|[\s(\[])(\/[^\s`'"]+\.(png|jpe?g|gif|webp|bmp|svg))(?=$|[\s)\]])/i;

describe("buildAttachmentSuffix", () => {

  it("never hands the TUI a bare image path", () => {
    const suffix = buildAttachmentSuffix(["/Users/x/.hundredfold/uploads/2026-07-25/s/shot.png"]);
    expect(BARE_IMAGE_PATH.test(suffix)).toBe(false);
    expect(suffix).toBe("\n\nAttached files:\n- `/Users/x/.hundredfold/uploads/2026-07-25/s/shot.png`");
  });

  it("backticks every path when several are attached", () => {
    const suffix = buildAttachmentSuffix(["/tmp/a.png", "/tmp/b.jpeg", "/tmp/notes.txt"]);
    expect(BARE_IMAGE_PATH.test(suffix)).toBe(false);
    expect(suffix).toBe("\n\nAttached files:\n- `/tmp/a.png`\n- `/tmp/b.jpeg`\n- `/tmp/notes.txt`");
  });

  it("keeps the composed warm-PTY payload free of bare image paths end to end", () => {
    const payload = `Describe this${buildAttachmentSuffix(["/tmp/screenshot.png"])}`;
    expect(BARE_IMAGE_PATH.test(payload)).toBe(false);
    // Sanity-check the guard itself: the same payload unbackticked MUST match,
    // otherwise this test would pass vacuously and lock in nothing.
    expect(BARE_IMAGE_PATH.test("Describe this\n\nAttached files:\n- /tmp/screenshot.png")).toBe(true);
  });
});

describe("neutralizeImagePathsForPaste", () => {
  it("wraps a bare absolute image path without changing the path", () => {
    const output = neutralizeImagePathsForPaste("see /tmp/shot.png here");

    expect(output).toBe("see `/tmp/shot.png` here");
    expect(BARE_IMAGE_PATH.test(output)).toBe(false);
  });

  it("is idempotent and leaves an already-backticked path unchanged", () => {
    const alreadyNeutralized = "see `/tmp/shot.png` here";
    expect(neutralizeImagePathsForPaste(alreadyNeutralized)).toBe(alreadyNeutralized);

    const once = neutralizeImagePathsForPaste("see /tmp/shot.png here");
    expect(neutralizeImagePathsForPaste(once)).toBe(once);
  });

  it("leaves non-image paths, prose, quoted paths, and longer tokens byte-identical", () => {
    const inputs = [
      "/tmp/notes.txt",
      "/usr/bin/env",
      "no path in this sentence",
      `quoted "/tmp/shot.png" and '/tmp/other.jpg' paths`,
      "prefix/tmp/shot.png",
    ];

    for (const input of inputs) {
      expect(neutralizeImagePathsForPaste(input)).toBe(input);
    }
  });

  it("neutralizes every path in a relayed body, including code fences and markdown lists", () => {
    const body = [
      "**Live evidence**",
      "```",
      "/tmp/fenced.png",
      "```",
      "",
      "- /tmp/list.webp",
      "- ~/screenshots/home.jpeg",
    ].join("\n");

    const output = neutralizeImagePathsForPaste(body);

    expect(output).toBe([
      "**Live evidence**",
      "```",
      "`/tmp/fenced.png`",
      "```",
      "",
      "- `/tmp/list.webp`",
      "- `~/screenshots/home.jpeg`",
    ].join("\n"));
    expect(BARE_IMAGE_PATH.test(output)).toBe(false);
  });

  it("cleans the composed lateral relay prompt without a vacuous guard", () => {
    const relay = prepareLateralSend({
      caller: {
        id: "child-session",
        engine: "claude",
        source: "workflow",
        status: "idle",
      } as any,
      targetSessionId: "parent-session",
      message: "Screenshot: /tmp/relay.png",
      guards: createSessionCommGuards(() => 0),
    });
    expect(relay.ok).toBe(true);
    if (!relay.ok) throw new Error(relay.error);

    expect(BARE_IMAGE_PATH.test(relay.prompt)).toBe(true);
    expect(BARE_IMAGE_PATH.test(neutralizeImagePathsForPaste(relay.prompt))).toBe(false);
  });

  it("is applied to injected prompts but not human terminal input", () => {
    vi.useFakeTimers();
    const prompt = "inspect /tmp/shot.png here";
    const injectedWrites: string[] = [];
    const injectedHandle = {
      _proc: { write: (data: string) => injectedWrites.push(data) },
    };

    const cancel = (InteractiveClaudeEngine.prototype as any).injectPrompt(
      injectedHandle,
      { prompt, cwd: "/tmp" },
    );

    expect(BARE_IMAGE_PATH.test(injectedWrites.join(""))).toBe(false);
    expect(injectedWrites[0]).toContain("`/tmp/shot.png`");
    cancel?.();

    const stdinWrites: string[] = [];
    const stdinHandle = {
      _proc: { write: (data: string) => stdinWrites.push(data) },
    };
    InteractiveClaudeEngine.prototype.writeStdin.call(
      { lifecycle: { getWarm: () => stdinHandle } } as any,
      "session",
      prompt,
    );

    expect(stdinWrites[0]).toBe(`\x1b[200~${prompt}\x1b[201~`);
    expect(BARE_IMAGE_PATH.test(stdinWrites.join(""))).toBe(true);
    vi.clearAllTimers();
  });

  it("scans a 200KB path-like body without quadratic behavior", () => {
    const input = "/tmp/not-an-image ".repeat(20_000).slice(0, 200 * 1024);
    const startedAt = performance.now();

    expect(neutralizeImagePathsForPaste(input)).toBe(input);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });
});

/**
 * Regression guard for the web-session accounting bug (#89) and, more
 * importantly, for the trap that fixing it exposes.
 *
 * A Claude transcript is CUMULATIVE — it holds every turn of the session. The
 * cost is added to a running total by accumulateSessionCost, so summing the
 * whole file on every turn counts an N-turn session quadratically. Codex
 * already reports a per-run delta; scoping by the turn's start timestamp is
 * what makes the two engines agree.
 */
/** What a whole transcript came to, with no sub-agents. */
const spendOf = (main: string, model: string) =>
  turnSpend({ main, subagents: "", calls: "", clockOffsetMs: 0 }, model, { turnFrom: 0, conversation: "c" }).all;

describe("turnSpend — per-turn scoping", () => {
  const line = (id: string, ts: string, input: number, output: number) =>
    JSON.stringify({
      type: "assistant",
      timestamp: ts,
      message: { id, model: "claude-opus-5", usage: { input_tokens: input, output_tokens: output } },
    });
  const spentSince = (main: string, turnFrom = 0) => turnSpend({ main, subagents: "", calls: "", clockOffsetMs: 0 }, "opus", { turnFrom, conversation: "c" }).all;
  const priced = (inputTokens: number, outputTokens: number) => costOfUsage("claude-opus-5", { inputTokens, outputTokens })!;

  // A two-turn session: turn 1 at 10:00, turn 2 at 10:05.
  const TRANSCRIPT = [
    line("m1", "2026-07-25T10:00:00.000Z", 1000, 100),
    line("m2", "2026-07-25T10:05:00.000Z", 3000, 300),
  ].join("\n");

  const TURN_2_START = Date.parse("2026-07-25T10:04:00.000Z");

  it("sums the whole session when counted from its start", () => {
    expect(spentSince(TRANSCRIPT).turns).toBe(2);
    expect(spentSince(TRANSCRIPT).cost).toBeCloseTo(priced(4000, 400), 10);
  });

  it("counts only the current turn when scoped to its start", () => {
    // Turn 1's 1000/100 must NOT be re-counted into turn 2.
    expect(spentSince(TRANSCRIPT, TURN_2_START)).toEqual({ cost: priced(3000, 300), turns: 1, unpricedTurns: 0 });
  });

  it("does not attribute an untimestamped line to the current turn", () => {
    const withUndated = `${TRANSCRIPT}\n${JSON.stringify({
      type: "assistant",
      message: { id: "m3", usage: { input_tokens: 9999, output_tokens: 9999 } },
    })}`;
    expect(spentSince(withUndated, TURN_2_START)).toEqual(spentSince(TRANSCRIPT, TURN_2_START));
  });

  it("still dedupes the double assistant line that --effort high emits", () => {
    // Same message.id twice (thinking + text) with identical usage.
    const dup = [
      line("m9", "2026-07-25T10:05:00.000Z", 500, 50),
      line("m9", "2026-07-25T10:05:01.000Z", 500, 50),
    ].join("\n");
    expect(spentSince(dup, TURN_2_START)).toEqual({ cost: priced(500, 50), turns: 1, unpricedTurns: 0 });
  });

  it("includes cache reads and writes in the turn cost", () => {
    const transcript = JSON.stringify({
      type: "assistant",
      timestamp: "2026-07-25T10:05:00.000Z",
      message: {
        id: "m-cost",
        usage: {
          input_tokens: 50_000,
          cache_read_input_tokens: 900_000,
          cache_creation_input_tokens: 50_000,
          output_tokens: 10_000,
        },
      },
    });

    expect(spendOf(transcript, "claude-opus-5")).toEqual({
      cost: costOfUsage("claude-opus-5", {
        inputTokens: 50_000,
        cachedInputTokens: 900_000,
        cacheWriteInputTokens: 50_000,
        outputTokens: 10_000,
      }),
      turns: 1,
      unpricedTurns: 0,
    });
    expect(spendOf(transcript, "some-model-nobody-priced")).toEqual({ turns: 1, unpricedTurns: 1 });
  });
});

describe("turnSpend — priced by the model each request ran on", () => {
  const entry = (id: string, model: string, usage: Record<string, unknown>) =>
    JSON.stringify({ type: "assistant", timestamp: "2026-12-15T10:00:00.000Z", message: { id, model, usage } });
  const costOf = (model: string, ...entries: string[]) => spendOf(entries.join("\n"), model);

  it("charges the model the transcript names, not the alias the turn was started with", () => {
    const ran = costOf("opus", entry("m1", "claude-opus-5", { input_tokens: 1_000_000 }));
    expect(ran).toEqual({ cost: 5, turns: 1, unpricedTurns: 0 });
  });

  it("charges one-hour cache writes apart from five-minute ones", () => {
    const ran = costOf("opus", entry("m1", "claude-opus-5-5", {
      cache_creation_input_tokens: 2_000_000,
      cache_creation: { ephemeral_1h_input_tokens: 1_000_000, ephemeral_5m_input_tokens: 1_000_000 },
    }));
    expect(ran.cost).toBe(13);
  });

  it("prices each request's prompt on its own, so a long turn of short Haiku prompts is not a long prompt", () => {
    const short = (id: string) => entry(id, "claude-haiku-5-5", { input_tokens: 80_000 });
    expect(costOf("haiku", short("m1"), short("m2")).cost).toBeCloseTo(0.016, 10);
  });

  it("keeps what is known when only some requests ran on an unpriced model", () => {
    const ran = costOf("opus",
      entry("m1", "claude-opus-5-5", { input_tokens: 1_000_000 }),
      entry("m2", "claude-unreleased-9", { input_tokens: 1_000_000 }));
    expect(ran).toEqual({ cost: 4, turns: 2, unpricedTurns: 1 });
  });

  it("does not call Claude Code's own token-free notice unpriced", () => {
    const ran = costOf("opus", entry("m1", "<synthetic>", { input_tokens: 0, output_tokens: 0 }));
    expect(ran).toEqual({ cost: 0, turns: 1, unpricedTurns: 0 });
  });
});

/**
 * Regression guard for the session stuck at "thinking" forever.
 *
 * Observed 2026-07-25 on session 7e93171a: the turn spawned fresh
 * ("resume: none"), its SessionStart hook never landed, and its Stop hook was
 * lost. Missing-Stop recovery needs a Claude session id to locate the
 * transcript (`resolver.sessionId ?? opts.resumeSessionId`) — on a fresh spawn
 * BOTH are undefined, so the 2s recovery interval could only ever return early.
 * Nothing else settled the turn, so the session stayed "running" for 25+ minutes
 * and the messages queued behind it never dispatched.
 *
 * A sibling session with an engineSessionId recovered normally 17 minutes in,
 * which is exactly why this only bites id-less turns.
 */
describe("shouldSettleStalledTurn", () => {
  const MIN = 60_000;

  it("settles the real stuck turn (25m elapsed, 24m quiet)", () => {
    expect(shouldSettleStalledTurn(25 * MIN, 24 * MIN)).toBe(true);
  });

  it("leaves a long turn alone while it is still streaming", () => {
    // 40m elapsed but output 10s ago — healthy, just slow.
    expect(shouldSettleStalledTurn(40 * MIN, 10_000)).toBe(false);
  });

  it("leaves an early quiet gap alone", () => {
    // Quiet for 6m but only 8m into the turn — recovery has not had its shot.
    expect(shouldSettleStalledTurn(8 * MIN, 6 * MIN)).toBe(false);
  });

  it("requires BOTH bounds, not either", () => {
    expect(shouldSettleStalledTurn(20 * MIN, 1 * MIN)).toBe(false);
    expect(shouldSettleStalledTurn(1 * MIN, 20 * MIN)).toBe(false);
  });

  it("fires only after transcript recovery has had its window", () => {
    // Recovery starts at 5m elapsed / 60s quiet; the backstop must sit well
    // above it so a recoverable turn is never killed in favour of an error.
    expect(shouldSettleStalledTurn(5 * MIN, 60_000)).toBe(false);
    expect(shouldSettleStalledTurn(15 * MIN, 5 * MIN)).toBe(true);
  });

});
