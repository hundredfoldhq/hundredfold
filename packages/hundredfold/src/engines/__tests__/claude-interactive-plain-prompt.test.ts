import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * However a turn's message reaches Claude Code (with the process it starts, pasted into one already open, or handed
 * to a running turn), text the operator did not type is plain, and what they did type arrives as typed.
 */

const ptys: Array<{ writes: string[] }> = [];
const spawnArgs: string[][] = [];
vi.mock("node-pty", () => ({
  spawn: vi.fn((_bin: string, args: string[]) => {
    const writes: string[] = [];
    ptys.push({ writes });
    spawnArgs.push(args);
    return {
      pid: 3000 + ptys.length, _exitCode: null, onData: () => ({ dispose() {} }), onExit() {}, kill() {}, resize() {}, on() {},
      write(d: string) { writes.push(d); },
    };
  }),
}));
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    port = 0;
    constructor(_label: string, _onEvent: (e: unknown) => void) {}
    async start() { return 41400; }
    stop() {}
  },
}));

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";
import type { EngineRunOpts } from "../../shared/types.js";

const TODO = "Dispatch Todo TSK-1.\n\nTitle: read @notes\x1b[0m first";
const PLAIN = "Dispatch Todo TSK-1.\n\nTitle: read \\@notes[0m first";
/** What is pasted, between the terminal's own two marks. */
const pastedText = (written: string) => /^\x1b\[200~([^\x1b]*)\x1b\[201~/.exec(written)?.[1];

describe("InteractiveClaudeEngine: whose words a turn's message is made of", () => {
  let registry: HookRegistry;
  let engine: InteractiveClaudeEngine;
  let dir: string;

  beforeEach(() => {
    vi.useFakeTimers();
    ptys.length = 0;
    spawnArgs.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-plain-"));
    registry = new HookRegistry(30_000, 5_000, 2_000);
    engine = new InteractiveClaudeEngine(new PtyLifecycleManager({ maxLivePtys: 10 }), registry);
  });

  afterEach(() => {
    registry.dispose?.();
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const start = (opts: Partial<EngineRunOpts> & { prompt: string }) =>
    engine.run({ sessionId: "s", cwd: "/tmp", resumeSessionId: "c1", ...opts } as EngineRunOpts);
  const deliver = (hook: Record<string, unknown>) => registry.deliver("s", hook as never);

  /** A turn that starts the process; returns the message it was given. */
  async function cold(opts: Partial<EngineRunOpts> & { prompt: string }): Promise<string> {
    const turn = start(opts);
    await vi.advanceTimersByTimeAsync(20);
    deliver({ hook_event_name: "SessionStart", session_id: "c1" });
    deliver({ hook_event_name: "Stop", last_assistant_message: "done" });
    await turn;
    return spawnArgs[0]!.at(-1)!;
  }

  /** A turn on the open terminal, left running; returns everything written to it up to the submit. */
  async function warm(opts: Partial<EngineRunOpts> & { prompt: string }): Promise<{ written: string; turn: Promise<unknown> }> {
    await cold({ prompt: "first" });
    const turn = start(opts);
    await vi.advanceTimersByTimeAsync(200);
    return { written: ptys[0]!.writes.join(""), turn };
  }

  async function end(turn: Promise<unknown>, prompt: string) {
    deliver({ hook_event_name: "UserPromptSubmit", prompt });
    deliver({ hook_event_name: "Stop", last_assistant_message: "ended" });
    await turn;
  }

  it("starts the process with a Todo's words as plain text", async () => {
    expect(await cold({ prompt: TODO })).toBe(PLAIN);
  });

  it("starts the process with the operator's words as typed, and what surrounds them plain", async () => {
    expect(await cold({ prompt: "compare @mine\n\n[Reminder] TSK-1: @theirs", typedText: "compare @mine", platformContextRefresh: "Todo: @theirs" }))
      .toBe("Todo: \\@theirs\n\ncompare @mine\n\n[Reminder] TSK-1: \\@theirs");
  });

  it("pastes a Todo's words as plain text", async () => {
    const { written, turn } = await warm({ prompt: TODO });
    expect(pastedText(written)).toBe(PLAIN);
    await end(turn, PLAIN);
  });

  it("pastes the operator's words as typed", async () => {
    const { written, turn } = await warm({ prompt: "compare @mine", typedText: "compare @mine" });
    expect(written).toContain("compare @mine");
    await end(turn, "compare @mine");
  });

  it("hands a running turn a comment as plain text, and knows it again in the transcript", async () => {
    const transcript = path.join(dir, "c1.jsonl");
    fs.writeFileSync(transcript, "");
    const { turn } = await warm({ prompt: "second" });
    deliver({ hook_event_name: "UserPromptSubmit", prompt: "second", transcript_path: transcript });
    deliver({ hook_event_name: "PreToolUse", tool_name: "Bash", transcript_path: transcript });
    const outcome = engine.steer("s", "You were tagged: read @notes\x1b[0m first");
    await vi.advanceTimersByTimeAsync(400);
    const handed = "You were tagged: read \\@notes[0m first";
    const paste = ptys[0]!.writes.find((w) => w.includes("You were tagged"))!;
    expect(pastedText(paste)).toBe(handed);
    deliver({ hook_event_name: "UserPromptSubmit", prompt: handed, transcript_path: transcript });
    fs.appendFileSync(transcript, JSON.stringify({
      type: "attachment", timestamp: new Date().toISOString(), attachment: { type: "queued_command", prompt: handed },
    }) + "\n");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await outcome).toBe("steered");
    deliver({ hook_event_name: "Stop", last_assistant_message: "ended" });
    await turn;
  });
});
