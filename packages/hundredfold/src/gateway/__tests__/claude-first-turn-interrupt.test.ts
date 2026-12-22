import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineResult, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../../sessions/turn/types.js";
import type { HookPayload } from "../hook-registry.js";

/**
 * A message sent while a chat's turn is running ends that turn and resumes its
 * conversation. Claude Code names a new conversation when it starts, but has
 * nothing to resume until it takes the first prompt: an id filed before then
 * is refused, and the chat was told Claude had lost a conversation that never
 * was. These run the real hook route, turn state machine and turn runner; only
 * the `claude` process is played by the test.
 */
const log = vi.hoisted(() => ({ warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("../../shared/logger.js", () => ({ logger: log }));

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-first-turn-interrupt-"));
const { handleApiRequest } = await import("../api.js");
const { HookRegistry } = await import("../hook-registry.js");
const { wireHeader, hookSessionIdKey } = await import("../../shared/wire-names.js");
const { TurnResolver } = await import("../../engines/claude-interactive.js");
const { processStartFailure } = await import("../../shared/process-start.js");
const { runTurn } = await import("../../sessions/turn/runner.js");
const { supersedeRunningTurn } = await import("../../sessions/turn/superseded.js");
const reg = await import("../../sessions/registry.js");
const { initDb } = await import("../../shared/db.js");

const SECRET = "relay-secret";
const INTERRUPTED = "Interrupted: new message received";
const STOPPED = "Interrupted by user";

async function relay(sessionId: string, hook: HookPayload): Promise<void> {
  const req = Readable.from([Buffer.from(JSON.stringify({ [hookSessionIdKey()]: sessionId, hook }))]) as IncomingMessage;
  req.method = "POST";
  req.url = "/api/internal/hook";
  req.headers = { host: "127.0.0.1:7799", [wireHeader("hook-secret")]: SECRET };
  (req as unknown as { socket: unknown }).socket = { remoteAddress: "127.0.0.1" };
  let status = 0;
  const res = { setHeader() { return this; }, writeHead(s: number) { status = s; return this; }, end() { return this; } } as unknown as ServerResponse;
  const hookRegistry = new HookRegistry();
  await handleApiRequest(req, res, {
    hookRegistry, hookSecret: SECRET, getConfig: () => ({ gateway: { host: "127.0.0.1" }, engines: { default: "claude" } }), connectors: new Map(), startTime: Date.now(),
  } as never);
  hookRegistry.dispose();
  expect(status).toBe(200);
}

interface Call { prompt: string; resume?: string }

/**
 * Claude Code as the gateway meets it. `cut` is how far its first process gets
 * before `how` ends the turn; a conversation exists once a prompt was taken,
 * and resuming any other id is refused in the CLI's own words.
 */
function claudeCli(cut: "started" | "prompted", how: "message" | "stop", sessionId: () => string) {
  const calls: Call[] = [];
  const saved = new Set<string>();
  const engine: Engine = {
    name: "claude",
    async run(opts): Promise<EngineResult> {
      calls.push({ prompt: opts.prompt, resume: opts.resumeSessionId });
      const resume = opts.resumeSessionId;
      if (resume && !saved.has(resume)) {
        return { sessionId: resume, result: "", error: processStartFailure("claude", { exitCode: 1, signal: 0 }, `No conversation found with session ID: ${resume}`) };
      }
      const id = resume ?? `conversation-${calls.length}`;
      const turn = new TurnResolver({ fallbackSessionId: resume });
      const hook = async (payload: HookPayload) => { turn.onHook(payload); await relay(sessionId(), payload); };
      await hook({ hook_event_name: "SessionStart", source: resume ? "resume" : "startup", session_id: id });
      const first = calls.length === 1;
      if (!first || cut === "prompted") {
        await hook({ hook_event_name: "UserPromptSubmit", prompt: opts.prompt, session_id: id });
        saved.add(id);
      }
      if (first) {
        if (how === "message") supersedeRunningTurn(reg.getSession(sessionId())!);
        turn.interrupt(how === "message" ? INTERRUPTED : STOPPED);
      } else {
        await hook({ hook_event_name: "Stop", last_assistant_message: "answered", session_id: id });
      }
      return turn.promise;
    },
  };
  return { engine, calls };
}

async function chat(cut: "started" | "prompted", how: "message" | "stop") {
  const id = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${cut}-${how}`, model: "opus" }).id;
  const notices: string[] = [];
  const surface: TurnSurface = {
    started: async () => {}, delta: () => {}, notice: async (text) => { notices.push(text); }, reply: async () => {}, waiting: async () => {}, settled: async () => {},
  };
  const { engine, calls } = claudeCli(cut, how, () => id);
  const send = async (prompt: string) => {
    reg.insertMessage(id, "user", prompt);
    const started = reg.beginSessionAttempt(id)!;
    await runTurn({
      session: reg.getSession(id)!, attemptToken: started.attemptToken!, prompt, attachments: [], engines: new Map([["claude", engine]]),
      config: { gateway: {}, engines: { default: "claude" }, sessions: {} } as unknown as HundredfoldConfig,
      gatewayBootId: "test-boot", connectorNames: [], channel: "web", user: "operator",
    }, surface);
  };
  const filed = () => reg.getEngineSessionRef(reg.getSession(id)!, "claude").id;
  return { send, filed, calls, notices, session: () => reg.getSession(id)! };
}

describe("a message that cuts off a chat's first turn", () => {
  beforeEach(() => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    vi.clearAllMocks();
  });

  it("resumes the conversation the turn was running, once Claude Code has it", async () => {
    const c = await chat("prompted", "message");
    await c.send("one");
    expect(c.filed()).toBe("conversation-1");

    await c.send("two");
    expect(c.calls.map((call) => call.resume)).toEqual([undefined, "conversation-1"]);
    expect(c.filed()).toBe("conversation-1");
    expect(c.notices).toEqual([]);
  });

  it("does not resume a conversation Claude Code only announced, and says nothing was lost", async () => {
    const c = await chat("started", "message");
    await c.send("one");
    expect(c.filed()).toBeUndefined();

    await c.send("two");
    // One start, not a refused resume and then another.
    expect(c.calls.map((call) => call.resume)).toEqual([undefined, undefined]);
    expect(c.calls[1]!.prompt).toMatch(/EARLIER MESSAGE:\none[\s\S]*CURRENT MESSAGE:\ntwo$/);
    expect(c.notices).toEqual([]);
    expect(c.session()).toMatchObject({ status: "idle", lastError: null });

    await c.send("three");
    expect(c.calls[2]).toEqual({ prompt: "three", resume: "conversation-2" });
  });

  it("tells the next turn what was said when the first was stopped before Claude Code read it", async () => {
    const c = await chat("started", "stop");
    await c.send("one");
    await c.send("two");

    expect(c.calls[1]!.resume).toBeUndefined();
    expect(c.calls[1]!.prompt).toMatch(/USER: one[\s\S]*CURRENT MESSAGE:\ntwo$/);
    expect(c.notices).toEqual([]);

    await c.send("three");
    expect(c.calls[2]).toEqual({ prompt: "three", resume: "conversation-2" });
  });

  it("logs the cause but posts no notice when an id with no conversation behind it was filed all the same", async () => {
    // The transcript follows the prompt hook by a moment, so a kill can still land between the two.
    const c = await chat("started", "message");
    await c.send("one");
    reg.recordEngineSessionId(c.session().id, "claude", "never-written");
    await c.send("two");

    expect(c.calls.map((call) => call.resume)).toEqual([undefined, "never-written", undefined]);
    expect(c.calls[2]!.prompt).toContain("two");
    expect(c.notices).toEqual([]);
    expect(log.warn.mock.calls.flat().join("\n")).toContain("No conversation found with session ID: never-written");
  });
});

describe("a chat whose conversation is really gone", () => {
  it("says what Claude Code reported, in the chat and in the log", async () => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    const c = await chat("prompted", "message");
    await c.send("one");
    await c.send("two"); // answered
    reg.recordEngineSessionId(c.session().id, "claude", "deleted-since");
    reg.insertMessage(c.session().id, "assistant", "answered");
    await c.send("three");

    expect(c.notices).toHaveLength(1);
    expect(c.notices[0]).toContain('it reported "No conversation found with session ID: deleted-since"');
    expect(log.warn.mock.calls.flat().join("\n")).toContain("No conversation found with session ID: deleted-since");
    expect(c.calls.at(-1)!.resume).toBeUndefined();
  });
});
