import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_CHECK_PERSON } from "../../sessions/held/held-sessions.js";
import { call, dbModule, loadApi, registry, resetFallbackFixture, toolHeaders, unloadApi } from "./session-fallback-api-harness.js";

/**
 * What the operator may do to a held chat's engine, and how a version that failed the check is tried again. The chat here is the check's
 * own, which is nobody's: a member's chat is closed to every owner, and a request to change its engine is answered as for an id nobody made.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

beforeAll(loadApi);
afterAll(unloadApi);
beforeEach(resetFallbackFixture);

const heldChat = (engine = "claude") => {
  return registry.createSession({ engine, source: "web", sourceRef: `held-engine-${Math.random()}`, held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: ["held_check"] } } as never);
};

describe("moving a held chat to another engine", () => {
  it("is refused for an engine that cannot hold it, and the chat stays as it was", async () => {
    const chat = heldChat();
    const moved = await call("PATCH", `/api/sessions/${chat.id}`, { engine: "codex" });
    expect(moved.status).toBe(400);
    expect(JSON.stringify(moved.body)).toMatch(/only between engines that can hold it/);
    expect(registry.getSession(chat.id)!.engine).toBe("claude");
  });

  it("is not refused on those grounds for an engine that can, and not for an ordinary chat", async () => {
    const chat = heldChat();
    const toOpencode = await call("PATCH", `/api/sessions/${chat.id}`, { engine: "opencode" });
    expect(JSON.stringify(toOpencode.body)).not.toMatch(/only between engines that can hold it/);
    const ordinary = registry.createSession({ engine: "claude", source: "web", sourceRef: `plain-${Math.random()}` } as never);
    const toCodex = await call("PATCH", `/api/sessions/${ordinary.id}`, { engine: "codex" });
    expect(JSON.stringify(toCodex.body)).not.toMatch(/only between engines that can hold it/);
  });
});

describe("having a version that failed the check tried again", () => {
  const rows = () => dbModule.initDb().prepare("SELECT engine, version, status, detail FROM held_engine_checks ORDER BY engine, version").all();
  const seed = () => {
    const db = dbModule.initDb();
    db.exec("DELETE FROM held_engine_checks");
    const insert = db.prepare("INSERT INTO held_engine_checks (engine, version, revision, status, detail, checked_at) VALUES (?, ?, 'r', ?, ?, ?)");
    insert.run("claude", "1.0.0", "failed", "one: the hold failed", "2026-12-01T00:00:00.000Z");
    insert.run("claude", "1.0.1", "passed", null, "2026-12-01T00:00:00.000Z");
    insert.run("opencode", "2.0.0", "failed", "two: the hold failed", "2026-12-01T00:00:00.000Z");
  };

  it("puts every version that failed back to unchecked, and touches no pass", async () => {
    seed();
    const reply = await call("POST", "/api/engines/held-check/retry", {});
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ retried: 2 });
    expect(rows()).toEqual([
      { engine: "claude", version: "1.0.0", status: "unchecked", detail: null },
      { engine: "claude", version: "1.0.1", status: "passed", detail: null },
      { engine: "opencode", version: "2.0.0", status: "unchecked", detail: null },
    ]);
  });

  it("can be asked for one engine", async () => {
    seed();
    const reply = await call("POST", "/api/engines/held-check/retry", { engine: "opencode" });
    expect(reply.body).toEqual({ retried: 1 });
    expect(rows().map((row: any) => row.status)).toEqual(["failed", "passed", "unchecked"]);
  });

  it("is the operator's alone: a session is refused it", async () => {
    seed();
    const session = heldChat();
    const reply = await call("POST", "/api/engines/held-check/retry", {}, toolHeaders(session.id));
    expect(reply.status).toBe(403);
    expect(rows().map((row: any) => row.status)).toEqual(["failed", "passed", "failed"]);
  });
});
