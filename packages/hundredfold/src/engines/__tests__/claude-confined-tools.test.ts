import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A turn whose only tools are the gateway's (a scheduler run's, the board walk's), through the engine's own `run` with a
 * stand-in for the process and the proxy. Claude Code sends the prompt it is started with before its MCP server has
 * answered, so the process is waited for, its first request is checked, and a turn without its tools fails and says so.
 */

const spawns: Array<{ killed: boolean }> = [];
const proxies: Array<{ opts: Record<string, any> | undefined }> = [];

vi.mock("node-pty", () => ({
  spawn: vi.fn(() => {
    const record = { killed: false };
    spawns.push(record);
    return { pid: 7000 + spawns.length, _exitCode: null, onData() {}, onExit() {}, on() {}, resize() {}, write() {}, kill() { record.killed = true; } };
  }),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    constructor(_label: string, _onEvent: (e: unknown) => void, opts?: Record<string, unknown>) { proxies.push({ opts }); }
    async start() { return 41300; }
    stop() {}
  },
}));

import { ANNOUNCE_TOOLS_ENV } from "../../mcp/held-handover.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { RUN_SESSION_KEY_PREFIX } from "../../calendar/runs/confine.js";
import { BOARD_WALK_SESSION_KEY_PREFIX } from "../../board-walk/started-sessions.js";
import { handoverBegun, TOOLS_NOT_ATTACHED } from "../../sessions/held/handover.js";
import { heldEvents } from "../../sessions/held/events.js";
import { cleanupSessionSettings } from "../../shared/claude-settings.js";
import { CLAUDE_SETTINGS_DIR } from "../../shared/paths.js";
import type { ResolvedMcpConfig } from "../../shared/types.js";
import { MAIN_AGENT_SENTINEL } from "../main-agent-sentinel.js";
import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";

/** The servers a turn is given: the gateway's own, saying when it has served its tools or not. */
const servers = (announces: boolean): ResolvedMcpConfig => ({ mcpServers: { hundredfold: { command: "node", args: ["server-entry.js"], env: announces ? { [ANNOUNCE_TOOLS_ENV]: "1" } : {} } } });
const flush = () => new Promise((resolve) => setTimeout(resolve, 60));
const made: string[] = [];
let lifecycle: PtyLifecycleManager;
let engine: InteractiveClaudeEngine;

function session(sourceRef: string): string {
  const { id } = createSession({ engine: "claude", source: "web", sourceRef: `${sourceRef}${Math.random()}` });
  made.push(id);
  return id;
}

beforeEach(() => {
  spawns.length = 0;
  proxies.length = 0;
  lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
  engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any);
});
afterEach(() => {
  lifecycle.killAll();
  for (const id of made.splice(0)) { cleanupSessionSettings(CLAUDE_SETTINGS_DIR, id); deleteSession(id); }
});

describe("a turn confined to a purpose-built toolset", () => {
  it.each([["a scheduler run", RUN_SESSION_KEY_PREFIX], ["the board walk", BOARD_WALK_SESSION_KEY_PREFIX]])("waits for its tools: %s", async (_name, prefix) => {
    const id = session(prefix);
    void engine.run({ sessionId: id, prompt: "plan", cwd: "/tmp", resolvedMcp: servers(true) }).catch(() => {});
    await flush();
    expect(spawns).toHaveLength(1);
    expect(handoverBegun(id)).toBe(true);
  });

  it("fails with that reason, and no process, when they do not come", async () => {
    const id = session(RUN_SESSION_KEY_PREFIX);
    const turn = engine.run({ sessionId: id, prompt: "plan", cwd: "/tmp", resolvedMcp: servers(true) });
    await flush();
    heldEvents.violation(id, { kind: "missing", reason: "the gateway's tools did not reach the engine in time" });
    expect(await turn).toMatchObject({ result: "", error: TOOLS_NOT_ATTACHED, conversationIntact: true });
    expect(spawns[0]!.killed).toBe(true);
    expect(handoverBegun(id)).toBe(false);
  });

  it("has its first request refused when it carries no tools, and nothing read after one that had them", async () => {
    const id = session(RUN_SESSION_KEY_PREFIX);
    void engine.run({ sessionId: id, prompt: "plan", cwd: "/tmp", resolvedMcp: servers(true) }).catch(() => {});
    await flush();
    const check = proxies.at(-1)!.opts!.heldCheck;
    const ask = (mark: string, tools?: string[]) => check("/v1/messages", Buffer.from(JSON.stringify({ system: mark, ...(tools ? { tools: tools.map((name) => ({ name })) } : {}) })));
    expect(ask("a title for this")).toEqual({ ok: true });
    expect(ask(MAIN_AGENT_SENTINEL)).toMatchObject({ ok: false, kind: "missing" });
    expect(ask(MAIN_AGENT_SENTINEL, ["ToolSearch"])).toMatchObject({ ok: false, kind: "missing" });
    expect(ask(MAIN_AGENT_SENTINEL, ["mcp__hundredfold__calendar_run_context"])).toEqual({ ok: true });
    expect(ask(MAIN_AGENT_SENTINEL)).toEqual({ ok: true });
  });

  it.each([["an ordinary chat", "web:"], ["a later turn of the board walk's session, which has the company's tools", BOARD_WALK_SESSION_KEY_PREFIX]])("is the only kind that waits: %s is started as before", async (_name, prefix) => {
    const id = session(prefix);
    void engine.run({ sessionId: id, prompt: "hello", cwd: "/tmp", resolvedMcp: servers(false) }).catch(() => {});
    await flush();
    expect(spawns).toHaveLength(1);
    expect(handoverBegun(id)).toBe(false);
    expect(proxies.at(-1)!.opts!.heldCheck).toBeUndefined();
  });
});
