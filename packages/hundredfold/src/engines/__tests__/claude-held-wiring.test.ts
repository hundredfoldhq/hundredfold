import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What Claude Code is started with for a held session, through the engine's own `run`, with a stand-in for the process
 * and for the proxy: the flags, the environment, the settings, one process for each message, the proxy that checks every
 * request, and the ways in that a held session does not have. Each is one line of the engine, so each has a test
 * that fails without it.
 */

const spawns: Array<{ bin: string; args: string[]; env: Record<string, string>; cwd?: string; writes: string[]; killed: boolean }> = [];
const proxies: Array<{ opts: Record<string, unknown> | undefined }> = [];
const proxyPort = vi.hoisted(() => ({ value: 41200 }));

vi.mock("node-pty", () => ({
  spawn: vi.fn((bin: string, args: string[], options?: { env?: Record<string, string>; cwd?: string }) => {
    const record = { bin, args, env: options?.env ?? {}, cwd: options?.cwd, writes: [] as string[], killed: false };
    spawns.push(record);
    return {
      pid: 6000 + spawns.length, _exitCode: null, onData() {}, onExit() {}, on() {}, resize() {},
      kill() { record.killed = true; },
      write(data: string) { record.writes.push(data); },
    };
  }),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    port = 0;
    constructor(_label: string, _onEvent: (e: unknown) => void, opts?: Record<string, unknown>) { proxies.push({ opts }); }
    async start() { return proxyPort.value; }
    stop() {}
  },
}));

import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { MAIN_AGENT_SENTINEL } from "../main-agent-sentinel.js";
import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";
import { cleanupSessionSettings } from "../../shared/claude-settings.js";
import { CLAUDE_SETTINGS_DIR } from "../../shared/paths.js";
import { HELD_CLAUDE_ENV, HELD_CLAUDE_FLAGS } from "../../sessions/held/flags.js";
import { heldMessage } from "../../sessions/held/line.js";
import { currentProcessToken, endHandover } from "../../sessions/held/handover.js";
import { HELD_PROCESS_ENV } from "../claude-held.js";
import { ensureHeldFolder, removeHeldFolders } from "../../sessions/held/folder.js";
import type { EngineRunOpts } from "../../shared/types.js";
import type { HeldTurn } from "../../sessions/held/turn.js";

const flush = () => new Promise((resolve) => setTimeout(resolve, 60));
const made: string[] = [];
let lifecycle: PtyLifecycleManager;
let engine: InteractiveClaudeEngine;

function chat(held: boolean, employee?: string): string {
  const person = memberIdentity(createUser(initDb(), { email: `claude-wiring-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  const created = createSession({ engine: "claude", source: "web", sourceRef: `claude-wiring-${Math.random()}`, ...(employee ? { employee } : {}), ...(held ? { held: { person, toolset: "held-chat" as const, tools: ["held_check"] } } : {}) });
  made.push(created.id);
  return created.id;
}

const turn = (sessionId: string): HeldTurn => ({ sessionId, engine: "claude", toolset: "held-chat", tools: ["held_check"], serverName: "hundredfold", version: "2.1.348" });

/** The options the gateway gives the engine for a held turn (sessions/held/central.ts and the turn runner). */
function heldOpts(sessionId: string, extra: Partial<EngineRunOpts> = {}): EngineRunOpts {
  return { sessionId, prompt: heldMessage("hello"), cwd: ensureHeldFolder(sessionId), cliFlags: [...HELD_CLAUDE_FLAGS], held: turn(sessionId), ...extra };
}

const settingsOf = (args: string[]): { permissions?: unknown; skipDangerousModePermissionPrompt?: boolean; hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> } =>
  JSON.parse(fs.readFileSync(args[args.indexOf("--settings") + 1]!, "utf-8"));

beforeEach(() => {
  spawns.length = 0;
  proxies.length = 0;
  proxyPort.value = 41200;
  lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
  engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any);
});
afterEach(() => {
  lifecycle.killAll();
  for (const id of made.splice(0)) { endHandover(id); cleanupSessionSettings(CLAUDE_SETTINGS_DIR, id); deleteSession(id); removeHeldFolders(id); }
});

describe("a held session's Claude Code process", () => {
  it("is started with the hold's own flags, environment and settings, and the process token its hooks carry", async () => {
    const id = chat(true);
    void engine.run(heldOpts(id)).catch(() => {});
    await flush();
    expect(spawns).toHaveLength(1);
    const { args, env } = spawns[0]!;
    const at = args.indexOf(HELD_CLAUDE_FLAGS[0]!);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(args.slice(at, at + HELD_CLAUDE_FLAGS.length)).toEqual([...HELD_CLAUDE_FLAGS]);
    for (const [name, value] of Object.entries(HELD_CLAUDE_ENV)) expect(env[name]).toBe(value);
    expect(env[HELD_PROCESS_ENV]).toBe(currentProcessToken(id));
    expect(env[HELD_PROCESS_ENV]).toBeTruthy();
    const settings = settingsOf(args);
    expect(settings.permissions).toBeDefined();
    expect(settings.skipDangerousModePermissionPrompt).toBe(true);
    expect(settings.hooks.UserPromptSubmit![0]!.hooks[0]!.command).toMatch(/--hold$/);
  });

  it("is given nothing of its employee's environment, which an ordinary session of the same employee is", async () => {
    const held = chat(true, "helper");
    const ordinary = chat(false, "helper");
    void engine.run(heldOpts(held)).catch(() => {});
    await flush();
    void engine.run({ sessionId: ordinary, prompt: "hello", cwd: "/tmp" }).catch(() => {});
    await flush();
    expect(spawns).toHaveLength(2);
    expect(Object.values(spawns[0]!.env)).not.toContain("helper");
    expect(Object.values(spawns[1]!.env)).toContain("helper");
  });

  it("goes through a proxy that checks every request on its way to the model, and refuses one with a tool outside the session's list", async () => {
    const id = chat(true);
    void engine.run(heldOpts(id)).catch(() => {});
    await flush();
    const check = proxies.at(-1)!.opts?.heldCheck as ((url: string | undefined, body: Buffer) => { ok: boolean }) | undefined;
    expect(typeof check).toBe("function");
    const marked = { system: [{ type: "text", text: `x ${MAIN_AGENT_SENTINEL}` }] };
    const ask = (tools: string[]) => check!("/v1/messages", Buffer.from(JSON.stringify({ ...marked, tools: tools.map((name) => ({ name })) })));
    expect(ask(["mcp__hundredfold__held_check"])).toEqual({ ok: true });
    expect(ask(["mcp__hundredfold__held_check", "Bash"])).toMatchObject({ ok: false, kind: "loose" });
    expect(typeof proxies.at(-1)!.opts?.onHeldRefusal).toBe("function");
  });

  it("is not given a proxy's check for a session that is not held", async () => {
    const id = chat(false);
    void engine.run({ sessionId: id, prompt: "hello", cwd: "/tmp" }).catch(() => {});
    await flush();
    expect(proxies.at(-1)!.opts?.heldCheck).toBeUndefined();
    expect(spawns[0]!.env[HELD_PROCESS_ENV]).toBeUndefined();
    expect(settingsOf(spawns[0]!.args).permissions).toBeUndefined();
  });

  it("is not started when the proxy is not there to check its requests", async () => {
    proxyPort.value = 0;
    const id = chat(true);
    const result = await engine.run(heldOpts(id)).catch((err: unknown) => ({ error: String(err) }));
    expect(spawns).toHaveLength(0);
    expect(JSON.stringify(result)).toMatch(/held|proxy/i);
  });

  it("starts for each message: a process that was kept warm is let go first, and the new one is not kept after", async () => {
    const id = chat(true);
    const warm = { kill: vi.fn(), _proc: { write: vi.fn(), kill: vi.fn() }, pid: 1, onExit: () => {} } as never;
    lifecycle.adopt(id, warm, { turnRunning: false, hostKey: "local" } as never);
    // Recorded as a process that nothing else about the turn would replace: only the hold lets it go.
    (engine as any).spawnParams.set(id, { appendApplied: true });
    expect(lifecycle.getWarm(id)).toBe(warm);
    void engine.run(heldOpts(id)).catch(() => {});
    await flush();
    expect(lifecycle.getWarm(id)).not.toBe(warm);
    expect(spawns).toHaveLength(1);
    // The same warm process of an ordinary session is kept for its next message.
    const ordinary = chat(false);
    const kept = { kill: vi.fn(), _proc: { write: vi.fn(), kill: vi.fn() }, pid: 2, onExit: () => {} } as never;
    lifecycle.adopt(ordinary, kept, { turnRunning: false, hostKey: "local" } as never);
    (engine as any).spawnParams.set(ordinary, { appendApplied: true });
    void engine.run({ sessionId: ordinary, prompt: "hello", cwd: "/tmp" }).catch(() => {});
    await flush();
    expect(lifecycle.getWarm(ordinary)).toBe(kept);
    expect(spawns).toHaveLength(1);
  });
});

describe("a held session's turn that has ended", () => {
  it("leaves no process kept for the next message, as one of an ordinary session does", async () => {
    const registry = new HookRegistry(30_000, 5_000, 2_000);
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    engine = new InteractiveClaudeEngine(lifecycle, registry);
    const settle = async (id: string, opts: EngineRunOpts) => {
      const turnEnded = engine.run(opts);
      await flush();
      registry.deliver(id, { hook_event_name: "SessionStart", session_id: "c1" } as never);
      registry.deliver(id, { hook_event_name: "UserPromptSubmit", prompt: opts.prompt } as never);
      registry.deliver(id, { hook_event_name: "Stop", last_assistant_message: "done" } as never);
      expect((await turnEnded).result).toBe("done");
    };
    try {
      const held = chat(true);
      await settle(held, heldOpts(held));
      expect(lifecycle.getWarm(held)).toBeUndefined();
      const ordinary = chat(false);
      await settle(ordinary, { sessionId: ordinary, prompt: "hello", cwd: "/tmp" });
      expect(lifecycle.getWarm(ordinary)).toBeDefined();
    } finally {
      registry.dispose?.();
    }
  });
});

describe("what is refused a held session's engine", () => {
  it("is a turn that was not given the hold: nothing is started", async () => {
    const id = chat(true);
    const result = await engine.run({ sessionId: id, prompt: heldMessage("hello"), cwd: "/tmp" });
    expect(result.error).toMatch(/not given the hold/);
    expect(spawns).toHaveLength(0);
  });

  it("is a turn whose options are not the hold's: no flags, a message without the gateway's line, an attachment, a refresh", async () => {
    const id = chat(true);
    const attempts: Array<Partial<EngineRunOpts>> = [
      { cliFlags: [] },
      { prompt: "hello, without the line" },
      { attachments: ["/a/file"] },
      { platformContextRefresh: "the company's notes" },
      { remoteHost: "elsewhere" },
    ];
    for (const extra of attempts) {
      await expect(engine.run(heldOpts(id, extra))).rejects.toThrow(/held:/);
    }
    expect(spawns).toHaveLength(0);
  });

  it("is typing into it, writing to its terminal, and an idle process for a terminal view; an ordinary session has all three", async () => {
    const held = chat(true);
    const ordinary = chat(false);
    // A process that is there to be written to, for each of them.
    const writes: Record<string, string[]> = { [held]: [], [ordinary]: [] };
    for (const id of [held, ordinary]) {
      lifecycle.adopt(id, { kill: vi.fn(), _proc: { write: (data: string) => writes[id]!.push(data), kill: vi.fn() }, pid: 3, onExit: () => {} } as never, { turnRunning: false, hostKey: "local" } as never);
    }
    engine.writeStdin(held, "anything");
    engine.writeRaw(held, "anything");
    engine.ensureIdleSpawn(held, { cwd: "/tmp" } as never);
    await flush();
    expect(spawns).toHaveLength(0);
    expect(writes[held]).toEqual([]);
    engine.writeRaw(ordinary, "typed");
    expect(writes[ordinary]).toContain("typed");
    lifecycle.releaseSession(ordinary);
    engine.ensureIdleSpawn(ordinary, { cwd: "/tmp" } as never);
    await flush();
    expect(spawns).toHaveLength(1);
  });

  it("is an idle process for a terminal view, when there is no process at all to be kept: an ordinary session is given one", async () => {
    const held = chat(true);
    const ordinary = chat(false);
    expect(lifecycle.getWarm(held)).toBeUndefined();
    engine.ensureIdleSpawn(held, { cwd: "/tmp" } as never);
    await flush();
    expect(spawns).toHaveLength(0);
    expect(lifecycle.getWarm(held)).toBeUndefined();
    engine.ensureIdleSpawn(ordinary, { cwd: "/tmp" } as never);
    await flush();
    expect(spawns).toHaveLength(1);
  });

  it("is a message sent into a turn while it runs", async () => {
    const id = chat(true);
    void engine.run(heldOpts(id)).catch(() => {});
    await flush();
    expect(await engine.steer(id, "and another thing")).toBe("withdrawn");
    expect(spawns[0]!.writes).toEqual([]);
  });

  it("is a message sent into a turn, which the engine does not so much as look for a turn to take", async () => {
    const held = chat(true);
    const ordinary = chat(false);
    const looked = vi.spyOn((engine as any).active, "get");
    expect(await engine.steer(held, "and another thing")).toBe("withdrawn");
    expect(looked).not.toHaveBeenCalledWith(held);
    expect(await engine.steer(ordinary, "and another thing")).toBe("withdrawn");
    expect(looked).toHaveBeenCalledWith(ordinary);
  });

  it("is a result that says the engine's own sign-in or limits failed, when what stopped the turn was the hold", async () => {
    const id = chat(true);
    const ended = engine.run(heldOpts(id));
    await flush();
    (proxies.at(-1)!.opts!.onHeldRefusal as (violation: unknown) => void)({ kind: "loose", reason: "a request with a tool outside the list" });
    const result = await ended;
    expect(result.held).toMatchObject({ kind: "loose", engine: "claude" });
    expect(result.error).toBeUndefined();
    expect(result.rateLimit).toBeUndefined();
    expect(result.result).toBe("");
  });
});
