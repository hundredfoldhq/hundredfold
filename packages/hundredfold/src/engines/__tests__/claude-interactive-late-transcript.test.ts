import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Claude Code fires Stop before it has flushed the turn's last assistant
 * entries to the transcript. A turn that read the transcript once at Stop could
 * miss the whole of a short answer: it settled with no cost, and the context
 * meter took the PREVIOUS turn's size over the one it had streamed live. Under
 * the auto-compaction floor while the real context was over it, that stale
 * meter made the next cold turn skip its compaction. Seen live mostly on short
 * turns answering a notification.
 */

interface FakePty {
  pid: number;
  _exitCode: number | null;
  _exitCb?: (e: { exitCode: number }) => void;
  onData: (cb: (d: string) => void) => void;
  onExit: (cb: (e: { exitCode: number }) => void) => void;
  kill: (signal?: string) => void;
  write: (d: string) => void;
  resize: (c: number, r: number) => void;
  on: (event: string, cb: (...a: any[]) => void) => void;
}

vi.mock("node-pty", () => ({
  spawn: vi.fn((): FakePty => {
    const p: FakePty = {
      pid: 3000,
      _exitCode: null,
      onData() {},
      onExit(cb) { p._exitCb = cb; },
      kill() {},
      write() {},
      resize() {},
      on() {},
    };
    return p;
  }),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    port = 0;
    constructor(_label: string, _onEvent: (e: unknown) => void) {}
    async start() { return 41200; }
    stop() {}
  },
}));
vi.mock("../shared/claude-settings.js", () => ({
  writeSessionSettings: () => "/tmp/fake-settings.json",
}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InteractiveClaudeEngine, transcriptHasTurnAnswer } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { isDeadSessionError } from "../../shared/rateLimit.js";

/** An assistant transcript line with `context` tokens of input. */
function assistantLine(at: number, id: string, context: number, text?: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    message: {
      id,
      model: "claude-opus-5",
      content: text === undefined ? [{ type: "thinking", thinking: "…" }] : [{ type: "text", text }],
      usage: { input_tokens: 5, cache_read_input_tokens: context - 5, cache_creation_input_tokens: 0, output_tokens: 40 },
    },
  });
}

function writeTranscript(lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-late-transcript-"));
  const file = path.join(dir, "t.jsonl");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

describe("InteractiveClaudeEngine — a Stop that beats the transcript", () => {
  let hookCb: ((h: any) => void) | undefined;
  let engine: InteractiveClaudeEngine;

  beforeEach(() => {
    vi.useFakeTimers();
    hookCb = undefined;
    const hookRegistry = { register: (_id: string, cb: (h: any) => void) => { hookCb = cb; }, unregister: () => {} } as any;
    engine = new InteractiveClaudeEngine(new PtyLifecycleManager({ maxLivePtys: 10 }), hookRegistry);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A turn on a session whose last answer, an hour ago, left 94k tokens of context. */
  async function turnWithEarlierAnswer(sessionId: string) {
    const transcript = writeTranscript([assistantLine(Date.now() - 3_600_000, "msg-earlier", 94_000, "earlier answer")]);
    const turn = engine.run({ sessionId, prompt: "any news?", cwd: "/tmp", model: "claude-opus-5" } as any);
    await vi.advanceTimersByTimeAsync(20);
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1" });
    await vi.advanceTimersByTimeAsync(500);
    return { transcript, turn: turn as Promise<{ error?: string; result: string; cost?: number; contextTokens?: number }> };
  }

  it("waits for the answer to reach the transcript, then meters and costs THIS turn", async () => {
    const { transcript, turn } = await turnWithEarlierAnswer("s-late");
    hookCb!({ hook_event_name: "Stop", transcript_path: transcript, last_assistant_message: "no news yet" });
    // Claude Code writes the turn's entries just after the Stop.
    setTimeout(() => fs.appendFileSync(transcript, [
      assistantLine(Date.now(), "msg-now", 107_000),
      assistantLine(Date.now(), "msg-now", 107_000, "no news yet"),
    ].join("\n") + "\n"), 150);
    await vi.advanceTimersByTimeAsync(400);

    const result = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("no news yet");
    expect(result.contextTokens).toBe(107_000);
    expect(result.cost).toBeGreaterThan(0);
  });

  it("does not wait when the answer is already on disk", async () => {
    const { transcript, turn } = await turnWithEarlierAnswer("s-flushed");
    fs.appendFileSync(transcript, assistantLine(Date.now(), "msg-now", 101_000, "done") + "\n");
    hookCb!({ hook_event_name: "Stop", transcript_path: transcript, last_assistant_message: "done" });
    await vi.advanceTimersByTimeAsync(0);

    expect((await turn).contextTokens).toBe(101_000);
  });

  it("gives up on an answer that never lands, and never meters the earlier turn's size as this one's", async () => {
    const { transcript, turn } = await turnWithEarlierAnswer("s-never");
    hookCb!({ hook_event_name: "Stop", transcript_path: transcript, last_assistant_message: "lost" });
    await vi.advanceTimersByTimeAsync(2_500);

    const result = await turn;
    expect(result.error).toBeUndefined();
    expect(result.result).toBe("lost");
    // Nothing of this turn's on disk: no reading, so the meter it streamed stands.
    expect(result.contextTokens).toBeUndefined();
    expect(result.cost).toBeUndefined();
  });

  it.each([[true, 0.0535225], [undefined, undefined]])("with costWhenStopped %s, costs a stopped turn at %s", async (costWhenStopped, cost) => {
    const transcript = writeTranscript([assistantLine(Date.now() - 3_600_000, "msg-earlier", 94_000, "earlier answer")]);
    const turn = engine.run({ sessionId: "s-stopped", prompt: "plan", cwd: "/tmp", model: "claude-opus-5", costWhenStopped } as any);
    await vi.advanceTimersByTimeAsync(20);
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1", transcript_path: transcript });
    await vi.advanceTimersByTimeAsync(500);
    fs.appendFileSync(transcript, assistantLine(Date.now(), "msg-now", 105_000, "reading the calendar") + "\n");
    engine.kill("s-stopped", "Interrupted: past its deadline");
    await vi.advanceTimersByTimeAsync(400);

    const result = await turn;
    expect(result.error).toBe("Interrupted: past its deadline");
    // This turn's response only: not the earlier turn's.
    if (cost === undefined) expect(result.cost).toBeUndefined();
    else expect(result.cost).toBeCloseTo(cost, 9);
  });

  // A mode-000 file is still readable on Windows and to root.
  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)("does not wait on a transcript it cannot read", async () => {
    const { transcript, turn } = await turnWithEarlierAnswer("s-unreadable");
    fs.chmodSync(transcript, 0o000);
    try {
      hookCb!({ hook_event_name: "Stop", transcript_path: transcript, last_assistant_message: "done" });
      // Short of one poll: a turn that waited would still be pending.
      await vi.advanceTimersByTimeAsync(20);
      expect(await Promise.race([turn, Promise.resolve("pending")])).not.toBe("pending");
    } finally {
      fs.chmodSync(transcript, 0o644);
    }
  });

  describe("a turn stopped part-way", () => {
    type Stopped = { error?: string; cost?: number; numTurns?: number; unpricedTurns?: number; contextTokens?: number };

    /** Answer the turn's first request on disk, or nothing, then stop the turn before its Stop. */
    async function stopped(sessionId: string, answered: boolean, stop: (transcript: string) => void): Promise<Stopped> {
      const { transcript, turn } = await turnWithEarlierAnswer(sessionId);
      hookCb!({ hook_event_name: "UserPromptSubmit", session_id: "c1", prompt: "any news?", transcript_path: transcript });
      if (answered) fs.appendFileSync(transcript, assistantLine(Date.now(), "msg-now", 500_005, "looking") + "\n");
      stop(transcript);
      await vi.advanceTimersByTimeAsync(600_000);
      return (await turn) as Stopped;
    }
    const interrupt = (sessionId: string) => () => engine.kill(sessionId, "Interrupted: stopped by the operator");
    const apiError = (transcript: string) => hookCb!({ hook_event_name: "StopFailure", error: "server_error", transcript_path: transcript });
    // 500,000 cached tokens, 5 fresh and 40 out on claude-opus-5.
    const SPENT = 0.251025;

    it("costs an interrupted turn's requests", async () => {
      const result = await stopped("s-interrupted", true, interrupt("s-interrupted"));
      expect(result.error).toMatch(/^Interrupted/);
      expect(result.cost).toBeCloseTo(SPENT, 10);
      expect(result).toMatchObject({ numTurns: 1, unpricedTurns: 0 });
    });

    it("costs the requests of a turn an API error ended", async () => {
      const result = await stopped("s-api-error", true, apiError);
      expect(result.error).toMatch(/server_error/);
      expect(result.cost).toBeCloseTo(SPENT, 10);
      expect(result).toMatchObject({ numTurns: 1, unpricedTurns: 0 });
    });

    it("leaves a turn stopped before any request with no work to its name, so a stale resume id is still told apart", async () => {
      const result = await stopped("s-untouched", false, interrupt("s-untouched"));
      expect(result.cost).toBeUndefined();
      expect(result.numTurns).toBeUndefined();
      expect(isDeadSessionError({ sessionId: "c1", result: "", ...result })).toBe(true);
    });

    it("does not count Claude Code's own error notice as work", async () => {
      const result = await stopped("s-notice", false, (transcript) => {
        fs.appendFileSync(transcript, JSON.stringify({
          type: "assistant", timestamp: new Date().toISOString(),
          message: { id: "notice", model: "<synthetic>", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
        }) + "\n");
        interrupt("s-notice")();
      });
      expect(result.numTurns).toBeUndefined();
      expect(result.cost).toBe(0);
    });
  });
});

describe("transcriptHasTurnAnswer", () => {
  const at = Date.parse("2026-01-01T12:00:00.000Z");

  it("finds the answer written at or after the turn started, whitespace aside", () => {
    const transcript = writeTranscript([assistantLine(at, "m1", 1_000, "All five checks pass:\n\nthe branch is ready.")]);
    expect(transcriptHasTurnAnswer(transcript, at - 1, "All five checks pass: the branch is ready.")).toBe(true);
  });

  it("does not take an earlier turn's answer, or a different one, for this turn's", () => {
    const transcript = writeTranscript([assistantLine(at, "m1", 1_000, "earlier answer")]);
    expect(transcriptHasTurnAnswer(transcript, at + 1, "earlier answer")).toBe(false);
    expect(transcriptHasTurnAnswer(transcript, at - 1, "this turn's answer")).toBe(false);
  });

  it("reads only the end of a long transcript, where the answer is", () => {
    const padding = Array.from({ length: 400 }, (_, i) => assistantLine(at - 10_000, `old-${i}`, 1_000, "x".repeat(1_000)));
    const transcript = writeTranscript([...padding, assistantLine(at, "m1", 1_000, "the answer")]);
    expect(fs.statSync(transcript).size).toBeGreaterThan(256 * 1024);
    expect(transcriptHasTurnAnswer(transcript, at - 1, "the answer")).toBe(true);
  });

  it("cannot say for a transcript it cannot read", () => {
    expect(transcriptHasTurnAnswer("/nonexistent/t.jsonl", 0, "anything")).toBeUndefined();
  });
});
