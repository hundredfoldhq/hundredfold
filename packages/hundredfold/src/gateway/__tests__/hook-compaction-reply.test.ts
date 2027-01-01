import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApiRequest, type ApiContext } from "../api.js";
import { HookRegistry } from "../hook-registry.js";
import { wireHeader, hookSessionIdKey } from "../../shared/wire-names.js";
import { BOARD_REMINDER_LABEL } from "../../sessions/turn/board-reminder.js";
import { rememberCompactionReminder, resetCompactionRemindersForTests } from "../../sessions/turn/compaction-reminder.js";
import type { HostWrapping } from "../../work-grants/claude-hook.js";
import { DEFAULT_HEAVY_RULES } from "../../work-grants/heavy-defaults.js";
import { sessionGrants, setSessionGrantsReader } from "../../work-grants/session-launch.js";
import { InteractiveClaudeEngine } from "../../engines/claude-interactive.js";

const memoryAfterCompaction = vi.hoisted(() => vi.fn<(config: unknown, sessionId: string) => string | undefined>());
vi.mock("../../memory/told.js", async (original) => ({ ...await original<object>(), memoryAfterCompaction }));
vi.mock("../../shared/logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const SECRET = "relay-secret";
const SESSION = "session-under-test";

function post(hook: Record<string, unknown>): IncomingMessage {
  const req = Readable.from([Buffer.from(JSON.stringify({ [hookSessionIdKey()]: SESSION, hook }))]) as IncomingMessage;
  req.method = "POST";
  req.url = "/api/internal/hook";
  req.headers = { host: "127.0.0.1:7799", [wireHeader("hook-secret")]: SECRET };
  (req as any).socket = { remoteAddress: "127.0.0.1" };
  return req;
}

/** A running Claude engine that hears the hooks, and what the config file says of its safety prompts by now. */
function claude(autoApproveSafetyPrompts: boolean, file?: boolean) {
  const registry = new HookRegistry();
  const lifecycle = { onRelease: () => {}, getWarm: () => ({}) } as never;
  return { registry, file, engine: new InteractiveClaudeEngine(lifecycle, registry, { autoApproveSafetyPrompts }) };
}

async function relay(hook: Record<string, unknown>, running?: ReturnType<typeof claude>): Promise<{ status: number; body: any }> {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    setHeader() { return this; },
    writeHead(s: number) { status = s; return this; },
    end(buf?: Buffer | string) { if (buf) chunks.push(Buffer.from(buf)); return this; },
  } as unknown as ServerResponse;
  const registry = running?.registry ?? new HookRegistry();
  const context = {
    hookRegistry: registry, hookSecret: SECRET,
    getConfig: () => ({ gateway: { host: "127.0.0.1" }, engines: { default: "claude", claude: { autoApproveSafetyPrompts: running?.file } } }),
    interactiveClaudeEngine: running?.engine,
    connectors: new Map(), startTime: Date.now(),
  } as unknown as ApiContext;
  await handleApiRequest(post(hook), res, context);
  if (!running) registry.dispose();
  return { status, body: JSON.parse(Buffer.concat(chunks).toString("utf-8")) };
}

beforeEach(() => {
  resetCompactionRemindersForTests();
  memoryAfterCompaction.mockReset();
});

describe("POST /api/internal/hook after a compaction", () => {
  it("answers the SessionStart that follows a compaction with the reminder for the relay to print", async () => {
    rememberCompactionReminder(SESSION, "Board: one.");
    const reply = await relay({ hook_event_name: "SessionStart", source: "compact", session_id: "engine-1" });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      message: "ok",
      hookOutput: { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `${BOARD_REMINDER_LABEL} Board: one.` } },
    });
  });

  it.each([
    ["a fresh start", { hook_event_name: "SessionStart", source: "startup" }],
    ["a resume", { hook_event_name: "SessionStart", source: "resume" }],
    ["a Stop", { hook_event_name: "Stop" }],
    ["a PostCompact", { hook_event_name: "PostCompact", trigger: "auto" }],
  ])("answers %s with nothing to print", async (_name, hook) => {
    rememberCompactionReminder(SESSION, "Board: one.");
    const reply = await relay(hook);
    expect(reply.body).toEqual({ message: "ok" });
  });

  it("adds what applies to the session's memory", async () => {
    memoryAfterCompaction.mockReturnValue("[Memory changed] You now write to Support.");
    const reply = await relay({ hook_event_name: "SessionStart", source: "compact" });
    expect(reply.body.hookOutput.hookSpecificOutput.additionalContext).toBe("[Memory changed] You now write to Support.");
    expect(memoryAfterCompaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ engines: expect.objectContaining({ default: "claude" }) }), SESSION);
  });

  it("answers a compaction in a session with no reminder with nothing to print", async () => {
    const reply = await relay({ hook_event_name: "SessionStart", source: "compact" });
    expect(reply.body).toEqual({ message: "ok" });
  });
});

describe("POST /api/internal/hook before a shell command, with work grants", () => {
  const call = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "pnpm test", description: "tests" } };
  afterEach(() => setSessionGrantsReader(null));

  const wraps = (wrap: HostWrapping | null) =>
    setSessionGrantsReader((host) => (host === "local" ? { gateway: "0a1b2c3d", backend: "command", wrap } : null));

  it("prints nothing while the gateway has said nothing of any host", async () => {
    expect((await relay(call)).body).toEqual({ message: "ok" });
  });

  it("answers a heavy command with the line that runs it through a grant, the rest of the input kept", async () => {
    wraps({ rules: DEFAULT_HEAVY_RULES, cli: ["/usr/bin/node", "/opt/app/bin/hundredfold.js"] });
    expect((await relay(call)).body.hookOutput.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput: { command: "/usr/bin/node /opt/app/bin/hundredfold.js grant run --auto --shell 'pnpm test'", description: "tests" },
    });
  });

  it("rewrites nothing while the running engine leaves safety prompts to a person, whatever the file says by now", async () => {
    wraps({ rules: DEFAULT_HEAVY_RULES, cli: ["hundredfold"] });
    expect((await relay(call, claude(false, true))).body).toEqual({ message: "ok" });
    expect((await relay(call, claude(true, false))).body.hookOutput).toBeDefined();
    // Only Claude is left alone: what the host's other engines are told keeps its rules.
    expect(sessionGrants()?.wrap).not.toBeNull();
  });

  it("leaves a turn typed into the terminal alone, and wraps again once it has ended", async () => {
    wraps({ rules: DEFAULT_HEAVY_RULES, cli: ["hundredfold"] });
    const running = claude(true);
    expect((await relay(call, running)).body.hookOutput).toBeDefined();
    // A prompt no gateway turn owns was typed by a person, who answers what Claude asks in it.
    await relay({ hook_event_name: "UserPromptSubmit", prompt: "typed" }, running);
    expect((await relay(call, running)).body).toEqual({ message: "ok" });
    await relay({ hook_event_name: "Stop" }, running);
    expect((await relay(call, running)).body.hookOutput).toBeDefined();
    running.registry.dispose();
  });

  it("wraps in a turn Claude starts by itself when background work ends", async () => {
    wraps({ rules: DEFAULT_HEAVY_RULES, cli: ["hundredfold"] });
    const running = claude(true);
    await relay({ hook_event_name: "UserPromptSubmit", prompt: "<task-notification>\n<status>completed</status>\n</task-notification>" }, running);
    expect((await relay(call, running)).body.hookOutput).toBeDefined();
    running.registry.dispose();
  });

  it("still refuses what the policy refuses, and rewrites nothing where the host does not wrap", async () => {
    wraps({ rules: DEFAULT_HEAVY_RULES, cli: ["hundredfold"] });
    const refused = await relay({ ...call, tool_input: { command: "rm -rf / && pnpm test" } });
    expect(refused.status).toBe(451);
    expect(refused.body.hookOutput).toBeUndefined();
    wraps(null);
    expect((await relay(call)).body).toEqual({ message: "ok" });
  });
});

describe("POST /api/internal/hook with a tool's whole result", () => {
  // A tool hook carries the call's input and result; the chat keeps up to a million characters of the
  // result, so a result over 64 KB must reach the gateway (a refused hook loses the call's completion).
  it("takes a megabyte of result", async () => {
    const reply = await relay({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { stdout: "x".repeat(1_000_000) } });
    expect(reply.status).toBe(200);
  });

  it("still refuses a body past its cap", async () => {
    const reply = await relay({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { stdout: "x".repeat(9 * 1024 * 1024) } });
    expect(reply.status).toBe(413);
  });
});
