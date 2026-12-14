import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  EMPLOYEE,
  connectorMessage,
  connectorStub,
  createTestHome,
  engineResult,
  scriptedEngine,
  testConfig,
} from "./helpers/turn-parity-harness.js";
import type { EngineResult } from "../../shared/types.js";

/**
 * A resumed turn whose engine process dies before its session starts (an ssh
 * hop that drops, a crash on boot, an exec refusal) fails, and says why. It
 * must not also cost the session its conversation: the resume id is as good
 * as it was, so the next message picks the same conversation back up. Only
 * the CLI saying that conversation is gone (Claude Code, codex) clears it, and
 * then the turn is run once more in a fresh conversation handed the session's
 * recent messages, so the message it carried is still answered.
 */

createTestHome("hundredfold-start-failure-resume-");
const dbModule = await import("../../shared/db.js");
const { conversationOnAnotherAccountFailure, processStartFailure } = await import("../../shared/process-start.js");

let registry: typeof import("../registry.js");
let ManagerClass: typeof import("../manager.js").SessionManager;

beforeAll(async () => {
  [registry, { SessionManager: ManagerClass }] = await Promise.all([import("../registry.js"), import("../manager.js")]);
  dbModule.initDb();
});

beforeEach(() => {
  dbModule.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
});

const employee = { name: EMPLOYEE, engine: "claude", persona: "Start failure fixture" };

/** Two turns on one session: the first answers and files `native-1`, the second gets `second`, then `rest`. */
async function twoTurns(second: EngineResult, ...rest: EngineResult[]) {
  const claude = scriptedEngine("claude", [engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }), second, ...rest]);
  const resumedWith: Array<string | undefined> = [];
  const prompts: string[] = [];
  const run = claude.run.bind(claude);
  claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
    resumedWith.push(opts.resumeSessionId);
    prompts.push(opts.prompt ?? "");
    return run(opts);
  };
  const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "start-failure-boot");
  const key = `stub:start-failure-${Math.random().toString(16).slice(2)}`;
  // route() resolves once the queued turn has settled.
  const connector = connectorStub();
  const first = await manager.route(connectorMessage(key, "one"), connector, { employee: employee as never });
  const id = first!.sessionId;
  await manager.route(connectorMessage(key, "two"), connector, { employee: employee as never });
  return { session: registry.getSession(id)!, resumedWith, prompts, messages: registry.getMessages(id), replies: connector.replies };
}

describe("a resumed turn whose process never started its session", () => {
  it("runs the turn once more, so a start that fails once does not lose the message", async () => {
    const error = processStartFailure("claude", { exitCode: 255, signal: 0 }, "ssh: connect to host build-box port 22: Connection timed out");
    const { session, resumedWith, messages } = await twoTurns(
      engineResult({ error }),
      engineResult({ sessionId: "native-1", result: "answered on the second start", cost: 0.01, numTurns: 1 }),
    );

    expect(resumedWith).toEqual([undefined, "native-1", "native-1"]);
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(messages.map((message) => message.content)).toContain("answered on the second start");
    expect(messages.some((message) => message.content.includes("did not start"))).toBe(false);
  });

  it("fails with the process's reason when the second start fails too, and keeps the conversation to resume", async () => {
    const error = processStartFailure("claude", { exitCode: 255, signal: 0 }, "ssh: connect to host build-box port 22: Connection timed out");
    const { session, resumedWith } = await twoTurns(engineResult({ error }), engineResult({ error }));

    expect(resumedWith).toEqual([undefined, "native-1", "native-1"]);
    expect(session).toMatchObject({ status: "error", attemptOutcome: "failed", lastError: error });
    expect(registry.getEngineSessionRef(session, "claude").id).toBe("native-1");
  });

  it("does not run the turn again when Claude Code says it handed the prompt to a background session", async () => {
    const error = processStartFailure("claude", { exitCode: 1, signal: 0 }, "That session is running in the background (5a1c9d02). Your prompt was saved and will be sent to it when you next restart it. Run `claude stop 5a1c9d02` first to resume it here.");
    const { session, resumedWith } = await twoTurns(engineResult({ error }));

    expect(resumedWith).toEqual([undefined, "native-1"]);
    expect(session).toMatchObject({ status: "error", lastError: error });
  });

  it("answers in a fresh conversation when the second start is the one that finds the conversation gone", async () => {
    const down = processStartFailure("claude", { exitCode: 255, signal: 0 }, "ssh: connect to host build-box port 22: Connection timed out");
    const lost = processStartFailure("claude", { exitCode: 1, signal: 0 }, "No conversation found with session ID: native-1");
    const { session, resumedWith } = await twoTurns(
      engineResult({ error: down }),
      engineResult({ sessionId: "native-1", error: lost }),
      engineResult({ sessionId: "native-2", result: "answered afresh", cost: 0.01, numTurns: 1 }),
    );

    expect(resumedWith).toEqual([undefined, "native-1", "native-1", undefined]);
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(registry.getEngineSessionRef(session, "claude").id).toBe("native-2");
  });

  it("does not run an engine command twice when it fails to start", async () => {
    const error = processStartFailure("claude", { exitCode: 255, signal: 0 }, "ssh: connect to host build-box port 22: Connection timed out");
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ error }),
    ]);
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "start-failure-boot");
    const key = `stub:start-failure-${Math.random().toString(16).slice(2)}`;
    await manager.route(connectorMessage(key, "one"), connectorStub(), { employee: employee as never });
    await manager.route(connectorMessage(key, "/compact"), connectorStub(), { employee: employee as never });

    expect(claude.runs).toBe(2);
  });

  it("answers in a fresh conversation, given the session so far, when Claude Code no longer has the one it resumed", async () => {
    const error = processStartFailure("claude", { exitCode: 1, signal: 0 }, "No conversation found with session ID: native-1 Connection to build-box closed.");
    const { session, resumedWith, prompts, messages, replies } = await twoTurns(
      engineResult({ sessionId: "native-1", error }),
      engineResult({ sessionId: "native-2", result: "answered afresh", cost: 0.01, numTurns: 1 }),
    );

    expect(resumedWith).toEqual([undefined, "native-1", undefined]);
    expect(prompts[2]).toContain("could not be resumed");
    expect(prompts[2]).toContain("USER: one");
    expect(prompts[2]).toContain("ASSISTANT: hello");
    expect(prompts[2]).toMatch(/CURRENT MESSAGE:\ntwo$/);
    expect(prompts[2]).not.toContain("USER: two");
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(registry.getEngineSessionRef(session, "claude").id).toBe("native-2");
    expect(session.transportMeta?.["lostConversationEngine"]).toBeUndefined();
    expect(messages.map((message) => message.content)).toContain("answered afresh");
    expect(messages.some((message) => message.content.includes("did not start"))).toBe(false);
    // The chat says plainly that the engine's context was rebuilt rather than resumed,
    // once, and the history it already had is untouched.
    const notices = replies.filter((reply) => reply.includes("could not be resumed"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Claude no longer has the conversation");
    expect(messages.map((message) => message.content)).toEqual(expect.arrayContaining(["one", "hello", "two"]));
  });

  it("answers in a fresh conversation, given the session so far, when the one it resumed belongs to another Claude account", async () => {
    // The session's profile now signs in as another account than the one that
    // started its conversation: Claude Code will not resume it without copying
    // its history to that account, which the gateway does not do on its own.
    const error = conversationOnAnotherAccountFailure("claude", "native-1");
    const { session, resumedWith, prompts, messages, replies } = await twoTurns(
      engineResult({ sessionId: "native-1", error }),
      engineResult({ sessionId: "native-2", result: "answered afresh", cost: 0.01, numTurns: 1 }),
    );

    expect(resumedWith).toEqual([undefined, "native-1", undefined]);
    expect(prompts[2]).toContain("USER: one");
    expect(prompts[2]).toMatch(/CURRENT MESSAGE:\ntwo$/);
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(registry.getEngineSessionRef(session, "claude").id).toBe("native-2");
    expect(messages.map((message) => message.content)).toContain("answered afresh");
    const notices = replies.filter((reply) => reply.includes("could not be resumed"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("another account");
    expect(messages.some((message) => message.content.includes("belongs to another account") && message.role === "assistant" && !message.content.includes("could not be resumed"))).toBe(false);
  });

  it("tries a fresh conversation only once, and hands the session's next message the transcript", async () => {
    const error = processStartFailure("claude", { exitCode: 1, signal: 0 }, "No conversation found with session ID: native-1");
    const stillDown = processStartFailure("claude", { exitCode: 255, signal: 0 }, "ssh: connect to host build-box port 22: Connection refused");
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-1", error }),
      engineResult({ error: stillDown }),
      engineResult({ sessionId: "native-3", result: "back", cost: 0.01, numTurns: 1 }),
    ]);
    const calls: Array<{ resume?: string; prompt: string }> = [];
    const run = claude.run.bind(claude);
    claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
      calls.push({ resume: opts.resumeSessionId, prompt: opts.prompt ?? "" });
      return run(opts);
    };
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "start-failure-boot");
    const key = `stub:start-failure-${Math.random().toString(16).slice(2)}`;
    const first = await manager.route(connectorMessage(key, "one"), connectorStub(), { employee: employee as never });
    const id = first!.sessionId;
    await manager.route(connectorMessage(key, "two"), connectorStub(), { employee: employee as never });

    expect(calls.map((call) => call.resume)).toEqual([undefined, "native-1", undefined]);
    const failed = registry.getSession(id)!;
    expect(failed).toMatchObject({ status: "error", lastError: stillDown });
    expect(registry.getEngineSessionRef(failed, "claude").id).toBeUndefined();

    await manager.route(connectorMessage(key, "three"), connectorStub(), { employee: employee as never });
    expect(calls[3]!.resume).toBeUndefined();
    expect(calls[3]!.prompt).toContain("could not be resumed");
    expect(calls[3]!.prompt).toContain("USER: one\n\nASSISTANT: hello\n\nUSER: two");
    expect(calls[3]!.prompt).toMatch(/CURRENT MESSAGE:\nthree$/);
    const recovered = registry.getSession(id)!;
    expect(recovered).toMatchObject({ status: "idle" });
    expect(registry.getEngineSessionRef(recovered, "claude").id).toBe("native-3");
    expect(recovered.transportMeta?.["lostConversationEngine"]).toBeUndefined();
  });

  describe("a fresh conversation's turn that fails after starting", () => {
    const lost = processStartFailure("claude", { exitCode: 1, signal: 0 }, "No conversation found with session ID: native-1");

    /** "one" answers, "two" loses native-1 and its retry gets `retry`, then "three" is sent. */
    async function afterRetry(retry: EngineResult | ((sessionId: string) => EngineResult)) {
      let sessionId = "";
      const results: Array<EngineResult | ((sessionId: string) => EngineResult)> = [
        engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
        engineResult({ sessionId: "native-1", error: lost }),
        retry,
        engineResult({ sessionId: "native-3", result: "back", cost: 0.01, numTurns: 1 }),
      ];
      const calls: Array<{ resume?: string; prompt: string }> = [];
      const claude = scriptedEngine("claude", []);
      claude.run = async (opts: { sessionId?: string; resumeSessionId?: string; prompt?: string }) => {
        claude.runs += 1;
        calls.push({ resume: opts.resumeSessionId, prompt: opts.prompt ?? "" });
        const next = results.shift()!;
        return typeof next === "function" ? next(sessionId) : next;
      };
      const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "start-failure-boot");
      const key = `stub:start-failure-${Math.random().toString(16).slice(2)}`;
      const first = await manager.route(connectorMessage(key, "one"), connectorStub(), { employee: employee as never });
      sessionId = first!.sessionId;
      await manager.route(connectorMessage(key, "two"), connectorStub(), { employee: employee as never });
      const afterTwo = registry.getSession(sessionId)!;
      await manager.route(connectorMessage(key, "three"), connectorStub(), { employee: employee as never });
      return { afterTwo, third: calls[3]! };
    }

    it("still owes the transcript when it did no work", async () => {
      const { afterTwo, third } = await afterRetry(engineResult({ error: "Interactive engine: a turn is already running for this session" }));

      expect(afterTwo.transportMeta?.["lostConversationEngine"]).toBe("claude");
      expect(third.resume).toBeUndefined();
      expect(third.prompt).toContain("could not be resumed");
      expect(third.prompt).toMatch(/CURRENT MESSAGE:\nthree$/);
    });

    it("still owes the transcript when nothing filed the conversation it started", async () => {
      const { afterTwo, third } = await afterRetry(engineResult({ sessionId: "native-2", error: "exited mid-turn (code 1)", cost: 0.01, numTurns: 1 }));

      expect(afterTwo.transportMeta?.["lostConversationEngine"]).toBe("claude");
      expect(third.resume).toBeUndefined();
      expect(third.prompt).toContain("could not be resumed");
    });

    it("has delivered it once the conversation it started is filed, as Claude Code's SessionStart hook files it", async () => {
      const { afterTwo, third } = await afterRetry((sessionId) => {
        registry.recordEngineSessionId(sessionId, "claude", "native-2");
        return engineResult({ sessionId: "native-2", error: "exited mid-turn (code 1)", cost: 0.01, numTurns: 1 });
      });

      expect(afterTwo.transportMeta?.["lostConversationEngine"]).toBeUndefined();
      expect(third).toEqual({ resume: "native-2", prompt: "three" });
    });
  });

  it("does not re-run /compact in a fresh conversation, which would have nothing to compact", async () => {
    const error = processStartFailure("claude", { exitCode: 1, signal: 0 }, "No conversation found with session ID: native-1");
    const claude = scriptedEngine("claude", [
      engineResult({ sessionId: "native-1", result: "hello", cost: 0.01, numTurns: 1 }),
      engineResult({ sessionId: "native-1", error }),
    ]);
    const manager = new ManagerClass(testConfig(), new Map([["claude", claude]]) as never, "start-failure-boot");
    const key = `stub:start-failure-${Math.random().toString(16).slice(2)}`;
    const first = await manager.route(connectorMessage(key, "one"), connectorStub(), { employee: employee as never });
    await manager.route(connectorMessage(key, "/compact"), connectorStub(), { employee: employee as never });
    const session = registry.getSession(first!.sessionId)!;

    expect(claude.runs).toBe(2);
    expect(registry.getEngineSessionRef(session, "claude").id).toBeUndefined();
    // Still owed: the next ordinary message gets the transcript.
    expect(session.transportMeta?.["lostConversationEngine"]).toBe("claude");
  });

  it("drops the conversation when codex says it no longer has it", async () => {
    const output = "ERROR: No saved session found with ID native-1. Run `codex resume` without an ID to choose from existing sessions.";
    const error = processStartFailure("codex", { exitCode: 1, signal: 0 }, output);
    const { session } = await twoTurns(engineResult({ sessionId: "native-1", error }));

    expect(registry.getEngineSessionRef(session, "claude").id).toBeUndefined();
  });
});
