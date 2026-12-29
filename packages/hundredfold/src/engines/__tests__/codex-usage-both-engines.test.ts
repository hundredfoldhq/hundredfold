import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * One Codex thread used from the chat view (the headless engine) and from the CLI view (the interactive engine) in turn.
 * Codex keeps the thread's counters in its rollout, which both engines write and read, so each turn is counted from
 * the rollout and no engine counts the other's turns again. Both child processes are fakes: the headless one prints
 * its JSON events, the interactive one is a PTY whose rollout the test appends to, and each leaves the rollout lines
 * a real codex leaves.
 */
vi.mock("node:child_process", () => ({
  spawn: vi.fn((bin: string, args: string[], opts: unknown) => recordSpawn(bin, args, opts)),
}));
vi.mock("node-pty", () => ({
  spawn: vi.fn(() => ({
    pid: 5252,
    onData: () => {},
    onExit: () => {},
    on: () => {},
    kill: () => {},
    resize: () => {},
    write: () => {},
  })),
}));
const osMockState = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fsm = await import("node:fs");
  const pathm = await import("node:path");
  osMockState.home = fsm.mkdtempSync(pathm.join(actual.tmpdir(), "codex-both-home-"));
  const homedir = () => osMockState.home;
  return { ...actual, homedir, default: { ...((actual as any).default ?? actual), homedir } };
});

import { CodexEngine } from "../codex.js";
import { CodexInteractiveEngine } from "../codex-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import type { EngineResult } from "../../shared/types.js";
import { agentMessage, flush, recordSpawn, resetSpawnCalls, spawnCalls, threadStarted, turnCompleted } from "./helpers/codex-run.js";

const THREAD = "thread-both-engines";
const line = (obj: unknown) => JSON.stringify(obj) + "\n";
const counters = (input: number, output: number, cached = 0) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output });
const tokenCount = (usage: ReturnType<typeof counters>) =>
  line({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage } } });

describe("one Codex thread turned from both views", () => {
  let sessionsDir: string;
  let rollout: string;
  let lifecycle: PtyLifecycleManager;
  let headless: CodexEngine;
  let interactive: CodexInteractiveEngine;
  let total = 0;
  let turnSeq = 0;

  beforeEach(() => {
    resetSpawnCalls();
    sessionsDir = path.join(osMockState.home, ".codex", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    rollout = path.join(sessionsDir, `rollout-2026-07-20T00-00-00-${THREAD}.jsonl`);
    fs.rmSync(rollout, { force: true });
    fs.writeFileSync(rollout, line({ type: "session_meta", payload: { id: THREAD } }));
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 8 });
    headless = new CodexEngine({ codexSessionsDir: sessionsDir });
    interactive = new CodexInteractiveEngine(lifecycle);
    total = 0;
  });

  /** A turn of the chat view that uses 10,000 input and 100 output tokens. */
  async function chatTurn(resume: boolean): Promise<EngineResult> {
    const promise = headless.run({ prompt: "p", cwd: "/tmp", sessionId: "both", model: "gpt-5.5", resumeSessionId: resume ? THREAD : undefined } as any);
    await flush();
    const call = spawnCalls[spawnCalls.length - 1]!;
    total += 10_000;
    const usage = counters(total, (total / 10_000) * 100);
    fs.appendFileSync(rollout, tokenCount(usage));
    call.proc.emitStdout([threadStarted(THREAD), agentMessage("ok"), turnCompleted(usage), ""].join("\n"));
    call.proc.close(0);
    return promise;
  }

  /** A turn of the CLI view that uses the same. */
  async function cliTurn(): Promise<EngineResult> {
    const id = `t-${++turnSeq}`;
    const promise = interactive.run({ prompt: "p", cwd: "/tmp", sessionId: "both", model: "gpt-5.5", resumeSessionId: THREAD });
    total += 10_000;
    // The request's counters land mid-turn, then the turn completes.
    fs.appendFileSync(
      rollout,
      line({ type: "event_msg", payload: { type: "task_started", turn_id: id } })
      + tokenCount(counters(total, (total / 10_000) * 100))
      + line({ type: "event_msg", payload: { type: "task_complete", turn_id: id, last_agent_message: "ok" } }),
    );
    return promise;
  }

  const added = (result: EngineResult) => ({ input: result.usage?.[0]?.inputTokens, output: result.usage?.[0]?.outputTokens });

  it("records every turn with the tokens it used: chat, CLI, chat, chat, CLI", async () => {
    const results = [
      await chatTurn(false),
      await cliTurn(),
      await chatTurn(true),
      await chatTurn(true),
      await cliTurn(),
    ];
    expect(results.map(added)).toEqual(Array(5).fill({ input: 10_000, output: 100 }));
    expect(results.reduce((sum, r) => sum + (r.usage?.[0]?.inputTokens ?? 0), 0)).toBe(50_000);
    lifecycle.dispose();
  }, 30000);
});
