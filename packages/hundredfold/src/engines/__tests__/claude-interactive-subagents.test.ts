import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `engines.claude.disableSubagents` reaches the argv of every local launch path the
 * interactive engine owns: the cold turn spawn, the redelivery respawn, the idle PTY
 * the terminal view attaches to and its restart. The argv builders are unit-tested
 * in claude-interactive.test.ts; this holds the wiring, which a default of "on" in the
 * builder would otherwise hide when a call site stops passing the setting.
 */

const spawns: Array<{ bin: string; args: string[] }> = [];
vi.mock("node-pty", () => ({
  spawn: vi.fn((bin: string, args: string[]) => {
    spawns.push({ bin, args });
    return { pid: 7000 + spawns.length, _exitCode: null, onData() {}, onExit() {}, kill() {}, write() {}, resize() {}, on() {} };
  }),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    port = 0;
    constructor(_label: string, _onEvent: (e: unknown) => void) {}
    async start() { return 41300; }
    stop() {}
  },
}));

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { cleanupSessionSettings } from "../../shared/claude-settings.js";
import { CLAUDE_SETTINGS_DIR } from "../../shared/paths.js";
import { createSession, deleteSession } from "../../sessions/registry.js";

const flush = () => new Promise((r) => setTimeout(r, 30));
const NATIVE = ["Agent", "Task", "Workflow"];

/** The tool names after `--disallowedTools`, up to the next flag. */
function disallowed(args: string[]): string[] {
  const rest = args.slice(args.indexOf("--disallowedTools") + 1);
  const end = rest.findIndex((a) => a.startsWith("--"));
  return end < 0 ? rest : rest.slice(0, end);
}

let tmp: string;
let cwd: string;
let lifecycle: PtyLifecycleManager;
let deny = true;
let engine: InteractiveClaudeEngine;
const sessionIds: string[] = [];

const newSession = (): string => {
  const session = createSession({ engine: "claude", source: "web", sourceRef: "web:subagents" });
  sessionIds.push(session.id);
  return session.id;
};

beforeEach(() => {
  spawns.length = 0;
  deny = true;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-interactive-subagents-")));
  cwd = path.join(tmp, "work");
  fs.mkdirSync(cwd);
  lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
  engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any, { disableSubagents: () => deny });
});

afterEach(() => {
  lifecycle.killAll();
  for (const id of sessionIds.splice(0)) {
    cleanupSessionSettings(CLAUDE_SETTINGS_DIR, id);
    deleteSession(id);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the subagent tools on a local claude launch", () => {
  it("the cold turn spawn disallows them, and not when the setting is off (read per spawn)", async () => {
    void engine.run({ sessionId: newSession(), prompt: "hi", cwd } as any).catch(() => {});
    await flush();
    expect(disallowed(spawns[0]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode", ...NATIVE]);

    deny = false;
    void engine.run({ sessionId: newSession(), prompt: "hi", cwd } as any).catch(() => {});
    await flush();
    expect(disallowed(spawns[1]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode"]);
  });

  it("the redelivery respawn does the same", async () => {
    const sid = newSession();
    const resolver = { isSettled: false, promptSubmittedAt: undefined, sessionId: undefined, newProcess() {}, interrupt() {} };
    const redeliver = () => (engine as any).redeliverByRespawn(sid, { resolver } as any, { sessionId: sid, prompt: "hi", cwd } as any, Date.now(), () => {});
    await redeliver();
    expect(disallowed(spawns[0]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode", ...NATIVE]);

    lifecycle.killAll();
    deny = false;
    await redeliver();
    expect(disallowed(spawns[1]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode"]);
  });

  it("the idle PTY the terminal view attaches to does the same", async () => {
    engine.ensureIdleSpawn(newSession(), { cwd });
    await flush();
    expect(disallowed(spawns[0]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode", ...NATIVE]);

    deny = false;
    engine.ensureIdleSpawn(newSession(), { cwd });
    await flush();
    expect(disallowed(spawns[1]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode"]);
  });

  it("the terminal view's restart does the same", async () => {
    engine.restartPty(newSession(), { cwd });
    await flush();
    expect(disallowed(spawns[0]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode", ...NATIVE]);
  });

  it("an engine built with no reader denies them", async () => {
    const bare = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any);
    bare.ensureIdleSpawn(newSession(), { cwd });
    await flush();
    expect(disallowed(spawns[0]!.args)).toEqual(["AskUserQuestion", "ExitPlanMode", ...NATIVE]);
  });
});
