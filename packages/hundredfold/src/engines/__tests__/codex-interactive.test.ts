import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * The PTY is mocked. `spawn()` records the (bin, args) it was called with into
 * `spawnCalls` and returns a controllable fake IPty, so the effort/model arg
 * plumbing and the respawn-on-param-change behaviour can be asserted without a
 * real codex process.
 */
interface FakePty {
  pid: number;
  _exitCode: number | null;
  onData: (cb: (d: string) => void) => void;
  onExit: (cb: (e: { exitCode: number }) => void) => void;
  on: (event: string, cb: (...a: any[]) => void) => void;
  kill: (sig?: string) => void;
  resize: (cols: number, rows: number) => void;
  write: (data: string) => void;
  _exit: (code?: number) => void;
}

interface SpawnCall { bin: string; args: string[]; proc: FakePty }

const spawnCalls: SpawnCall[] = [];

function makeFakePty(): FakePty {
  let exitCb: ((e: { exitCode: number }) => void) | undefined;
  const p: FakePty = {
    pid: 5252,
    _exitCode: null,
    onData: () => {},
    onExit: (cb) => { exitCb = cb; },
    on: () => {},
    kill: () => {},
    resize: () => {},
    write: () => {},
    _exit: (code = 0) => { p._exitCode = code; exitCb?.({ exitCode: code }); },
  };
  return p;
}

vi.mock("node-pty", () => ({
  spawn: vi.fn((bin: string, args: string[]) => {
    const proc = makeFakePty();
    spawnCalls.push({ bin, args, proc });
    return proc as unknown as import("node-pty").IPty;
  }),
}));

/**
 * Redirect os.homedir() to a temp dir so the engine's module-level
 * CODEX_SESSIONS_DIR (~/.codex/sessions) points at a sandbox the run-level
 * tests can write transcript fixtures into. Everything else on node:os stays
 * real. The temp home is created inside the factory (runs before the engine
 * module is imported) and exposed via the hoisted state object.
 */
const osMockState = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fsm = await import("node:fs");
  const pathm = await import("node:path");
  osMockState.home = fsm.mkdtempSync(pathm.join(actual.tmpdir(), "codex-it-home-"));
  const homedir = () => osMockState.home;
  return { ...actual, homedir, default: { ...((actual as any).default ?? actual), homedir } };
});

import { codexTranscriptLineToDeltas, CodexInteractiveEngine } from "../codex-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { costOfUsage } from "../../shared/model-pricing.js";

/** Find the `-c model_reasoning_effort="..."` value in a codex arg list, if present. */
function reasoningEffortArg(args: string[]): string | undefined {
  const i = args.indexOf("-c");
  if (i < 0) return undefined;
  const m = /^model_reasoning_effort="(.*)"$/.exec(args[i + 1] ?? "");
  return m?.[1];
}

beforeEach(() => {
  spawnCalls.length = 0;
});

const TOOL_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("picture")]).toString("base64");

describe("CodexInteractiveEngine transcript parsing", () => {
  it("extracts the session id from session_meta", () => {
    const parsed = codexTranscriptLineToDeltas(JSON.stringify({
      type: "session_meta",
      payload: { id: "codex-session-1" },
    }));
    expect(parsed.sessionId).toBe("codex-session-1");
    expect(parsed.deltas).toEqual([]);
  });

  it("maps assistant messages to text deltas and doneText", () => {
    const parsed = codexTranscriptLineToDeltas(JSON.stringify({
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "done" }],
      },
    }));
    expect(parsed.doneText).toBe("done");
    expect(parsed.deltas).toEqual([{ type: "text", content: "done" }]);
  });

  it("maps function calls to tool deltas", () => {
    expect(codexTranscriptLineToDeltas(JSON.stringify({
      type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: "call-1" },
    })).deltas).toEqual([{
      type: "tool_use",
      content: "Using exec_command",
      toolName: "exec_command",
      toolId: "call-1",
    }]);

    expect(codexTranscriptLineToDeltas(JSON.stringify({
      type: "response_item",
      payload: { type: "function_call_output", call_id: "call-1" },
    })).deltas).toEqual([{
      type: "tool_result",
      content: "Done",
      toolId: "call-1",
    }]);
  });

  it("carries a picture a call returned as an input_image part", () => {
    const [delta] = codexTranscriptLineToDeltas(JSON.stringify({
      type: "response_item",
      payload: { type: "function_call_output", call_id: "call-img", output: [{ type: "input_image", image_url: `data:image/png;base64,${TOOL_PNG}` }] },
    })).deltas;
    expect(delta).toMatchObject({ type: "tool_result", toolId: "call-img", toolImages: [{ mimeType: "image/png", data: TOOL_PNG }] });
  });

  it("correlates a successful MCP receipt with the native Codex call id", () => {
    expect(codexTranscriptLineToDeltas(JSON.stringify({
      type: "response_item",
      payload: {
        type: "function_call_output",
        call_id: "call-1",
        output: '{"activityReceiptId":"todo:wi_release"}',
      },
    })).deltas).toEqual([{
      type: "tool_result",
      content: "Done",
      toolId: "call-1",
      activityReceiptId: "todo:wi_release",
    }]);
  });

  it("uses last_token_usage for context deltas", () => {
    const parsed = codexTranscriptLineToDeltas(JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 9_282_000 },
          last_token_usage: { input_tokens: 42_000 },
        },
      },
    }));
    expect(parsed.contextTokens).toBe(42_000);
    expect(parsed.deltas).toEqual([{ type: "context", content: "42000" }]);
  });

  it("omits the context update when only cumulative total_token_usage is present (no impossible meter)", () => {
    // A long codex session: total_token_usage is the running cumulative input
    // billed across ALL turns (here below the 1M guard, but still NOT the context
    // window fill). With no last_token_usage we must emit nothing rather than
    // surface the cumulative figure as the meter value.
    const parsed = codexTranscriptLineToDeltas(JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { total_token_usage: { input_tokens: 800_000 } },
      },
    }));
    expect(parsed.contextTokens).toBeUndefined();
    expect(parsed.deltas).toEqual([]);
  });

  it("omits the context update when last_token_usage input_tokens is zero/missing", () => {
    const parsed = codexTranscriptLineToDeltas(JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 500_000 },
          last_token_usage: { output_tokens: 10 },
        },
      },
    }));
    expect(parsed.contextTokens).toBeUndefined();
    expect(parsed.deltas).toEqual([]);
  });
});

describe("codexTranscriptLineToDeltas — terminal markers", () => {
  it("parses task_complete with last_agent_message", () => {
    const line = JSON.stringify({
      timestamp: "2026-06-10T06:19:26.649Z",
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "t-1", last_agent_message: "All done." },
    });
    const parsed = codexTranscriptLineToDeltas(line);
    expect(parsed.taskComplete).toEqual({ lastAgentMessage: "All done.", turnId: "t-1" });
    expect(parsed.deltas).toEqual([]);
  });

  it("parses task_complete without last_agent_message", () => {
    const line = JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "t-2" } });
    expect(codexTranscriptLineToDeltas(line).taskComplete).toEqual({ lastAgentMessage: undefined, turnId: "t-2" });
  });

  it("parses turn_aborted", () => {
    const line = JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted", turn_id: "t-3" } });
    expect(codexTranscriptLineToDeltas(line).turnAborted).toEqual({ turnId: "t-3" });
  });

  it("parses task_started with turn id", () => {
    const line = JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "t-9" } });
    expect(codexTranscriptLineToDeltas(line).taskStarted).toEqual({ turnId: "t-9" });
  });

  it("empty-string last_agent_message is preserved as a string", () => {
    const line = JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "t-5", last_agent_message: "" } });
    expect(codexTranscriptLineToDeltas(line).taskComplete).toEqual({ lastAgentMessage: "", turnId: "t-5" });
  });

  it("task_started carries no terminal markers", () => {
    const line = JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "t-4" } });
    const parsed = codexTranscriptLineToDeltas(line);
    expect(parsed.taskComplete).toBeUndefined();
    expect(parsed.turnAborted).toBeUndefined();
  });
});

describe("CodexInteractiveEngine — effort/model PTY args + respawn", () => {
  let lifecycle: PtyLifecycleManager;
  let engine: CodexInteractiveEngine;

  beforeEach(() => {
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 8 });
    engine = new CodexInteractiveEngine(lifecycle);
  });

  function lastArgs(): string[] {
    return spawnCalls[spawnCalls.length - 1]!.args;
  }

  it("forwards model and effortLevel into the idle-spawned codex CLI args", () => {
    engine.ensureIdleSpawn("sess-1", {
      model: "gpt-5.5",
      effortLevel: "high",
      cwd: "/tmp",
      cols: 100,
      rows: 40,
    });
    const args = lastArgs();
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("gpt-5.5");
    expect(reasoningEffortArg(args)).toBe("high");
    lifecycle.dispose();
  });

  it("drops Claude-only --chrome cliFlags before spawning the interactive codex PTY", async () => {
    const run = engine.run({
      prompt: "hello",
      sessionId: "sess-flags",
      cwd: "/tmp",
      model: "gpt-5.5",
      cliFlags: ["--chrome", "--some-codex-flag"],
    } as any);
    const args = lastArgs();
    expect(args).not.toContain("--chrome");
    expect(args).toContain("--some-codex-flag");
    spawnCalls[spawnCalls.length - 1]!.proc._exit(0);
    await run;
    lifecycle.dispose();
  });

  // A prompt starting with `-` is read by codex's clap parser as a flag and kills
  // the spawn with `unexpected argument` — the positionals must sit behind `--`.
  it.each(["- ", "-p do the thing", "--json output please", "-"])(
    "passes the dash-leading prompt %j as a positional, not a flag",
    async (prompt) => {
      const run = engine.run({ prompt, sessionId: "sess-dash", cwd: "/tmp", model: "gpt-5.5" } as any);
      const args = lastArgs();
      const separator = args.indexOf("--");
      expect(separator).toBeGreaterThanOrEqual(0);
      expect(args.slice(separator + 1)).toEqual([prompt]);
      spawnCalls[spawnCalls.length - 1]!.proc._exit(0);
      await run;
      lifecycle.dispose();
    },
  );

  it("passes a dash-leading prompt and the resume id as positionals on a resumed PTY", async () => {
    const run = engine.run({
      prompt: "- ",
      sessionId: "sess-dash-resume",
      cwd: "/tmp",
      model: "gpt-5.5",
      resumeSessionId: "thread-abc",
    } as any);
    const args = lastArgs();
    const separator = args.indexOf("--");
    expect(separator).toBeGreaterThanOrEqual(0);
    expect(args.slice(separator + 1)).toEqual(["thread-abc", "- "]);
    spawnCalls[spawnCalls.length - 1]!.proc._exit(0);
    await run;
    lifecycle.dispose();
  });

  it('omits the reasoning-effort flag when effortLevel is "default" or absent', () => {
    engine.ensureIdleSpawn("sess-default", { model: "gpt-5.5", effortLevel: "default" });
    expect(reasoningEffortArg(lastArgs())).toBeUndefined();

    engine.ensureIdleSpawn("sess-none", { model: "gpt-5.5" });
    expect(reasoningEffortArg(lastArgs())).toBeUndefined();
    lifecycle.dispose();
  });

  it("does NOT respawn the idle PTY when model/effort are unchanged", () => {
    engine.ensureIdleSpawn("sess-2", { model: "gpt-5.5", effortLevel: "low" });
    expect(spawnCalls).toHaveLength(1);
    // Same params again (e.g. a reconnecting viewer) — reuse the warm PTY.
    engine.ensureIdleSpawn("sess-2", { model: "gpt-5.5", effortLevel: "low" });
    expect(spawnCalls).toHaveLength(1);
    lifecycle.dispose();
  });

  it("explicitly restarts a warm PTY and reports its exit to snapshot subscribers", async () => {
    engine.ensureIdleSpawn("sess-restart", { model: "gpt-5.5", effortLevel: "low" });
    const first = spawnCalls[0]!.proc;
    const controls: string[] = [];
    const subscription = engine.subscribeWithSnapshot(
      "sess-restart",
      () => {},
      (event) => controls.push(event.type),
    );
    await subscription.snapshot;
    subscription.start();

    engine.restartPty("sess-restart", { model: "gpt-5.5", effortLevel: "low" });

    expect(spawnCalls).toHaveLength(2);
    first._exit(1);
    expect(controls).toContain("restoring");
    subscription.unsubscribe();
    lifecycle.dispose();
  });

  it("respawns the idle PTY when effortLevel changes (CLI binds effort at spawn)", () => {
    engine.ensureIdleSpawn("sess-3", { model: "gpt-5.5", effortLevel: "low" });
    expect(spawnCalls).toHaveLength(1);
    engine.ensureIdleSpawn("sess-3", { model: "gpt-5.5", effortLevel: "high" });
    expect(spawnCalls).toHaveLength(2);
    expect(reasoningEffortArg(lastArgs())).toBe("high");
    lifecycle.dispose();
  });

  it("respawns the idle PTY when the model changes", () => {
    engine.ensureIdleSpawn("sess-4", { model: "gpt-5.5", effortLevel: "medium" });
    expect(spawnCalls).toHaveLength(1);
    engine.ensureIdleSpawn("sess-4", { model: "gpt-5.5-codex", effortLevel: "medium" });
    expect(spawnCalls).toHaveLength(2);
    const args = lastArgs();
    expect(args[args.indexOf("--model") + 1]).toBe("gpt-5.5-codex");
    lifecycle.dispose();
  });

  it("respawns the idle PTY when the resume session id changes", () => {
    engine.ensureIdleSpawn("sess-resume", { engineSessionId: "codex-a", cwd: "/tmp" });
    expect(spawnCalls).toHaveLength(1);
    engine.ensureIdleSpawn("sess-resume", { engineSessionId: "codex-b", cwd: "/tmp" });
    expect(spawnCalls).toHaveLength(2);
    const args = lastArgs();
    expect(args).toContain("resume");
    expect(args).toContain("codex-b");
    lifecycle.dispose();
  });

  it("respawns the idle PTY when cwd or bin changes", () => {
    engine.ensureIdleSpawn("sess-env", { cwd: "/tmp/a", bin: "/tmp/codex-a" });
    expect(spawnCalls).toHaveLength(1);

    engine.ensureIdleSpawn("sess-env", { cwd: "/tmp/b", bin: "/tmp/codex-a" });
    expect(spawnCalls).toHaveLength(2);

    engine.ensureIdleSpawn("sess-env", { cwd: "/tmp/b", bin: "/tmp/codex-b" });
    expect(spawnCalls).toHaveLength(3);
    expect(spawnCalls[2]!.bin).toBe("/tmp/codex-b");
    lifecycle.dispose();
  });

  it("respawns a warm PTY when run-level cliFlags change", async () => {
    engine.ensureIdleSpawn("sess-run-flags", { cwd: "/tmp" });
    expect(spawnCalls).toHaveLength(1);

    const run = engine.run({
      prompt: "hello",
      sessionId: "sess-run-flags",
      cwd: "/tmp",
      cliFlags: ["--some-codex-flag"],
    } as any);
    expect(spawnCalls).toHaveLength(2);
    expect(lastArgs()).toContain("--some-codex-flag");
    spawnCalls[spawnCalls.length - 1]!.proc._exit(0);
    await run;
    lifecycle.dispose();
  });
});

describe("CodexInteractiveEngine — terminal-marker gating + transcript discovery (run level)", () => {
  // os.homedir() is mocked to a temp dir (see vi.mock above), so the engine's
  // CODEX_SESSIONS_DIR points at <tmp>/.codex/sessions and these tests can plant
  // transcript fixtures the discovery poll (200ms) + tailer (250ms) pick up live.
  let lifecycle: PtyLifecycleManager;
  let engine: CodexInteractiveEngine;
  let sessionsDir: string;
  let fileSeq = 0;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const line = (obj: unknown) => JSON.stringify(obj) + "\n";
  const sessionMeta = (id: string) => line({ type: "session_meta", payload: { id } });
  const taskStarted = (turnId: string) => line({ type: "event_msg", payload: { type: "task_started", turn_id: turnId } });
  const tokenCount = (usage: { input_tokens: number; cached_input_tokens: number; output_tokens: number }) =>
    line({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage } } });
  const taskComplete = (turnId: string, msg: string) =>
    line({ type: "event_msg", payload: { type: "task_complete", turn_id: turnId, last_agent_message: msg } });
  const turnAborted = (turnId: string) => line({ type: "event_msg", payload: { type: "turn_aborted", turn_id: turnId } });
  const assistantMessage = (text: string) =>
    line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } });

  beforeEach(() => {
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 8 });
    engine = new CodexInteractiveEngine(lifecycle);
    sessionsDir = path.join(osMockState.home, ".codex", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
  });

  function freshTranscriptPath(): string {
    return path.join(sessionsDir, `rollout-it-${++fileSeq}.jsonl`);
  }

  it("ignores a stale task_complete replayed before task_started, settles on the matched one", async () => {
    const run = engine.run({ prompt: "hi", sessionId: "it-gate-1", cwd: "/tmp" });
    let settled = false;
    void run.then(() => { settled = true; });

    // The fresh rollout appears pre-seeded with a STALE terminal marker (no
    // task_started) — e.g. replayed history. It must NOT settle the turn.
    const file = freshTranscriptPath();
    fs.writeFileSync(file, sessionMeta("codex-it-1") + taskComplete("t-old", "STALE"));
    await sleep(800); // discovery (200ms) + tailer attach/replay window
    expect(settled).toBe(false);

    // The real turn: matched task_started → task_complete settles immediately.
    fs.appendFileSync(file, taskStarted("t-new") + assistantMessage("fresh answer") + taskComplete("t-new", "fresh answer"));
    const result = await run;
    expect(result.result).toBe("fresh answer");
    expect(result.error).toBeUndefined();
    expect(result.sessionId).toBe("codex-it-1");
    lifecycle.dispose();
  }, 15000);

  it("ignores a terminal marker whose turn id mismatches the started turn", async () => {
    const run = engine.run({ prompt: "hi", sessionId: "it-gate-2", cwd: "/tmp" });
    let settled = false;
    void run.then(() => { settled = true; });

    const file = freshTranscriptPath();
    fs.writeFileSync(file, sessionMeta("codex-it-2") + taskStarted("t-a") + taskComplete("t-b", "WRONG"));
    await sleep(800);
    expect(settled).toBe(false);

    fs.appendFileSync(file, taskComplete("t-a", "RIGHT"));
    const result = await run;
    expect(result.result).toBe("RIGHT");
    lifecycle.dispose();
  }, 15000);

  it("turn_aborted settles the turn only after this turn's task_started", async () => {
    const run = engine.run({ prompt: "hi", sessionId: "it-gate-3", cwd: "/tmp" });
    let settled = false;
    void run.then(() => { settled = true; });

    const file = freshTranscriptPath();
    fs.writeFileSync(file, sessionMeta("codex-it-3") + turnAborted("t-old"));
    await sleep(800); // stale abort ignored — turn still pending
    expect(settled).toBe(false);

    fs.appendFileSync(file, taskStarted("t-x") + turnAborted("t-x"));
    const result = await run;
    expect(result.error).toBe("Interrupted: codex turn aborted");
    lifecycle.dispose();
  }, 15000);

  it("discovery ignores a pre-existing transcript that another process appends to", async () => {
    // A foreign rollout exists BEFORE this turn starts...
    const foreign = path.join(sessionsDir, `rollout-foreign-${++fileSeq}.jsonl`);
    fs.writeFileSync(foreign, sessionMeta("codex-foreign"));

    const run = engine.run({ prompt: "hi", sessionId: "it-disc-1", cwd: "/tmp" });
    // ...and gets appended (mtime bump) by the OTHER codex process mid-discovery.
    // The old mtime arm would attach fromBeginning and settle with FOREIGN.
    fs.appendFileSync(foreign, taskStarted("t-f") + taskComplete("t-f", "FOREIGN"));
    await sleep(800);

    // Our own brand-new rollout appears — discovery must pick it, not the foreign one.
    const own = freshTranscriptPath();
    fs.writeFileSync(own, sessionMeta("codex-own") + taskStarted("t-o") + taskComplete("t-o", "OWN"));
    const result = await run;
    expect(result.result).toBe("OWN");
    expect(result.sessionId).toBe("codex-own");
    lifecycle.dispose();
  }, 15000);

  it("does not debounce-complete an assistant message when tool activity follows", async () => {
    const run = engine.run({ prompt: "hi", sessionId: "it-tool-1", cwd: "/tmp" });
    let settled = false;
    void run.then(() => { settled = true; });

    const file = freshTranscriptPath();
    fs.writeFileSync(file, sessionMeta("codex-tool-1") + taskStarted("t-tool") + assistantMessage("working"));
    await sleep(800);
    fs.appendFileSync(file, line({
      type: "response_item",
      payload: { type: "function_call", name: "exec_command", call_id: "call-1" },
    }));
    await sleep(3500);
    expect(settled).toBe(false);

    fs.appendFileSync(file, taskComplete("t-tool", "finished"));
    const result = await run;
    expect(result.result).toBe("finished");
    lifecycle.dispose();
  }, 15000);

  it("prices cumulative token deltas once per turn", async () => {
    const first = engine.run({
      prompt: "first",
      sessionId: "it-cost",
      cwd: "/tmp",
      model: "gpt-5.5",
    });
    const file = freshTranscriptPath();
    fs.writeFileSync(
      file,
      sessionMeta("codex-cost")
      + taskStarted("t-1")
      + tokenCount({ input_tokens: 1_000, cached_input_tokens: 200, output_tokens: 100 })
      + tokenCount({ input_tokens: 5_000, cached_input_tokens: 1_200, output_tokens: 600 })
      + taskComplete("t-1", "first done"),
    );
    const firstResult = await first;
    // A new thread counts from zero, so the request before the turn's second counter is in it.
    expect(firstResult.cost).toBe(costOfUsage("gpt-5.5", {
      inputTokens: 3_800,
      cachedInputTokens: 1_200,
      outputTokens: 600,
    }));

    const second = engine.run({
      prompt: "second",
      sessionId: "it-cost",
      resumeSessionId: "codex-cost",
      cwd: "/tmp",
      model: "gpt-5.5",
    });
    fs.appendFileSync(
      file,
      taskStarted("t-2")
      + tokenCount({ input_tokens: 8_000, cached_input_tokens: 2_200, output_tokens: 1_000 })
      + taskComplete("t-2", "second done"),
    );
    const secondResult = await second;
    expect(secondResult.cost).toBe(costOfUsage("gpt-5.5", {
      inputTokens: 2_000,
      cachedInputTokens: 1_000,
      outputTokens: 400,
    }));
    expect(firstResult.cost! + secondResult.cost!).toBeCloseTo(costOfUsage("gpt-5.5", {
      inputTokens: 5_800,
      cachedInputTokens: 2_200,
      outputTokens: 1_000,
    })!, 12);
    lifecycle.dispose();
  }, 15000);

  it("reports each turn's tokens by kind beside its cost: only the growth of the counters, cached ones out of the input", async () => {
    const first = engine.run({ prompt: "first", sessionId: "it-usage", cwd: "/tmp", model: "gpt-5.5" });
    const file = freshTranscriptPath();
    fs.writeFileSync(
      file,
      sessionMeta("codex-usage")
      + taskStarted("t-1")
      + tokenCount({ input_tokens: 1_000, cached_input_tokens: 200, output_tokens: 100 })
      + tokenCount({ input_tokens: 5_000, cached_input_tokens: 1_200, output_tokens: 600 })
      + taskComplete("t-1", "first done"),
    );
    const firstResult = await first;
    expect(firstResult.usage).toEqual([{
      model: "gpt-5.5", inputTokens: 3_800, outputTokens: 600, cacheReadTokens: 1_200, cacheWriteTokens: 0, cost: firstResult.cost,
    }]);

    const second = engine.run({ prompt: "second", sessionId: "it-usage", resumeSessionId: "codex-usage", cwd: "/tmp", model: "gpt-5.5" });
    fs.appendFileSync(
      file,
      taskStarted("t-2")
      + tokenCount({ input_tokens: 8_000, cached_input_tokens: 2_200, output_tokens: 1_000 })
      + taskComplete("t-2", "second done"),
    );
    const secondResult = await second;
    expect(secondResult.usage).toEqual([expect.objectContaining({ inputTokens: 2_000, outputTokens: 400, cacheReadTokens: 1_000, cost: secondResult.cost })]);
    lifecycle.dispose();
  }, 15000);
  describe("what a turn counts on from: the thread's rollout, never this engine's memory", () => {
    const counters = (input: number, output = 0, cached = 0) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output });
    const usageOf = (result: { usage?: Array<{ inputTokens: number; outputTokens: number }> }) =>
      ({ input: result.usage?.[0]?.inputTokens, output: result.usage?.[0]?.outputTokens });
    const turn = (id: string, ...totals: ReturnType<typeof counters>[]) =>
      taskStarted(id) + totals.map(tokenCount).join("") + taskComplete(id, `${id} done`);

    it("counts the first request of a new thread's first turn", async () => {
      const run = engine.run({ prompt: "p", sessionId: "it-new", cwd: "/tmp", model: "gpt-5.5" });
      fs.writeFileSync(freshTranscriptPath(), sessionMeta("codex-new") + turn("t-1", counters(7_000, 70)));
      // One counter only: it is the whole turn, not the turn's starting point.
      expect(usageOf(await run)).toEqual({ input: 7_000, output: 70 });
      lifecycle.dispose();
    }, 15000);

    it("counts on from the rollout for a thread resumed after its process was released", async () => {
      const file = freshTranscriptPath();
      const first = engine.run({ prompt: "p", sessionId: "it-rel", cwd: "/tmp", model: "gpt-5.5" });
      fs.writeFileSync(file, sessionMeta("codex-rel") + turn("t-1", counters(10_000, 100)));
      expect(usageOf(await first)).toEqual({ input: 10_000, output: 100 });

      lifecycle.releaseSession("it-rel");
      const second = engine.run({ prompt: "p", sessionId: "it-rel", resumeSessionId: "codex-rel", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-2", counters(15_000, 150), counters(20_000, 200)));
      expect(usageOf(await second)).toEqual({ input: 10_000, output: 100 });
      lifecycle.dispose();
    }, 15000);

    it("counts on from the rollout for a thread resumed by a restarted gateway, whose first counter is mid-turn", async () => {
      const file = freshTranscriptPath();
      fs.writeFileSync(file, sessionMeta("codex-restart") + turn("t-1", counters(10_000, 100)));
      const restarted = new CodexInteractiveEngine(new PtyLifecycleManager({ maxLivePtys: 8 }));
      const run = restarted.run({ prompt: "p", sessionId: "it-restart", resumeSessionId: "codex-restart", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-2", counters(14_000, 140), counters(20_000, 200)));
      // The old way took 14,000 as the starting point and missed the turn's first request.
      expect(usageOf(await run)).toEqual({ input: 10_000, output: 100 });
    }, 15000);

    it("reports no tokens and no cost when a resumed thread's past holds no counters, and counts the next turn", async () => {
      const file = freshTranscriptPath();
      fs.writeFileSync(file, sessionMeta("codex-blind"));
      const first = engine.run({ prompt: "p", sessionId: "it-blind", resumeSessionId: "codex-blind", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-1", counters(10_000, 100)));
      const firstResult = await first;
      expect(firstResult).not.toHaveProperty("usage");
      expect(firstResult).not.toHaveProperty("cost");

      const second = engine.run({ prompt: "p", sessionId: "it-blind", resumeSessionId: "codex-blind", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-2", counters(16_000, 160)));
      expect(usageOf(await second)).toEqual({ input: 6_000, output: 60 });
      lifecycle.dispose();
    }, 15000);

    it("reads the past of a rollout longer than one read chunk", async () => {
      const file = freshTranscriptPath();
      const filler = assistantMessage("x".repeat(200)).repeat(1_000); // ~220 KB after the last counter
      fs.writeFileSync(file, sessionMeta("codex-long") + turn("t-1", counters(10_000, 100)) + filler);
      const run = engine.run({ prompt: "p", sessionId: "it-long", resumeSessionId: "codex-long", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-2", counters(13_000, 130)));
      expect(usageOf(await run)).toEqual({ input: 3_000, output: 30 });
      lifecycle.dispose();
    }, 15000);

    it("reports what a turn aborted after a counter spent, and the next turn does not count it again", async () => {
      const file = freshTranscriptPath();
      const first = engine.run({ prompt: "p", sessionId: "it-abort", cwd: "/tmp", model: "gpt-5.5" });
      fs.writeFileSync(file, sessionMeta("codex-abort") + taskStarted("t-1") + tokenCount(counters(4_000, 40)) + turnAborted("t-1"));
      const aborted = await first;
      expect(aborted.error).toMatch(/aborted/);
      expect(usageOf(aborted)).toEqual({ input: 4_000, output: 40 });
      expect(aborted.cost).toBeGreaterThan(0);

      const second = engine.run({ prompt: "p", sessionId: "it-abort", resumeSessionId: "codex-abort", cwd: "/tmp", model: "gpt-5.5" });
      fs.appendFileSync(file, turn("t-2", counters(10_000, 100)));
      expect(usageOf(await second)).toEqual({ input: 6_000, output: 60 });
      lifecycle.dispose();
    }, 15000);

    it("reports what an interrupted turn spent so far", async () => {
      const file = freshTranscriptPath();
      const run = engine.run({ prompt: "p", sessionId: "it-int", cwd: "/tmp", model: "gpt-5.5" });
      fs.writeFileSync(file, sessionMeta("codex-int") + taskStarted("t-1") + tokenCount(counters(4_000, 40)));
      await sleep(800); // discovery and a tail poll
      spawnCalls[spawnCalls.length - 1]!.proc._exit(1);
      const result = await run;
      expect(result.error).toBeDefined();
      expect(usageOf(result)).toEqual({ input: 4_000, output: 40 });
      lifecycle.dispose();
    }, 15000);
  });
});
