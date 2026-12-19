import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A running Claude turn of a session on another host takes a message in, as a local one does (claude-interactive-steer.test.ts). What differs is where its transcript is read. */
const hoisted = vi.hoisted(() => ({ writes: [] as string[], followed: [] as Array<{ destination: string; path: string; lines: (text: string) => void; closed: boolean }> }));

vi.mock("node-pty", () => ({
  spawn: vi.fn(() => ({ pid: 3000, _exitCode: null, onData() {}, onExit() {}, kill() {}, write(d: string) { hoisted.writes.push(d); }, resize() {}, on() {} })),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class { port = 0; async start() { return 41200; } stop() {} },
}));
vi.mock("../remote-stage.js", async (importOriginal) => {
  const facts = { home: "/home/builder", stageDir: "/stage", nodeBin: "/usr/bin/node", claudeBin: "/usr/local/bin/claude", hundredfoldVersion: "0.32.0", entryDir: "/mcp" };
  return {
    ...(await importOriginal<typeof import("../remote-stage.js")>()),
    ensureRemoteReady: async () => ({ ready: true, facts }),
    cachedRemoteFacts: () => facts,
    gatherFacts: async () => facts,
    prepareRemoteSession: async () => ({ destination: "builder@build-box", tunnelPort: 44321, sessionHome: "/stage/s", settingsPath: "/stage/s/settings.json", envFilePath: "/stage/s/env.sh" }),
    sshRun: async () => ({ code: 255, stdout: "", stderr: "not in this test" }),
  };
});
vi.mock("../remote-transcript-tail.js", () => ({
  followRemoteTranscript: (destination: string, transcriptPath: string, lines: (text: string) => void) => {
    const follow = { destination, path: transcriptPath, lines, closed: false };
    hoisted.followed.push(follow);
    return { ready: Promise.resolve(), close: () => { follow.closed = true; } };
  },
}));

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";

const REMOTE = { remoteHost: "build-box", remoteUser: "builder", remoteCwd: "/srv/agents/proj" };
const TRANSCRIPT = "/home/builder/.claude/projects/p/c1.jsonl";
const MESSAGE = "the version is 2.1, not 2.0";
const takenIn = (prompt: string) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt } }) + "\n";

describe("a remote Claude turn that takes a message in", () => {
  let registry: HookRegistry;
  let lifecycle: PtyLifecycleManager;
  let engine: InteractiveClaudeEngine;
  let turn: Promise<{ result: string }>;
  const hook = (h: Record<string, unknown>) => registry.deliver("s1", { session_id: "c1", transcript_path: TRANSCRIPT, ...h } as never);

  beforeEach(async () => {
    hoisted.writes.length = 0;
    hoisted.followed.length = 0;
    registry = new HookRegistry(30_000, 5_000, 2_000);
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    engine = new InteractiveClaudeEngine(lifecycle, registry, { remote: () => ({ root: "/srv/agents", mount: "/mnt/home" }) as never, gatewayPort: () => 8722 });
    turn = engine.run({ sessionId: "s1", prompt: "go", cwd: "/tmp", ...REMOTE } as never);
    await vi.waitFor(() => expect(lifecycle.getWarm("s1")).toBeDefined());
    hook({ hook_event_name: "SessionStart" });
    hook({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    hook({ hook_event_name: "PreToolUse", tool_name: "Bash" });
  });
  afterEach(() => {
    lifecycle.killAll();
    registry.dispose?.();
  });

  async function handOver(): Promise<{ outcome: Promise<string>; settled: () => string | undefined }> {
    let settled: string | undefined;
    const outcome = engine.steer("s1", MESSAGE).then((o) => (settled = o));
    await vi.waitFor(() => expect(hoisted.writes).toContain("\r"), 3_000);
    hook({ hook_event_name: "UserPromptSubmit", prompt: MESSAGE });
    return { outcome, settled: () => settled };
  }

  it("is told by the transcript on its own host, while the turn runs on; nothing is cut", async () => {
    expect(engine.canSteer("s1")).toBe(true);
    const { outcome, settled } = await handOver();
    const [follow] = hoisted.followed;
    expect(follow).toMatchObject({ destination: "builder@build-box", path: TRANSCRIPT, closed: false });
    follow.lines(takenIn("somebody else's message"));
    expect(settled()).toBeUndefined();
    follow.lines(takenIn(MESSAGE));
    expect(await outcome).toBe("steered");
    expect(follow.closed).toBe(true);
    expect(engine.isTurnRunning("s1")).toBe(true);
    expect(hoisted.writes.some((w) => w === "\x1b" || w === "\x03")).toBe(false);

    hook({ hook_event_name: "Stop", last_assistant_message: "all done" });
    expect((await turn).result).toBe("all done");
    expect(engine.holdsTurn("s1")).toBe(false);
  }, 20_000);

  it("is delivered once the turn ends where the transcript could not be followed, since Claude Code had accepted it", async () => {
    const { outcome, settled } = await handOver();
    expect(settled()).toBeUndefined();
    hook({ hook_event_name: "Stop", last_assistant_message: "all done" });
    expect(await outcome).toBe("steered");
    expect(hoisted.followed[0].closed).toBe(true);
    await turn;
  }, 20_000);

  it("still cannot be cut short", async () => {
    expect(await engine.interruptAtToolBoundary("s1", "Interrupted: new message received", { waitMs: 50 })).toBe("unsupported");
    hook({ hook_event_name: "Stop", last_assistant_message: "all done" });
    await turn;
  }, 20_000);
});
