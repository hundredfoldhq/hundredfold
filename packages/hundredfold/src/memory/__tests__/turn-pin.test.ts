/** A real turn sets the Todo a session's memory follows, so that a later link cannot move it. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Engine, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../../sessions/turn/types.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../shared/claude-profile-signin.js", async (original) => ({ ...await original<object>(), verifyLocalClaudeProfile: () => undefined }));
vi.mock("../../sessions/claude-auth-watch.js", async (original) => ({ ...await original<object>(), refuseClaudeLaunch: () => undefined, observeClaudeTurnOutcome: () => {} }));

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-memory-pin-"));
const registry = await import("../../sessions/registry.js");
const store = await import("../../work-items/store.js");
const { runTurn } = await import("../../sessions/turn/runner.js");
const { initDb } = await import("../../shared/db.js");

const config = {
  gateway: {}, engines: { default: "claude", claude: { model: "opus" } }, sessions: {},
  memory: { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } },
} as unknown as HundredfoldConfig;
const surface: TurnSurface = { started: async () => {}, delta: () => {}, notice: async () => {}, reply: async () => {}, waiting: async () => {}, settled: async () => {} };

describe("a turn", () => {
  it("pins the Todo the session was dispatched on as it starts, before the engine runs", async () => {
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:pin", model: "opus" });
    const todo = store.createWorkItem({ title: "Tidy the rota" } as never).id;
    registry.insertMessage(session.id, "user", "start");
    store.linkSession(todo, session.id, "operator", "execute", { via: "dispatch" });
    const pinned = () => initDb().prepare("SELECT todo_id FROM session_memory_scope WHERE session_id = ?").get(session.id);
    let seenByEngine: unknown;
    const engine: Engine = { name: "claude", async run() { seenByEngine = pinned(); return { sessionId: "t", result: "done", cost: 0 }; } };
    const attempt = registry.beginSessionAttempt(session.id)!;
    await runTurn({
      session: registry.getSession(session.id)!, attemptToken: attempt.attemptToken!, prompt: "start", attachments: [], config,
      engines: new Map([["claude", engine]]), gatewayBootId: "test-boot", connectorNames: [], channel: "web", user: "operator",
    }, surface);
    expect(seenByEngine).toEqual({ todo_id: todo });
  });
});
