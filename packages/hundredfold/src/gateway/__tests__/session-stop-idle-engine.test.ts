import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// node-pty loads a native module at import time; nothing here spawns.
vi.mock("node-pty", () => ({ spawn: vi.fn() }));

import { useContextMeterHarness } from "./session-context-api-harness.js";

/**
 * Claude Code keeps its process warm between turns, and a background command or Monitor that reports in it opens a
 * turn the gateway never asked for. So a stop has to end the process of an idle session too, not only a running turn's.
 * These run the real Claude engine, with a stand-in for its terminal process, behind the real stop route.
 */
const h = useContextMeterHarness();

describe("stopping an idle Claude session that holds background tasks", () => {
  let engine: import("../../engines/claude-interactive.js").InteractiveClaudeEngine;
  let lifecycle: import("../../engines/pty-lifecycle.js").PtyLifecycleManager;
  let hooks: import("../hook-registry.js").HookRegistry;
  let restore: () => void;

  beforeEach(async () => {
    const { InteractiveClaudeEngine } = await import("../../engines/claude-interactive.js");
    const { PtyLifecycleManager } = await import("../../engines/pty-lifecycle.js");
    const { HookRegistry } = await import("../hook-registry.js");
    const { handleLostBackgroundTasks } = await import("../../sessions/lost-background-tasks.js");
    hooks = new HookRegistry();
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 8 });
    engine = new InteractiveClaudeEngine(lifecycle, hooks);
    engine.onLostBackgroundTasks(handleLostBackgroundTasks); // as server.ts wires it
    const getEngine = vi.spyOn(h.apiCtx.sessionManager, "getEngine").mockReturnValue(engine);
    const getEngines = vi.spyOn(h.apiCtx.sessionManager, "getEngines").mockReturnValue(new Map([["claude", engine]]));
    restore = () => { getEngine.mockRestore(); getEngines.mockRestore(); };
  });

  afterEach(() => {
    restore();
    hooks.dispose();
  });

  /** An idle session whose warm process runs a background Bash and a Monitor. */
  function parkedSession(status: "idle" | "interrupted" = "idle", transportMeta: Record<string, string> = {}) {
    const session = h.newSession("claude");
    h.registry.updateSession(session.id, { status, transportMeta });
    const process = { pid: 4242, killed: false, kill: vi.fn(() => { process.killed = true; }) };
    lifecycle.adopt(session.id, process);
    hooks.deliver(session.id, {
      hook_event_name: "PostToolUse", tool_name: "Bash",
      tool_input: { command: "npm test", run_in_background: true }, tool_response: { backgroundTaskId: "bash1" },
    });
    hooks.deliver(session.id, {
      hook_event_name: "PostToolUse", tool_name: "Monitor",
      tool_input: { command: "tail -f run.log", description: "watch the suite" }, tool_response: { taskId: "mon1", persistent: true },
    });
    expect(engine.backgroundTasks(session.id).tasks).toHaveLength(2);
    return { session, process };
  }

  const stop = (id: string) => h.request("POST", `/api/sessions/${id}/stop`);

  it("ends its process, names the tasks that ended with it, and leaves the session idle", async () => {
    const { session, process } = parkedSession();

    const { body } = await stop(session.id);

    expect(process.killed).toBe(true);
    expect(lifecycle.getWarm(session.id)).toBeUndefined();
    expect(body).toMatchObject({ status: "stopped", noop: false, wasRunning: false, runningBackgroundTasks: [] });
    expect(body.endingBackgroundTasks.map((task: { id: string; command: string }) => [task.id, task.command]))
      .toEqual([["bash1", "npm test"], ["mon1", "tail -f run.log"]]);
    expect((await h.request("GET", `/api/sessions/${session.id}`)).body).toMatchObject({ status: "idle", stopped: true });
    expect((await stop(session.id)).body).toMatchObject({ noop: true, endingBackgroundTasks: [] });
  });

  it("is not there for someone who may not read the session: it answers as for an id that does not exist and stops nothing (call C78)", async () => {
    const { makePrivate, markSession, clearPrivacy } = await import("../../calendar/__tests__/private-boards-fixture.js");
    const db = (await import("../../shared/db.js")).initDb();
    const { session, process } = parkedSession();
    makePrivate(db, "home", { personalOwner: "user:usr_member" });
    markSession(db, session.id, "home");

    const { status, body } = await stop(session.id);
    clearPrivacy(db);

    expect(status).toBe(404);
    expect(JSON.stringify(body)).not.toMatch(/npm test|run\.log|suite|bash1|mon1/);
    expect(process.killed).toBe(false);
  });

  it("tells a parent that may not read a note its child read which tasks ended, and not what they ran", async () => {
    const { clearNotes, makeNote, markNote } = await import("../../calendar/__tests__/note-marks-fixture.js");
    const db = (await import("../../shared/db.js")).initDb();
    const parent = h.newSession("claude");
    const { session } = parkedSession();
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(parent.id, session.id);
    markNote(db, session.id, makeNote(db, { owner: "user:usr_somebody_else" }));

    const { status, body } = await h.request("POST", `/api/sessions/${session.id}/stop`, { headers: h.asSession(parent.id) });
    clearNotes(db);

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.endingBackgroundTasks.map((task: { id: string }) => task.id)).toEqual(["bash1", "mon1"]);
    expect(JSON.stringify(body)).not.toMatch(/npm test|run\.log|suite/);
  });

  it("starts no turn to report the loss, and tells the turn its owner starts next", async () => {
    const { session } = parkedSession();
    await stop(session.id);
    expect(h.pendingPrompts(session.id)).toEqual([]);

    const { readLeftBackgroundTasks } = await import("../../sessions/left-background-tasks.js");
    expect(readLeftBackgroundTasks(h.registry.getSession(session.id)!).map((task) => [task.id, task.reason]))
      .toEqual([["bash1", "stopped"], ["mon1", "stopped"]]);
    expect((await h.request("POST", `/api/sessions/${session.id}/message`, { body: { message: "carry on" } })).status).toBe(200);
    expect(h.pendingPrompts(session.id)).toEqual(["carry on"]);
    expect((await h.request("GET", `/api/sessions/${session.id}`)).body).toMatchObject({ stopped: false });
  });

  it("keeps that record when the same stop also drops a restart's resume mark", async () => {
    const { RESTART_RESUME_META_KEY } = h.registry;
    const { session } = parkedSession("interrupted", { [RESTART_RESUME_META_KEY]: "boot-1" });

    await stop(session.id);

    const { readLeftBackgroundTasks } = await import("../../sessions/left-background-tasks.js");
    const row = h.registry.getSession(session.id)!;
    expect(row.transportMeta).not.toHaveProperty(RESTART_RESUME_META_KEY);
    expect(readLeftBackgroundTasks(row).map((task) => task.id)).toEqual(["bash1", "mon1"]);
  });

  it("ends a process that came back under a session already stopped, and says the stop changed something", async () => {
    const { session } = parkedSession();
    await stop(session.id);
    const process = { pid: 4243, killed: false, kill: vi.fn(() => { process.killed = true; }) };
    lifecycle.adopt(session.id, process); // the operator opened its terminal and started a Monitor there
    hooks.deliver(session.id, {
      hook_event_name: "PostToolUse", tool_name: "Monitor", tool_input: { command: "tail -f b.log" }, tool_response: { taskId: "mon2", persistent: true },
    });

    const again = await stop(session.id);

    expect(process.killed).toBe(true);
    expect(again.body).toMatchObject({ noop: false, endingBackgroundTasks: [{ id: "mon2" }] });
  });

  const typePrompt = (id: string) => hooks.deliver(id, { hook_event_name: "UserPromptSubmit", prompt: "typed by the operator" });

  it("leaves a turn the operator is typing in the terminal alone, and says the process is still up", async () => {
    const { session, process } = parkedSession();
    typePrompt(session.id);

    const { body } = await stop(session.id);

    expect(process.killed).toBe(false);
    expect(body).toMatchObject({ wasRunning: false, noop: false, processLeftRunning: true, endingBackgroundTasks: [] });
    expect(body.runningBackgroundTasks.map((task: { id: string }) => task.id)).toEqual(["bash1", "mon1"]);

    // Once that turn is over, stopping again ends the process.
    hooks.deliver(session.id, { hook_event_name: "Stop" });
    expect((await stop(session.id)).body).toMatchObject({ noop: false, processLeftRunning: false, endingBackgroundTasks: [{ id: "bash1" }, { id: "mon1" }] });
    expect(process.killed).toBe(true);
  });

  it("leaves it alone on every stop, the first of which ended a gateway turn waiting behind it", async () => {
    const { session, process } = parkedSession();
    typePrompt(session.id);
    const turn = engine.run({ sessionId: session.id, prompt: "from the gateway", cwd: "/tmp" } as never);
    await vi.waitFor(() => expect(engine.isTurnRunning(session.id)).toBe(true));
    h.registry.updateSession(session.id, { status: "running" });

    expect((await stop(session.id)).body).toMatchObject({ wasRunning: true, processLeftRunning: true, endingBackgroundTasks: [] });
    expect((await turn).error).toMatch(/Interrupted/);
    expect((await stop(session.id)).body).toMatchObject({ noop: true, processLeftRunning: true });
    expect(process.killed).toBe(false);
    engine.kill(session.id);
  });

  it("says the process is still up when the typed turn it spared has long been silent, as one at a permission dialog is", async () => {
    const { TYPED_TURN_STOP_QUIET_MS } = await import("../../engines/claude-interactive.js");
    vi.spyOn(engine as unknown as { screenShowsSafetyPrompt(): Promise<boolean> }, "screenShowsSafetyPrompt").mockResolvedValue(true);
    const { session, process } = parkedSession();
    typePrompt(session.id);
    const turn = engine.run({ sessionId: session.id, prompt: "from the gateway", cwd: "/tmp" } as never);
    await vi.waitFor(() => expect(engine.isTurnRunning(session.id)).toBe(true));
    h.registry.updateSession(session.id, { status: "running" });
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + TYPED_TURN_STOP_QUIET_MS + 1_000);
    try {
      const { body } = await stop(session.id);
      expect(body).toMatchObject({ processLeftRunning: true, endingBackgroundTasks: [] });
      expect(body.runningBackgroundTasks.map((task: { id: string }) => task.id)).toEqual(["bash1", "mon1"]);
    } finally {
      now.mockRestore();
    }
    expect((await turn).error).toMatch(/Interrupted/);
    expect(process.killed).toBe(false);
    engine.kill(session.id);
  });

  it("is not held off by a typed turn that ended without a Stop, as one cancelled with Esc does", async () => {
    const { TYPED_TURN_STOP_QUIET_MS } = await import("../../engines/claude-interactive.js");
    const { session, process } = parkedSession();
    typePrompt(session.id);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + TYPED_TURN_STOP_QUIET_MS);
    try {
      expect((await stop(session.id)).body).toMatchObject({ processLeftRunning: false });
    } finally {
      now.mockRestore();
    }
    expect(process.killed).toBe(true);
  });
});
