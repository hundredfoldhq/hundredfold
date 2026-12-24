import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A remote Claude turn costs what the same turn costs locally. Each turn here runs through the engine twice, on the
 * same transcripts: once as a local session, once as a remote one whose ssh is a shell on this machine.
 */

const hoisted = vi.hoisted(() => ({ hostUp: true, sshCalls: 0, whileReading: undefined as (() => void) | undefined,
  /** Holds an attachment's copy open until resolved. */
  copy: undefined as Promise<void> | undefined, copies: 0 }));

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
      if (args.join(" ").includes("remote attachment:")) {
        hoisted.copies += 1;
        await hoisted.copy;
        return { code: 0, stdout: "", stderr: "" };
      }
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
import type { MarkedCost } from "../claude-between-turns.js";
import type { StoredCostMark } from "../../shared/cost-mark.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { resolveHundredfoldHome } from "../../shared/paths.js";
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
    hoisted.copy = undefined;
    hoisted.copies = 0;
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


  it("does not take a turn typed while attachments were being copied for part of the turn's own cost", async () => {
    const registry = new HookRegistry(30_000, 5_000, 2_000);
    engine = new InteractiveClaudeEngine(lifecycle, registry, { remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722 });
    const deliver = (h: Record<string, unknown>) => registry.deliver("s1", { session_id: "c1", transcript_path: transcript, ...h } as never);
    const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
    const file = path.join(resolveHundredfoldHome(), "uploads", "2026-10-02", "s1", "h.csv");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "bytes");
    const scoped = { ...REMOTE, remoteDepartment: "lab", remoteWorkArea: "/srv/agents/work" };
    let release!: () => void;
    hoisted.copy = new Promise<void>((resolve) => { release = resolve; });
    try {
      engine.ensureIdleSpawn("s1", { engineSessionId: "c1", cols: 80, rows: 24, ...scoped } as never);
      await vi.waitFor(() => expect(engine.hasWarmPty("s1")).toBe(true));
      // A warm PTY that already carries the persona takes the next prompt by paste.
      (engine as unknown as { spawnParams: Map<string, object> }).spawnParams.set("s1", { model: "opus", effortLevel: undefined, appendApplied: true });
      const settled = engine.run({ sessionId: "s1", prompt: "from the chat", resumeSessionId: "c1", cwd: "/tmp", model: "opus", ...scoped, attachments: [file] } as never);
      await vi.waitFor(() => expect(hoisted.copies).toBe(1));

      await pause();
      deliver({ hook_event_name: "UserPromptSubmit", prompt: "typed" });
      fs.appendFileSync(transcript, entry("typed", "typed answer"));
      deliver({ hook_event_name: "Stop", last_assistant_message: "typed answer" });
      await pause();
      release();
      await pause();
      deliver({ hook_event_name: "UserPromptSubmit", prompt: "from the chat" });
      fs.appendFileSync(transcript, entry("chat", "chat answer"));
      deliver({ hook_event_name: "Stop", last_assistant_message: "chat answer" });

      const result = await settled;
      expect(result).toMatchObject({ result: "chat answer", numTurns: 2 });
      // Both are still counted, as anything spent since the last cost is. Only the chat's request is the turn's own.
      expect(result.cost).toBeCloseTo(2 * result.ownCost!, 10);
    } finally {
      release();
      registry.dispose();
    }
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
    let recorded: MarkedCost[];
    let turnOpen: boolean;
    let failing: boolean;
    let marks: Map<string, StoredCostMark>;

    /** As the gateway does: a cost counted from a mark that has been replaced since is refused. */
    const record = (cost: MarkedCost): boolean => {
      if (failing) throw new Error("the database is busy");
      const { conversation, mark, after } = cost.costMark ?? {};
      if (conversation !== undefined) {
        const revision = marks.get(conversation)?.revision ?? 0;
        if (revision !== after) return false;
        marks.set(conversation, { mark: mark!, revision: revision + 1 });
      }
      recorded.push(cost);
      return true;
    };
    /** Run a turn whose caller does not record it. */
    let unrecorded: typeof engine.run;

    beforeEach(() => {
      recorded = [];
      marks = new Map();
      turnOpen = false;
      failing = false;
      registry = new HookRegistry(30_000, 5_000, 10);
      hook = (h) => registry.deliver("s1", { session_id: "c1", transcript_path: transcript, ...h } as never);
      engine = new InteractiveClaudeEngine(lifecycle, registry, {
        remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722,
        ledger: { mark: (_id, conversation) => marks.get(conversation), turnOpen: () => turnOpen, record: (_id, cost) => record(cost) },
      });
      (engine as unknown as { betweenTurns: { deps: { quietMs: number } } }).betweenTurns.deps.quietMs = 60;
      unrecorded = engine.run.bind(engine);
      engine.run = async (opts) => {
        const result = await unrecorded(opts);
        record(result);
        return result;
      };
    });
    afterEach(() => {
      engine.killAll();
      registry.dispose();
    });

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

    it("records what it spent on the login its process was started on", async () => {
      await plainTurn("m1");
      followUp("f1");
      await quiet();
      // The last record is the follow-up's; the turn's own is its result, which the caller accounts.
      expect(recorded.at(-1)!.account).toBe(_where === "local" ? "claude" : "claude@builder@build-box");
    });

    it.runIf(_where === "local")("records it on a named profile's login, never the gateway's own", async () => {
      const profileDir = path.join(dir, "profile");
      fs.mkdirSync(profileDir);
      const claudeProfile = claudeProfileFromDir(profileDir);
      await turn({ claudeProfile }, () => fs.appendFileSync(transcript, entry("m1", "m1")), "m1");
      followUp("f1");
      await quiet();
      expect(recorded.at(-1)!.account).toBe(`claude:${claudeProfile!.key}`);
    });

    it.runIf(_where === "local")("keeps what a login spent on it when the session moves to another before the spend is counted", async () => {
      await plainTurn("m1");
      followUp("f1");
      // The session moves to a named login, and a sign of the first one's work still on its way arrives late.
      const profileDir = path.join(dir, "other");
      fs.mkdirSync(profileDir);
      engine.ensureIdleSpawn("s1", { cwd: "/tmp", model: "opus", claudeProfile: claudeProfileFromDir(profileDir) } as never);
      hook({ hook_event_name: "SubagentStop", transcript_path: transcript });
      await quiet();
      expect(recorded.at(-1)!.account).toBe("claude");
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

    it("makes a turn wait for a count under way, so each counts its own", async () => {
      await plainTurn("m1");
      followUp("f1");
      // The quiet timer fires while the turn starts; on a remote host the read is still going when the turn makes its request.
      const { betweenTurns } = engine as unknown as { betweenTurns: { settleAllNow: () => void } };
      betweenTurns.settleAllNow();
      await plainTurn("m2");
      await quiet();
      expect(requests()).toBe(3);
      expect(total()).toBeCloseTo(3 * ONE, 10);
      expect(recorded).toHaveLength(3);
    });

    /** One turn in another conversation, or back in an earlier one, on a process of its own. */
    const turnIn = async (conversation: string, ...ids: string[]) => {
      const file = path.join(dir, `${conversation}.jsonl`);
      lifecycle.killAll();
      const deliver = hook;
      hook = (h) => deliver({ ...h, session_id: conversation, transcript_path: file });
      try {
        return await turn(target, () => fs.appendFileSync(file, ids.map((id) => entry(id, id)).join("")), ids.at(-1));
      } finally {
        hook = deliver;
      }
    };

    it("counts each conversation once when the session goes back to an earlier one", async () => {
      await turnIn("c1", "a1", "a2", "a3");
      await turnIn("c2", "b1");
      await turnIn("c1", "a4");
      await turnIn("c2", "b2");
      await quiet();
      expect(requests()).toBe(6);
      expect(total()).toBeCloseTo(6 * ONE, 10);
    });

    it("still counts what a conversation spent when the next turn is in another", async () => {
      await turnIn("c1", "a1");
      followUp("f1");
      await turnIn("c2", "b1");
      await quiet();
      expect(requests()).toBe(3);
      expect(total()).toBeCloseTo(3 * ONE, 10);
    });

    it("counts a turn typed before the session's first counted one", async () => {
      fs.writeFileSync(transcript, JSON.stringify({ ...JSON.parse(entry("long ago")), timestamp: "2026-01-01T00:00:00.000Z" }) + "\n");
      // The terminal view: the engine knows where the session runs, and no turn has.
      (engine as unknown as { noteLaunch: (id: string, opts: object) => void }).noteLaunch("s1", { model: "opus", ...target });
      hook({ hook_event_name: "SessionStart" });
      hook({ hook_event_name: "UserPromptSubmit", prompt: "typed" });
      fs.appendFileSync(transcript, entry("typed", "typed"));
      hook({ hook_event_name: "Stop", last_assistant_message: "typed" });
      await plainTurn("m1");
      await quiet();
      expect(requests()).toBe(2);
    });

    it("counts a turn whose result its caller drops, and what it had taken in", async () => {
      await plainTurn("m0");
      followUp("f1");
      const { run } = engine;
      engine.run = unrecorded;
      await turn(target, () => fs.appendFileSync(transcript, entry("m1")));
      engine.run = run;
      expect(requests()).toBe(1);
      await quiet();
      expect(requests()).toBe(3);
      // What the turn spent that nobody recorded goes on the login it ran on.
      expect(recorded.at(-1)!.account).toBe(_where === "local" ? "claude" : "claude@builder@build-box");
    });

    it("leaves a turn alone while its caller has yet to record it", async () => {
      turnOpen = true;
      const { run } = engine;
      engine.run = unrecorded;
      const result = await plainTurn("m1");
      engine.run = run;
      await quiet();
      expect(recorded).toEqual([]);
      expect(record(result)).toBe(true);
      turnOpen = false;
      await quiet();
      expect(recorded).toHaveLength(1);
    });

    it("counts a turn once when the gateway stops before its caller has recorded it", async () => {
      const { run } = engine;
      engine.run = unrecorded;
      const result = await plainTurn("m1");
      engine.run = run;
      engine.killAll();
      await new Promise((resolve) => setImmediate(resolve));
      expect(record(result)).toBe(false);
      expect(recorded).toHaveLength(1);
    });

    it("tries again when the count could not be written", async () => {
      await plainTurn("m0");
      failing = true;
      followUp("f1");
      await quiet();
      failing = false;
      expect(requests()).toBe(1);
      engine.killAll();
      await new Promise((resolve) => setImmediate(resolve));
      expect(requests()).toBe(2);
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
