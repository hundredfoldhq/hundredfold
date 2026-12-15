import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A remote Claude turn costs what the same turn costs locally. Each turn here runs through the engine twice, on the
 * same transcripts: once as a local session, once as a remote one whose ssh is a shell on this machine.
 */

const hoisted = vi.hoisted(() => ({ hostUp: true, sshCalls: 0, whileReading: undefined as (() => void) | undefined }));

vi.mock("node-pty", () => ({
  spawn: vi.fn(() => ({ pid: 3000, _exitCode: null, onData() {}, onExit() {}, kill() {}, write() {}, resize() {}, on() {} })),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class { port = 0; async start() { return 41200; } stop() {} },
}));
vi.mock("../remote-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-stage.js")>();
  const facts = { home: "/home/builder", stageDir: "/stage", nodeBin: process.execPath, claudeBin: "/usr/local/bin/claude", hundredfoldVersion: "0.32.0", entryDir: "/mcp" };
  return {
    ...actual,
    ensureRemoteReady: async () => ({ ready: true, facts }),
    cachedRemoteFacts: () => facts,
    gatherFacts: async () => facts,
    prepareRemoteSession: async () => ({ destination: "builder@build-box", tunnelPort: 44321, sessionHome: "/stage/s", settingsPath: "/stage/s/settings.json", envFilePath: "/stage/s/env.sh" }),
    sshRun: async (_destination: string, args: string[], opts: { stdin?: string }) => {
      hoisted.sshCalls += 1;
      hoisted.whileReading?.();
      if (!hoisted.hostUp) return { code: 255, stdout: "", stderr: "No route to host" };
      const child = spawn("sh", ["-c", args.join(" ")], { stdio: ["pipe", "pipe", "ignore"] });
      let stdout = "";
      child.stdout.setEncoding("utf-8").on("data", (d: string) => { stdout += d; });
      child.stdin.end(opts.stdin);
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      return { code, stdout, stderr: "" };
    },
  };
});

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";
import type { EngineResult } from "../../shared/types.js";

const REMOTE = { remoteHost: "build-box", remoteUser: "builder", remoteCwd: "/srv/agents/proj" };

function entry(id: string, text?: string): string {
  return JSON.stringify({
    type: "assistant", timestamp: new Date().toISOString(),
    message: { id, model: "claude-opus-5-5", content: text ? [{ type: "text", text }] : [], usage: { input_tokens: 5, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 700, output_tokens: 40 } },
  }) + "\n";
}

describe.skipIf(process.platform === "win32")("what a remote Claude turn costs", () => {
  let dir: string;
  let transcript: string;
  let agent: string;
  let lifecycle: PtyLifecycleManager;
  let engine: InteractiveClaudeEngine;
  let hook: (h: Record<string, unknown>) => void;

  beforeEach(() => {
    hoisted.hostUp = true;
    hoisted.sshCalls = 0;
    hoisted.whileReading = undefined;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-remote-cost-"));
    transcript = path.join(dir, "c1.jsonl");
    agent = path.join(dir, "c1", "subagents", "agent-a1.jsonl");
    fs.mkdirSync(path.dirname(agent), { recursive: true });
    fs.writeFileSync(transcript, "");
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    const hooks = { register: (_id: string, cb: typeof hook) => { hook = cb; }, unregister() {} };
    engine = new InteractiveClaudeEngine(lifecycle, hooks as never, { remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722 });
  });
  afterEach(() => {
    lifecycle.killAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Run one turn: `work` writes what Claude Code would, then the turn ends with `answer`, or is stopped when there is none. */
  async function turn(target: object, work: () => void, answer?: string): Promise<EngineResult> {
    const settled = engine.run({ sessionId: "s1", prompt: "go", cwd: "/tmp", model: "opus", ...target } as never);
    await new Promise((resolve) => setTimeout(resolve, 50));
    hook({ hook_event_name: "SessionStart", session_id: "c1", transcript_path: transcript });
    hook({ hook_event_name: "UserPromptSubmit", session_id: "c1", transcript_path: transcript, prompt: "go" });
    work();
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (answer) hook({ hook_event_name: "Stop", session_id: "c1", transcript_path: transcript, last_assistant_message: answer });
    else engine.kill("s1", "Interrupted: stopped by the operator");
    return await settled;
  }
  const spend = ({ cost, numTurns, unpricedTurns, contextTokens }: EngineResult) => ({ cost, numTurns, unpricedTurns, contextTokens });

  const twoRequestsAndASubagent = () => {
    fs.appendFileSync(transcript, entry("m1"));
    fs.appendFileSync(agent, entry("a1") + entry("a2"));
    fs.appendFileSync(transcript, entry("m2", "all done"));
  };

  it("records what the same turn records locally, sub-agent and context size included", async () => {
    const local = await turn({}, twoRequestsAndASubagent, "all done");
    expect(spend(local)).toMatchObject({ numTurns: 4, unpricedTurns: 0, contextTokens: 50_705 });
    expect(local.cost).toBeGreaterThan(0);

    fs.writeFileSync(transcript, "");
    fs.writeFileSync(agent, "");
    lifecycle.killAll();
    const remote = await turn(REMOTE, twoRequestsAndASubagent, "all done");
    expect(spend(remote)).toEqual(spend(local));
    expect(hoisted.sshCalls).toBe(1);
  });

  it("records what a stopped turn had spent", async () => {
    const remote = await turn(REMOTE, () => fs.appendFileSync(transcript, entry("m1")));
    expect(remote.error).toBeTruthy();
    expect(remote.cost).toBeGreaterThan(0);
    expect(remote.numTurns).toBe(1);
  });

  it("gives what a background sub-agent spends between two turns to the second", async () => {
    const first = await turn(REMOTE, twoRequestsAndASubagent, "all done");
    expect(first.numTurns).toBe(4);
    fs.appendFileSync(agent, entry("a2") + entry("a3"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    lifecycle.killAll();
    const second = await turn(REMOTE, () => fs.appendFileSync(transcript, entry("m3", "more")), "more");
    expect(second.numTurns).toBe(2);
  });

  it("counts a turn as cost unknown, and keeps its answer, when the host cannot be read", async () => {
    hoisted.hostUp = false;
    const remote = await turn(REMOTE, twoRequestsAndASubagent, "all done");
    expect(remote).toMatchObject({ result: "all done", unpricedTurns: 1 });
    expect(remote.cost).toBeUndefined();
  });

  it("counts a turn as cost unknown, not as its sub-agent's share, when its own requests never reach the disk", async () => {
    const lost = await turn({}, () => fs.appendFileSync(agent, entry("a1")), "never written");
    expect(lost).toMatchObject({ result: "never written", unpricedTurns: 1 });
    expect(lost.cost).toBeUndefined();
  });

  it("hears a late answer to a failed turn that lands while the host is being read", async () => {
    const registry = new HookRegistry(30_000, 5_000, 10);
    const deliver = (h: Record<string, unknown>) => registry.deliver("s1", { session_id: "c1", transcript_path: transcript, ...h } as never);
    const unclaimed = vi.fn();
    registry.setUnclaimedHookHandler(unclaimed);
    engine = new InteractiveClaudeEngine(lifecycle, registry, { remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722 });
    const recovered: string[] = [];
    hoisted.whileReading = () => deliver({ hook_event_name: "Stop", last_assistant_message: "the late answer" });
    try {
      const settled = engine.run({ sessionId: "s1", prompt: "go", cwd: "/tmp", model: "opus", ...REMOTE, onLateRecovery: (late: { result: string }) => recovered.push(late.result) } as never);
      await new Promise((resolve) => setTimeout(resolve, 50));
      deliver({ hook_event_name: "SessionStart" });
      deliver({ hook_event_name: "UserPromptSubmit", prompt: "go" });
      fs.appendFileSync(transcript, entry("m1"));
      deliver({ hook_event_name: "StopFailure", error: "authentication_failed" });
      expect(await settled).toMatchObject({ error: expect.any(String), numTurns: 1 });
      expect(recovered).toEqual(["the late answer"]);
      expect(unclaimed).not.toHaveBeenCalled();
    } finally {
      registry.dispose();
    }
  });
});
