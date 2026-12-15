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

  describe.each([["local", {}], ["remote", REMOTE]])("what a %s session spends between turns", (_where, target) => {
    const ONE = 0.01432; // what each `entry` costs
    let registry: HookRegistry;
    let recorded: Array<Pick<EngineResult, "cost" | "numTurns" | "unpricedTurns">>;
    let mark: EngineResult["costMark"];

    beforeEach(() => {
      recorded = [];
      mark = undefined;
      registry = new HookRegistry(30_000, 5_000, 10);
      hook = (h) => registry.deliver("s1", { session_id: "c1", transcript_path: transcript, ...h } as never);
      const record = ({ costMark, ...cost }: EngineResult) => {
        recorded.push(cost);
        mark = costMark ?? mark;
      };
      engine = new InteractiveClaudeEngine(lifecycle, registry, {
        remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722,
        ledger: { mark: () => mark, turnOpen: () => false, record: (_id, cost) => record(cost as EngineResult) },
      });
      (engine as unknown as { betweenTurns: { deps: { quietMs: number } } }).betweenTurns.deps.quietMs = 60;
      const run = engine.run.bind(engine);
      engine.run = async (opts) => {
        const result = await run(opts);
        record(result);
        return result;
      };
    });
    afterEach(() => registry.dispose());

    const requests = () => recorded.reduce((sum, cost) => sum + (cost.numTurns ?? 0), 0);
    const total = () => recorded.reduce((sum, cost) => sum + (cost.cost ?? 0), 0);
    const quiet = () => new Promise((resolve) => setTimeout(resolve, 600));
    const plainTurn = (id: string) => turn(target, () => fs.appendFileSync(transcript, entry(id, id)), id);
    /** A background task ends, and Claude Code answers it on its own. */
    const followUp = (id: string) => {
      hook({ hook_event_name: "UserPromptSubmit", prompt: "<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>\n</task-notification>" });
      fs.appendFileSync(transcript, entry(id, id));
      hook({ hook_event_name: "Stop", last_assistant_message: id });
    };

    it("counts a follow-up once, whether the next turn comes before or after it is settled", async () => {
      await plainTurn("m1");
      followUp("f1");
      await plainTurn("m2");
      expect(recorded).toHaveLength(2);
      expect(requests()).toBe(3);

      followUp("f2");
      await quiet();
      expect(recorded).toHaveLength(3);
      await plainTurn("m3");
      await quiet();
      expect(recorded).toHaveLength(4);
      expect(requests()).toBe(5);
      expect(total()).toBeCloseTo(5 * ONE, 10);
    });

    it("counts a turn typed in the terminal and a sub-agent's work after the last turn", async () => {
      await plainTurn("m1");
      hook({ hook_event_name: "UserPromptSubmit", prompt: "typed" });
      fs.appendFileSync(transcript, entry("typed", "typed"));
      fs.appendFileSync(agent, entry("a1"));
      hook({ hook_event_name: "Stop", last_assistant_message: "typed" });
      await quiet();
      expect(requests()).toBe(3);
      expect(total()).toBeCloseTo(3 * ONE, 10);
    });

    it("leaves a resumed turn that never started without a cost, and still counts what came before it", async () => {
      await plainTurn("m1");
      followUp("f1");
      await new Promise((resolve) => setTimeout(resolve, 5));
      const dead = await turn(target, () => {});
      expect(dead.cost).toBeUndefined();
      expect(dead.numTurns).toBeUndefined();
      await quiet();
      expect(requests()).toBe(2);
    });

    it("costs the request behind a compaction, however late it is logged", async () => {
      await plainTurn("m1");
      const settled = engine.run({ sessionId: "s1", prompt: "/compact", cwd: "/tmp", model: "opus", resumeSessionId: "c1", ...target } as never);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const logged = (uuid: string, parentUuid: string | null, attachment: object) => JSON.stringify({ type: "attachment", timestamp: new Date().toISOString(), uuid, parentUuid, attachment: { source: "compact", ...attachment } });
      const lines = [
        logged("u1", null, { sent: { model: "claude-opus-5-5" } }),
        logged("u2", "u1", { came: { requestId: "r1", usage: { input_tokens: 5, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 700, output_tokens: 40 } } }),
      ];
      hook({ hook_event_name: "PostCompact", trigger: "manual" });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const calls = path.join(dir, "c1", "subagents", "model-calls", "calls.jsonl.record");
      fs.mkdirSync(path.dirname(calls), { recursive: true });
      fs.writeFileSync(calls, lines.join("\n") + "\n");
      fs.appendFileSync(transcript, JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: new Date().toISOString(), compactMetadata: { trigger: "manual", preTokens: 50_705, postTokens: 2_000 } }) + "\n");
      expect(await settled).toMatchObject({ numTurns: 1, unpricedTurns: 0 });
      await quiet();
      expect(requests()).toBe(2);
      expect(total()).toBeCloseTo(2 * ONE, 10);
    });

    it("does not count a request again that was counted while the turn that made it ran", async () => {
      await plainTurn("m1");
      followUp("f1");
      // Already under way when the turn starts, and ends after it has made its request.
      const between = (engine as unknown as { betweenTurns: { settleNow: (id: string) => void } }).betweenTurns;
      between.settleNow("s1");
      await plainTurn("m2");
      await quiet();
      expect(requests()).toBe(3);
      expect(total()).toBeCloseTo(3 * ONE, 10);
    });

    it("counts what is pending when the gateway stops, as unknown if it is on another host", async () => {
      await plainTurn("m1");
      followUp("f1");
      engine.killAll();
      await new Promise((resolve) => setImmediate(resolve));
      const unknown = target === REMOTE ? 1 : 0;
      expect(recorded).toHaveLength(2);
      expect(recorded[1]).toMatchObject({ numTurns: 1, unpricedTurns: unknown });
    });

    it.runIf(target === REMOTE)("is unknown when the host cannot be read", async () => {
      await plainTurn("m1");
      hoisted.hostUp = false;
      followUp("f1");
      await quiet();
      expect(recorded[1]).toMatchObject({ numTurns: 1, unpricedTurns: 1 });
    });
  });
});
