import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyControlEvent } from "../../engines/pty-view-engine.js";
import { controls, FakeEngine, FakeWebSocket, settle } from "./helpers/pty-ws-fakes.js";

vi.mock("../../sessions/registry.js", () => ({
  getSession: vi.fn(() => ({ id: "session-1", model: "model-1", effortLevel: "high" })),
  terminalResumeId: vi.fn(() => "native-1"),
}));

import { attachPtyWebSocket, PTY_INPUT_MAX_CHARS } from "../pty-ws.js";

describe("attachPtyWebSocket snapshot framing", () => {
  beforeEach(() => vi.useRealTimers());

  it("sends reset, authoritative snapshot, ready, then ordered binary deltas", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.queuedOnStart.push(Buffer.from("after-boundary"));

    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();

    expect(engine.started).toBe(true);
    expect(ws.sent.slice(0, 3).map((value) => JSON.parse(value.toString()).type)).toEqual([
      "reset",
      "snapshot",
      "ready",
    ]);
    expect(JSON.parse(ws.sent[1]!.toString()).snapshot.data).toBe("persisted screen");
    expect(ws.sent[3]).toEqual(Buffer.from("after-boundary"));
  });

  it("paints a persisted restart snapshot first but stays restoring until the new PTY is ready", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.initial.ready = false;

    attachPtyWebSocket(ws as any, "session-1", engine);
    ws.receive({ type: "resize", cols: 100, rows: 40 });
    await settle();

    expect(controls(ws).slice(0, 3).map((event) => event.type)).toEqual([
      "reset",
      "snapshot",
      "restoring",
    ]);
    expect(controls(ws)[1].snapshot.data).toBe("persisted screen");
    expect(engine.spawnCalls).toEqual([expect.objectContaining({ cols: 100, rows: 40 })]);

    engine.onControl?.({ type: "reset" });
    engine.onControl?.({
      type: "snapshot",
      snapshot: { data: "new screen", cols: 100, rows: 40, visible: true },
    });
    engine.onControl?.({ type: "ready" });
    expect(controls(ws).slice(-3).map((event) => event.type)).toEqual(["reset", "snapshot", "ready"]);
  });

  it("reports a resume deadline and supports an explicit restart without blanking/closing", async () => {
    vi.useFakeTimers();
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.initial = { ready: false };

    attachPtyWebSocket(ws as any, "session-1", engine, { resumeDeadlineMs: 50 });
    await settle();
    ws.receive({ type: "resize", cols: 90, rows: 30 });
    await vi.advanceTimersByTimeAsync(50);

    expect(controls(ws).at(-1)).toEqual(expect.objectContaining({
      type: "error",
      recoverable: true,
    }));
    expect(ws.closed).toBe(false);

    ws.receive({ type: "restart" });
    expect(engine.restartCalls).toEqual([expect.objectContaining({ cols: 90, rows: 30 })]);
    expect(controls(ws).at(-1)).toEqual({ type: "restoring" });
  });

  it("cancels the resume deadline on ready and forwards explicit failures without closing", async () => {
    vi.useFakeTimers();
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.initial = { ready: false };

    attachPtyWebSocket(ws as any, "session-1", engine, { resumeDeadlineMs: 50 });
    await settle();
    ws.receive({ type: "resize", cols: 90, rows: 30 });
    engine.onControl?.({ type: "ready" });
    await vi.advanceTimersByTimeAsync(60);
    expect(controls(ws).filter((event) => event.type === "error")).toEqual([]);

    engine.onControl?.({ type: "error", message: "resume failed", recoverable: true });
    engine.onControl?.({ type: "exited", exitCode: 1, signal: 0 });
    expect(controls(ws).slice(-2)).toEqual([
      { type: "error", message: "resume failed", recoverable: true },
      { type: "exited", exitCode: 1, signal: 0 },
    ]);
    expect(ws.closed).toBe(false);
  });

  it("closes the socket after a not-recoverable error (the terminal was deleted)", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();

    engine.onControl?.({ type: "error", message: "This terminal was deleted.", recoverable: false });

    expect(controls(ws).at(-1)).toEqual({
      type: "error",
      message: "This terminal was deleted.",
      recoverable: false,
    });
    expect(ws.closed).toBe(true);
  });

  it("unsubscribes and clears timers when the socket disconnects", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();
    ws.close();
    expect(engine.unsubscribed).toBe(true);
  });

  it("re-applies active viewing state to the replacement lifecycle entry on restart", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();
    ws.receive({ type: "viewing", viewing: true });
    ws.receive({ type: "resize", cols: 90, rows: 30 });
    expect(engine.viewingCalls).toEqual([true]);

    ws.receive({ type: "restart" });
    expect(engine.viewingCalls).toEqual([true, true]);
  });

  it("answers a restart the engine refuses with one recoverable error (no \"did not resume\" after the next resize), and closing the tab still stops the viewing", async () => {
    const ws = new FakeWebSocket();
    const engine = Object.assign(new FakeEngine(), { restartPty: () => { throw new Error("A turn is running"); } });
    attachPtyWebSocket(ws as any, "session-1", engine, { resumeDeadlineMs: 50 });
    await settle();
    for (const message of [{ type: "viewing", viewing: true }, { type: "resize", cols: 90, rows: 30 }, { type: "restart" }, { type: "resize", cols: 100, rows: 40 }]) ws.receive(message);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(controls(ws).filter((c) => c.type === "error")).toMatchObject([{ recoverable: true, message: expect.stringContaining("failed to restart") }]);
    ws.close();
    expect(engine.viewingCalls).toEqual([true, false]);
  });

  it("does not count a viewer against the PTY a failed restart killed, and enters once when the next spawn succeeds", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    // Like a lifecycle-backed engine: the kill releases the PTY and its viewer entry, then the respawn throws.
    engine.restartPty = () => {
      engine.warm = false;
      throw new Error("spawn ENOENT");
    };
    attachPtyWebSocket(ws as any, "session-1", engine, { resumeDeadlineMs: 50 });
    await settle();
    for (const message of [{ type: "viewing", viewing: true }, { type: "resize", cols: 90, rows: 30 }]) ws.receive(message);
    expect(engine.viewingCalls).toEqual([true]);

    ws.receive({ type: "restart" });
    expect(controls(ws).filter((c) => c.type === "error")).toMatchObject([{ recoverable: true, message: expect.stringContaining("failed to restart terminal: spawn ENOENT") }]);

    // Queued, not applied to the dead PTY.
    ws.receive({ type: "viewing", viewing: true });
    expect(engine.viewingCalls).toEqual([true]);

    // No resume-deadline error for a terminal that was never going to resume.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(controls(ws).filter((c) => c.type === "error")).toHaveLength(1);

    // Closing now has no entry to leave.
    const second = new FakeWebSocket();
    attachPtyWebSocket(second as any, "session-1", engine);
    await settle();
    second.close();
    expect(engine.viewingCalls).toEqual([true]);

    // The next successful spawn enters once; closing leaves once.
    ws.receive({ type: "resize", cols: 100, rows: 40 });
    expect(engine.viewingCalls).toEqual([true, true]);
    ws.close();
    expect(engine.viewingCalls).toEqual([true, true, false]);
  });

  it("does not leave a viewer entry the engine no longer has when the socket closes after a failed restart", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.restartPty = () => {
      engine.warm = false;
      throw new Error("spawn ENOENT");
    };
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();
    for (const message of [{ type: "viewing", viewing: true }, { type: "resize", cols: 90, rows: 30 }, { type: "restart" }]) ws.receive(message);
    ws.close();
    expect(engine.viewingCalls).toEqual([true]);
  });

  it("re-enters viewing on a second restart that succeeds after a failed one", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    let failing = true;
    engine.restartPty = () => {
      if (failing) {
        engine.warm = false;
        throw new Error("spawn ENOENT");
      }
      engine.warm = true;
    };
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();
    for (const message of [{ type: "viewing", viewing: true }, { type: "resize", cols: 90, rows: 30 }, { type: "restart" }]) ws.receive(message);
    failing = false;
    ws.receive({ type: "restart" });
    expect(engine.viewingCalls).toEqual([true, true]);
    ws.close();
    expect(engine.viewingCalls).toEqual([true, true, false]);
  });
});

describe("attachPtyWebSocket input frames", () => {
  it("writes an input frame to the PTY byte-for-byte: keys, mouse reports, pastes", () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);

    ws.receive({ type: "input", data: "h" });
    ws.receive({ type: "input", data: "\x1b[<64;52;14M" });
    ws.receive({ type: "input", data: "\x1b[200~multi\nline é\x1b[201~" });

    expect(engine.rawWrites).toEqual(["h", "\x1b[<64;52;14M", "\x1b[200~multi\nline é\x1b[201~"]);
    // Raw input never goes through the paste-and-submit path.
    expect(engine.stdinWrites).toEqual([]);
  });

  it("drops empty, oversized and non-string input frames", () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);

    ws.receive({ type: "input", data: "" });
    ws.receive({ type: "input", data: "x".repeat(PTY_INPUT_MAX_CHARS + 1) });
    ws.receive({ type: "input", data: 42 });
    ws.receive({ type: "input" });
    ws.receive({ type: "input", data: "x".repeat(PTY_INPUT_MAX_CHARS) });

    expect(engine.rawWrites).toEqual(["x".repeat(PTY_INPUT_MAX_CHARS)]);
  });

  it("keeps the keybar allow-list and the stdin paste path unchanged", () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as any, "session-1", engine);

    ws.receive({ type: "key", data: "\r" });
    ws.receive({ type: "key", data: "rm -rf /\r" });
    ws.receive({ type: "stdin", data: "hello" });

    expect(engine.rawWrites).toEqual(["\r"]);
    expect(engine.stdinWrites).toEqual(["hello"]);
  });
});

describe("attachPtyWebSocket with an exited operator shell", () => {
  it("shows the exit on resize instead of respawning, and restarts only when asked", async () => {
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    engine.initial = { snapshot: { data: "$ exit", cols: 80, rows: 24, visible: true }, ready: false };
    let exited: PtyControlEvent | undefined = { type: "exited", exitCode: 0, signal: 0 };
    Object.assign(engine, { exitNotice: () => exited });
    attachPtyWebSocket(ws as any, "session-1", engine);
    await settle();
    ws.receive({ type: "resize", cols: 101, rows: 30 });
    expect(engine.spawnCalls).toEqual([]);
    expect(controls(ws).at(-1)).toEqual({ type: "exited", exitCode: 0, signal: 0 });
    ws.receive({ type: "restart" });
    exited = undefined;
    expect(engine.restartCalls).toHaveLength(1);
    expect(engine.restartCalls[0]).toMatchObject({ cols: 101, rows: 30 });
  });
});
