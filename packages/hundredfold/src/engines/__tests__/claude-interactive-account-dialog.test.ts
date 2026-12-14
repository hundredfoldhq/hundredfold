import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Claude Code (verified on 2.1.346) will not `--resume` a conversation that was
 * started while signed in to another account. It fires SessionStart{resume},
 * then stops on a dialog that replaces the composer:
 *
 *     This session belongs to another account
 *
 *     Started as    another account
 *     Logged in as  someone@example.com (Example)
 *
 *     ❯ Exit Claude Code
 *       Change login
 *       Copy to someone@example.com (Example) and continue
 *
 *     enter to confirm · esc to exit
 *
 * It happens when the profile a session runs on is pointed at another login
 * between two turns. Before this was handled, a cold turn sat at the dialog
 * with its prompt unread until the 15-minute stall backstop, and any CR the
 * gateway sent afterwards (the paste of a resent message, or a cold
 * auto-compaction's turn after it) confirmed the default "Exit Claude Code":
 * the process exited 0 and the message was lost.
 *
 * The gateway must never pick "Copy to … and continue": that shares the
 * conversation's history with another account, which is the operator's call.
 * It leaves the dialog with Esc and reports that the conversation belongs to
 * another account, which the turn runner treats like a conversation the engine
 * no longer has: a fresh one, handed the session's recent messages.
 */

interface FakePty {
  pid: number;
  _exitCode: number | null;
  _exitCb?: (e: { exitCode: number }) => void;
  writes: string[];
  kills: number;
  dataCbs: Array<(d: string) => void>;
  emit: (d: string) => void;
  onData: (cb: (d: string) => void) => void;
  onExit: (cb: (e: { exitCode: number }) => void) => void;
  kill: (signal?: string) => void;
  write: (d: string) => void;
  resize: (c: number, r: number) => void;
  on: (event: string, cb: (...a: any[]) => void) => void;
  fireExit: () => void;
}

const ptys: FakePty[] = [];
const spawnArgs: string[][] = [];
function makeFakePty(): FakePty {
  const p: FakePty = {
    pid: 4000 + ptys.length,
    _exitCode: null,
    writes: [],
    kills: 0,
    dataCbs: [],
    emit(d) { for (const cb of p.dataCbs) cb(d); },
    onData(cb) { p.dataCbs.push(cb); },
    onExit(cb) { p._exitCb = cb; },
    kill() { p.kills += 1; },
    write(d: string) { p.writes.push(d); },
    resize() {},
    on() {},
    fireExit() { p._exitCode = 0; p._exitCb?.({ exitCode: 0 }); },
  };
  return p;
}

vi.mock("node-pty", () => ({
  spawn: vi.fn((_bin: string, args: string[]) => { const p = makeFakePty(); ptys.push(p); spawnArgs.push(args); return p; }),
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
  cleanupSessionSettings: () => {},
}));

import { InteractiveClaudeEngine, viewportShowsAccountDialog } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { isLostConversationError } from "../../shared/process-start.js";

/**
 * The dialog as the gateway's headless terminal renders Claude Code 2.1.346's
 * output, captured at 160, 80 and 50 columns from a real resume of a session
 * owned by another account. Only the login's address, its organization and the
 * working directory are changed. At 50 columns the third option wraps.
 */
const DIALOG = {
  f160: [" ▐▛███▛█   Claude Code v2.1.346", "▝▜██████▀  Haiku 5.5 · Claude Team", " ▝▝   ▝▝   /srv/agents/proj", "", "", "❯ Reply with just the word READY.", "", "● READY", "", "─".repeat(160), "  This session belongs to another account", "", "  Started as    another account", "  Logged in as  someone@example.com (Example)", "", "  ❯ Exit Claude Code", "    Change login", "    Copy to someone@example.com (Example) and continue", "", "", "  enter to confirm · esc to exit"],
  f80: [" ▐▛███▛█   Claude Code v2.1.346", "▝▜██████▀  Haiku 5.5 · Claude Team", " ▝▝   ▝▝   /srv/agents/proj", "", "", "❯ Reply with just the word READY.", "", "● READY", "", "─".repeat(80), "  This session belongs to another account", "", "  Started as    another account", "  Logged in as  someone@example.com (Example)", "", "  ❯ Exit Claude Code", "    Change login", "    Copy to someone@example.com (Example) and continue", "", "", "  enter to confirm · esc to exit"],
  f50: [" ▐▛███▛█   Claude Code v2.1.346", "▝▜██████▀  Haiku 5.5 · Claude Team", " ▝▝   ▝▝   /srv/agents/proj", "", "", "❯ Reply with just the word READY.", "", "● READY", "", "─".repeat(50), "  This session belongs to another account", "", "  Started as    another account", "  Logged in as  someone@example.com (Example)", "", "  ❯ Exit Claude Code", "    Change login", "    Copy to someone@example.com (Example) and", "    continue", "", "", "  enter to confirm · esc to exit"],
};
/** The 80-column frame as the bytes a PTY would carry. */
const DIALOG_FRAME = DIALOG.f80.join("\r\n");

const ESC = "\x1b";

describe("viewportShowsAccountDialog", () => {
  it("recognises the live dialog at 160, 80 and 50 columns", () => {
    expect(viewportShowsAccountDialog(DIALOG.f160)).toBe(true);
    expect(viewportShowsAccountDialog(DIALOG.f80)).toBe(true);
    expect(viewportShowsAccountDialog(DIALOG.f50)).toBe(true);
  });

  it("does not take conversation text that quotes the dialog, with the composer below it, for the dialog", () => {
    const quoted = [...DIALOG.f80, "", "● That was the account dialog.", "", "─".repeat(80), "❯ ", "─".repeat(80), "  ⏵⏵ bypass permissions on"];
    expect(viewportShowsAccountDialog(quoted)).toBe(false);
  });

  it("needs the dialog's own title, not just its options", () => {
    const untitled = DIALOG.f80.filter((line) => !line.includes("belongs to another account"));
    expect(viewportShowsAccountDialog(untitled)).toBe(false);
    expect(viewportShowsAccountDialog([])).toBe(false);
  });
});

describe("InteractiveClaudeEngine — resuming a conversation owned by another account", () => {
  let lifecycle: PtyLifecycleManager;
  let hookCb: ((h: any) => void) | undefined;
  let engine: InteractiveClaudeEngine;

  beforeEach(() => {
    ptys.length = 0;
    spawnArgs.length = 0;
    hookCb = undefined;
    const hookRegistry = {
      register: (_id: string, cb: (h: any) => void) => { hookCb = cb; },
      unregister: () => { hookCb = undefined; },
    } as any;
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10, onCleanup: (id) => hookRegistry.unregister(id) });
    engine = new InteractiveClaudeEngine(lifecycle, hookRegistry, {
      remote: () => ({ root: "/srv/agents", mount: "/mnt/hundredfold-home" }),
      gatewayPort: () => 7777,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Settles `turn` into a box, so a test can tell a hung turn from a settled one. */
  function track<T>(turn: Promise<T>): { value?: T } {
    const box: { value?: T } = {};
    void turn.then((v) => { box.value = v; });
    return box;
  }

  it("a cold turn leaves the dialog with Esc within seconds and reports a conversation on another account", async () => {
    vi.useFakeTimers();
    const turn = track(engine.run({ sessionId: "s-cold", prompt: "hello again", cwd: "/tmp", resumeSessionId: "c1" } as any));
    await vi.advanceTimersByTimeAsync(20);
    expect(ptys).toHaveLength(1);
    expect(spawnArgs[0]).toEqual(expect.arrayContaining(["--resume", "c1"]));
    const pty = ptys[0];

    // As observed: SessionStart{resume} comes first, then the dialog takes the screen.
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1", source: "resume" });
    pty.emit(DIALOG_FRAME);
    await vi.advanceTimersByTimeAsync(5_000);

    // Seconds, not the 15-minute stall backstop.
    expect(turn.value).toBeDefined();
    const error = turn.value!.error ?? "";
    expect(error).toMatch(/another account/);
    expect(isLostConversationError(error, "c1")).toBe(true);
    // Left by Esc ("esc to exit"): never a CR, which would confirm whatever is
    // highlighted, and never the arrows that reach "Copy to … and continue".
    expect(pty.writes).toContain(ESC);
    expect(pty.writes.some((w) => w.includes("\r"))).toBe(false);
    expect(pty.writes.some((w) => w.includes("\x1b[B") || w.includes("\x1b[A"))).toBe(false);
    // The process is not kept as the session's warm PTY.
    expect(engine.hasWarmPty("s-cold")).toBe(false);
  });

  it("a cold auto-compaction (/compact) is not settled as a quiet native command while the dialog is up", async () => {
    vi.useFakeTimers();
    const turn = track(engine.run({ sessionId: "s-compact", prompt: "/compact", cwd: "/tmp", resumeSessionId: "c1" } as any));
    await vi.advanceTimersByTimeAsync(20);
    const pty = ptys[0];
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1", source: "resume" });
    pty.emit(DIALOG_FRAME);
    // Past every quiet window a native command settles on.
    await vi.advanceTimersByTimeAsync(30_000);

    expect(turn.value).toBeDefined();
    expect(turn.value!.error ?? "").toMatch(/another account/);
    expect(isLostConversationError(turn.value!.error ?? "", "c1")).toBe(true);
    expect(pty.writes.some((w) => w.includes("\r"))).toBe(false);
    // Nothing is left warm for the next turn to paste into.
    expect(engine.hasWarmPty("s-compact")).toBe(false);
  });

  it("a warm PTY showing the dialog is never pasted into: the turn starts its own process instead", async () => {
    vi.useFakeTimers();
    // A turn that took the dialog's process as its warm PTY (as the stall
    // backstop used to leave it): settle it, then put the dialog on its screen.
    const first = engine.run({ sessionId: "s-warm", prompt: "first", cwd: "/tmp", resumeSessionId: "c0" } as any);
    await vi.advanceTimersByTimeAsync(20);
    hookCb!({ hook_event_name: "SessionStart", session_id: "c0" });
    hookCb!({ hook_event_name: "Stop", last_assistant_message: "done" });
    expect((await first).error).toBeUndefined();
    const warm = ptys[0];
    warm.emit(`\x1b[2J\x1b[H${DIALOG_FRAME}`);
    const before = warm.writes.length;

    // The next message has no conversation to resume (the session dropped it).
    const turn = track(engine.run({ sessionId: "s-warm", prompt: "resent message", cwd: "/tmp" } as any));
    await vi.advanceTimersByTimeAsync(2_000);

    // No paste and no CR went into the dialog's process: a CR would have
    // confirmed "Exit Claude Code" and lost the message.
    const written = warm.writes.slice(before);
    expect(written.some((w) => w.includes("resent message"))).toBe(false);
    expect(written.some((w) => w.includes("\r"))).toBe(false);
    // A process of its own carries the message, in argv.
    expect(ptys).toHaveLength(2);
    expect(spawnArgs[1][spawnArgs[1].length - 1]).toContain("resent message");
    expect(spawnArgs[1]).not.toContain("--resume");

    hookCb!({ hook_event_name: "SessionStart", session_id: "c2", source: "startup" });
    hookCb!({ hook_event_name: "UserPromptSubmit", prompt: "resent message" });
    hookCb!({ hook_event_name: "Stop", last_assistant_message: "answered" });
    await vi.advanceTimersByTimeAsync(10);
    expect(turn.value?.error).toBeUndefined();
    expect(turn.value?.result).toBe("answered");
  });

  it("a turn the stall backstop settles does not leave its process warm for the next message to be pasted into", async () => {
    vi.useFakeTimers();
    // A process stuck on something the gateway does not recognise: no hooks after SessionStart, no output.
    const turn = track(engine.run({ sessionId: "s-stall", prompt: "hello", cwd: "/tmp", resumeSessionId: "c1" } as any));
    await vi.advanceTimersByTimeAsync(20);
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1", source: "resume" });
    await vi.advanceTimersByTimeAsync(16 * 60_000);

    expect(turn.value?.error).toMatch(/^Turn stalled/);
    expect(engine.hasWarmPty("s-stall")).toBe(false);
    expect(ptys[0].kills).toBeGreaterThan(0);
  });

  it("a warm turn is not watched for the dialog: text on its screen that looks like one is not answered", async () => {
    vi.useFakeTimers();
    const first = engine.run({ sessionId: "s-warm-quiet", prompt: "first", cwd: "/tmp", resumeSessionId: "c1" } as any);
    await vi.advanceTimersByTimeAsync(20);
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1" });
    hookCb!({ hook_event_name: "Stop", last_assistant_message: "done" });
    expect((await first).error).toBeUndefined();
    const warm = ptys[0];

    const turn = track(engine.run({ sessionId: "s-warm-quiet", prompt: "second", cwd: "/tmp", resumeSessionId: "c1" } as any));
    await vi.advanceTimersByTimeAsync(200);
    // After the paste, and before the turn's first hook, the screen shows the
    // dialog's words (a quoted capture, say). The process was running before
    // this turn: it cannot open the dialog now, so nothing presses Esc.
    warm.emit(`\x1b[2J\x1b[H${DIALOG_FRAME}`);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(warm.writes).not.toContain(ESC);
    expect(turn.value).toBeUndefined();

    hookCb!({ hook_event_name: "UserPromptSubmit", prompt: "second" });
    hookCb!({ hook_event_name: "Stop", last_assistant_message: "second done" });
    await vi.advanceTimersByTimeAsync(10);
    expect(turn.value?.result).toBe("second done");
  });

  it("a resumed turn that shows no dialog runs exactly as before", async () => {
    vi.useFakeTimers();
    const turn = engine.run({ sessionId: "s-own", prompt: "hello", cwd: "/tmp", resumeSessionId: "c1" } as any);
    await vi.advanceTimersByTimeAsync(20);
    const pty = ptys[0];
    hookCb!({ hook_event_name: "SessionStart", session_id: "c1", source: "resume" });
    pty.emit("❯ hello\r\n");
    await vi.advanceTimersByTimeAsync(3_000);
    hookCb!({ hook_event_name: "UserPromptSubmit", prompt: "hello" });
    hookCb!({ hook_event_name: "Stop", last_assistant_message: "hi" });
    const r = await turn;
    expect(r.error).toBeUndefined();
    expect(r.result).toBe("hi");
    expect(pty.writes).not.toContain(ESC);
  });
});
