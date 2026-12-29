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
const { TOOLS_NOT_ATTACHED } = await import("../../sessions/held/handover.js");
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

/** The dashboard's reset, through its own route. */
async function reset(sessionId: string): Promise<void> {
  const req = Readable.from([]) as IncomingMessage;
  req.method = "POST";
  req.url = `/api/sessions/${sessionId}/reset`;
  req.headers = { host: "127.0.0.1:7799", authorization: "Bearer test-token" };
  (req as unknown as { socket: unknown }).socket = { remoteAddress: "127.0.0.1" };
  let status = 0;
  const res = { setHeader() { return this; }, writeHead(s: number) { status = s; return this; }, end() { return this; } } as unknown as ServerResponse;
  await handleApiRequest(req, res, {
    getConfig: () => ({ gateway: { host: "127.0.0.1" }, engines: { default: "claude" } }), connectors: new Map(), startTime: Date.now(), emit: () => {}, gatewayAuthToken: "test-token",
    sessionManager: { getEngine: () => undefined, getEngines: () => new Map(), getQueue: () => ({ clearQueue() {} }) },
  } as never);
  expect(status).toBe(200);
}

interface Call { prompt: string; resume?: string }

/** What the first process does before its turn ends; returns the result when the turn state machine is not what ends it. */
type FirstTurn = (t: {
  sessionId: string;
  conversation: string;
  hook: (payload: HookPayload) => Promise<void>;
  /** Claude Code takes the prompt, so the conversation exists. `lost`: its hook never reached the gateway. */
  takePrompt: (opts?: { lost: boolean }) => Promise<void>;
  /** End the turn as a newer message or the operator's stop does. */
  end: (how: "message" | "stop") => void;
  interrupt: (reason: string) => void;
}) => Promise<EngineResult | void>;

const cutOff = (cut: "started" | "prompted", how: "message" | "stop"): FirstTurn => async (t) => {
  if (cut === "prompted") await t.takePrompt();
  t.end(how);
};

/**
 * Claude Code as the gateway meets it: a conversation exists once a prompt was
 * taken, and resuming any other id is refused in the CLI's own words.
 */
function claudeCli(firstTurn: FirstTurn, sessionId: () => string) {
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
      const hook = async (payload: HookPayload) => { turn.onHook({ session_id: id, ...payload }); await relay(sessionId(), { session_id: id, ...payload }); };
      const takePrompt = async (o?: { lost: boolean }) => {
        saved.add(id);
        if (!o?.lost) await hook({ hook_event_name: "UserPromptSubmit", prompt: opts.prompt });
      };
      await hook({ hook_event_name: "SessionStart", source: resume ? "resume" : "startup" });
      if (calls.length === 1) {
        const end = (how: "message" | "stop") => {
          if (how === "message") supersedeRunningTurn(reg.getSession(sessionId())!);
          turn.interrupt(how === "message" ? INTERRUPTED : STOPPED);
        };
        const ended = await firstTurn({ sessionId: sessionId(), conversation: id, hook, takePrompt, end, interrupt: (reason) => turn.interrupt(reason) });
        if (ended) return ended;
      } else {
        await takePrompt();
        await hook({ hook_event_name: "Stop", last_assistant_message: "answered" });
      }
      return turn.promise;
    },
  };
  return { engine, calls, forget: () => saved.clear() };
}

async function chat(firstTurn: FirstTurn) {
  const id = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, model: "opus" }).id;
  const notices: string[] = [];
  const surface: TurnSurface = {
    started: async () => {}, delta: () => {}, notice: async (text) => { notices.push(text); }, reply: async () => {}, waiting: async () => {}, settled: async () => {},
  };
  const { engine, calls, forget } = claudeCli(firstTurn, () => id);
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
  return { send, filed, calls, notices, forget, session: () => reg.getSession(id)! };
}

describe("a message that cuts off a chat's first turn", () => {
  beforeEach(() => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    vi.clearAllMocks();
  });

  it("resumes the conversation the turn was running, once Claude Code has it", async () => {
    const c = await chat(cutOff("prompted", "message"));
    await c.send("one");
    expect(c.filed()).toBe("conversation-1");

    await c.send("two");
    expect(c.calls.map((call) => call.resume)).toEqual([undefined, "conversation-1"]);
    expect(c.filed()).toBe("conversation-1");
    expect(c.notices).toEqual([]);
  });

  it("does not resume a conversation Claude Code only announced, and says nothing was lost", async () => {
    const c = await chat(cutOff("started", "message"));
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
    const c = await chat(cutOff("started", "stop"));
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
    const c = await chat(cutOff("started", "message"));
    await c.send("one");
    reg.recordEngineSessionId(c.session().id, "claude", "never-written");
    await c.send("two");

    expect(c.calls.map((call) => call.resume)).toEqual([undefined, "never-written", undefined]);
    expect(c.calls[2]!.prompt).toContain("two");
    expect(c.notices).toEqual([]);
    expect(log.warn.mock.calls.flat().join("\n")).toContain("No conversation found with session ID: never-written");
  });
});

describe("a first turn that ended before Claude Code was heard", () => {
  beforeEach(() => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    vi.clearAllMocks();
  });

  it("starts clean after a reset, whether the turn was running or already stopped", async () => {
    const running = await chat(async (t) => { t.interrupt("Interrupted: session reset"); await reset(t.sessionId); });
    await running.send("one");
    await running.send("two");
    expect(running.calls[1]).toEqual({ prompt: "two", resume: undefined });

    const stopped = await chat(cutOff("started", "stop"));
    await stopped.send("one");
    await reset(stopped.session().id);
    await stopped.send("two");
    expect(stopped.calls[1]).toEqual({ prompt: "two", resume: undefined });
  });

  it("tells the next turn what was said when the turn was refused its tools", async () => {
    const c = await chat(async () => ({ sessionId: "", result: "", error: TOOLS_NOT_ATTACHED, conversationIntact: true }));
    await c.send("one");
    await c.send("try again");
    expect(c.calls[1]!.resume).toBeUndefined();
    expect(c.calls[1]!.prompt).toMatch(/USER: one[\s\S]*CURRENT MESSAGE:\ntry again$/);
  });

  it("keeps the conversation of a stopped turn whose prompt hook was lost, on the word of its tools", async () => {
    const c = await chat(async (t) => {
      await t.takePrompt({ lost: true });
      await t.hook({ hook_event_name: "PreToolUse", tool_name: "Bash" });
      t.end("stop");
      // As the stop route does: the row is no longer running, so the turn's own settle files nothing.
      reg.updateSession(t.sessionId, { status: "interrupted", attemptOutcome: "interrupted", lastError: STOPPED });
    });
    await c.send("one");
    await c.send("two");
    expect(c.calls[1]!.resume).toBe("conversation-1");
  });

  it("does not take a tool's late hook for the conversation of a session that was reset", async () => {
    const c = await chat(cutOff("prompted", "stop"));
    await c.send("one");
    await reset(c.session().id);
    await relay(c.session().id, { hook_event_name: "PostToolUse", tool_name: "Bash", session_id: "conversation-1" });
    expect(c.filed()).toBeUndefined();
  });

  it("leaves a pending history pointer to say what was said", async () => {
    const c = await chat(cutOff("started", "stop"));
    reg.insertMessage(c.session().id, "user", "old question");
    reg.insertMessage(c.session().id, "assistant", "old answer");
    reg.updateSession(c.session().id, { transportMeta: { engineSyncTarget: "claude", engineSyncSince: new Date(0).toISOString(), engineSyncMode: "pointer" } });
    await c.send("one");
    await c.send("two");
    expect(c.calls[1]!.prompt).toContain("This session was switched");
    expect(c.calls[1]!.prompt).not.toContain("ASSISTANT: old answer");
  });
});

describe("a chat whose conversation is really gone", () => {
  it("says what Claude Code reported, in the chat and in the log", async () => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    const c = await chat(cutOff("prompted", "message"));
    await c.send("one");
    await c.send("two"); // answered
    reg.recordEngineSessionId(c.session().id, "claude", "deleted-since");
    await c.send("three");

    expect(c.notices).toHaveLength(1);
    expect(c.notices[0]).toContain('it reported "No conversation found with session ID: deleted-since"');
    expect(log.warn.mock.calls.flat().join("\n")).toContain("No conversation found with session ID: deleted-since");
    expect(c.calls.at(-1)!.resume).toBeUndefined();
  });

  it("says so when the lost conversation had begun to answer, though none of it was kept", async () => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    const c = await chat(async (t) => {
      await t.takePrompt();
      reg.insertPartialMessage(t.sessionId, "assistant", "Here is the start of an answer", 1);
      t.end("message");
    });
    await c.send("one");
    c.forget();
    await c.send("two");
    expect(c.calls.map((call) => call.resume)).toEqual([undefined, "conversation-1", undefined]);
    expect(c.notices).toHaveLength(1);
  });

  it("says so when a later turn was heard, though the first was not", async () => {
    initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    const c = await chat(cutOff("prompted", "message"));
    await c.send("one");
    await c.send("two"); // answered
    initDb().exec("DELETE FROM messages WHERE role = 'assistant'"); // no row left to say so
    c.forget();
    await c.send("three");
    expect(c.notices).toHaveLength(1);
  });
});
