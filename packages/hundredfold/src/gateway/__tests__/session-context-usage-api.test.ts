import { describe, expect, it } from "vitest";
import { TRANSCRIPT_ACTIVITY_META_KEY } from "../external-turns.js";
import { decideAutoCompaction } from "../../sessions/auto-compaction.js";
import { useContextMeterHarness } from "./session-context-api-harness.js";

/** `GET /api/sessions/:id/context-usage` against the real gateway API and registry. */
const h = useContextMeterHarness();

describe("GET /api/sessions/:id/context-usage", () => {
  it("reports the size, the model's window, the policy and that a compaction is available", async () => {
    const s = h.newSession("claude");
    h.registry.updateSession(s.id, { model: "opus", lastContextTokens: 123_456 });
    h.setEngineConfig({ claude: { autoCompact: { enabled: true, maxContextTokens: 150_000 } } });
    const res = await h.request("GET", `/api/sessions/${s.id}/context-usage`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      sessionId: s.id,
      engine: "claude",
      model: "opus",
      modelLabel: "Opus (Latest)",
      contextTokens: 123_456,
      contextWindow: 200_000,
      autoCompact: { enabled: true, budgetTokens: 150_000, coldTrigger: { enabled: true, minContextTokens: 100_000, cacheWindowSeconds: 3600 }, lastActivityAt: null },
      compact: { available: true },
    });
  });

  it("uses the engine's default model, and nulls for what is unknown", async () => {
    const fresh = h.newSession("claude", { conversation: false });
    const res = await h.request("GET", `/api/sessions/${fresh.id}/context-usage`);
    expect(res.body).toMatchObject({
      model: "opus", modelLabel: "Opus (Latest)", contextTokens: null, contextWindow: 200_000,
      autoCompact: { enabled: true, budgetTokens: 400_000, coldTrigger: { enabled: true, minContextTokens: 100_000, cacheWindowSeconds: 3600 } },
      compact: { available: false, reason: { code: "no-conversation" } },
    });

    const noWindow = h.newSession("claude");
    h.registry.updateSession(noWindow.id, { model: "sonnet" });
    expect((await h.request("GET", `/api/sessions/${noWindow.id}/context-usage`)).body).toMatchObject({ model: "sonnet", contextWindow: null });
  });

  it("reports no budget for a claude engine whose auto-compaction is turned off", async () => {
    h.setEngineConfig({ claude: { autoCompact: { enabled: false } } });
    const s = h.newSession("claude");
    expect((await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body.autoCompact).toMatchObject({ enabled: false, budgetTokens: null, coldTrigger: { enabled: false, minContextTokens: 100_000, cacheWindowSeconds: 3600 } });
  });

  it("reads a [1m] model as 1,000,000", async () => {
    const s = h.newSession("claude");
    h.registry.updateSession(s.id, { model: "opus[1m]" });
    expect((await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body).toMatchObject({ model: "opus[1m]", contextWindow: 1_000_000 });
  });

  it("says unsupported (with a null policy) for an engine that cannot compact", async () => {
    const s = h.newSession("codex");
    const body = (await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body;
    expect(body).toMatchObject({ engine: "codex", autoCompact: { enabled: false, budgetTokens: null, coldTrigger: null, lastActivityAt: null }, compact: { available: false, reason: { code: "unsupported" } } });
    expect(body.compact.retryAt).toBeUndefined();
  });

  it("reports a refusal for a terminal session", async () => {
    const s = h.newSession("terminal", { source: "terminal" });
    expect((await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body.compact.reason.code).toBe("terminal");
  });

  it("reports busy while a turn runs, queued behind it, and compacting for a compaction turn or an auto-compaction", async () => {
    const s = h.newSession("claude");
    h.registry.updateSession(s.id, { status: "running" } as never);
    const compactOf = async () => (await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body.compact.reason.code;
    expect(await compactOf()).toBe("busy");

    const itemId = h.queueItems.enqueueQueueItem(s.id, s.sessionKey, "/compact");
    h.queueItems.markQueueItemRunning(itemId);
    expect(await compactOf()).toBe("compacting");
    h.queueItems.markQueueItemCompleted(itemId);
    expect(await compactOf()).toBe("busy");

    h.registry.updateSession(s.id, { status: "idle" } as never);
    h.queueItems.enqueueQueueItem(s.id, s.sessionKey, "hello");
    expect(await compactOf()).toBe("queued");

    const other = h.newSession("claude");
    h.autoCompaction.markAutoCompacting(other.id, true);
    try {
      expect((await h.request("GET", `/api/sessions/${other.id}/context-usage`)).body.compact.reason.code).toBe("compacting");
    } finally {
      h.autoCompaction.markAutoCompacting(other.id, false);
    }
  });

  it("reports the cooldown with retryAt, and never claims it", async () => {
    const s = h.newSession("claude");
    expect(h.selfCompactionAt(s.id)).toBeUndefined();
    await h.request("GET", `/api/sessions/${s.id}/context-usage`);
    await h.request("GET", `/api/sessions/${s.id}/context-usage`);
    expect(h.selfCompactionAt(s.id)).toBeUndefined();

    const claimedAt = Date.now() - 120_000;
    h.registry.claimSelfCompaction(s.id, claimedAt, 600_000);
    const body = (await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body;
    expect(body.compact).toMatchObject({ available: false, reason: { code: "cooldown" }, retryAt: new Date(claimedAt + 600_000).toISOString() });
    expect(h.selfCompactionAt(s.id)).toBe(claimedAt);
  });

  it("answers 404 for an unknown session", async () => {
    const res = await h.request("GET", "/api/sessions/no-such-session/context-usage");
    expect(res.status).toBe(404);
  });

  /**
   * The cold trigger's rule, pinned from the gateway's side. The web's idle notice applies the same rule to the
   * same three wire fields (`contextTokens`, `autoCompact.coldTrigger`, `autoCompact.lastActivityAt`); its test
   * (`lib/__tests__/cold-cache-idle.test.ts`) carries this table too. Change one, change both.
   */
  describe("the cold trigger's inputs", () => {
    const NOW = Date.parse("2026-09-29T12:00:00Z");
    const idleFor = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
    it.each([
      ["a long session idle past the window", 150_000, 2 * 3600, true],
      ["exactly at the context threshold and the window", 100_000, 3600, true],
      ["one token under the context threshold", 99_999, 2 * 3600, false],
      ["one second inside the window", 100_000, 3599, false],
    ])("%s", async (_name, tokens, idleSeconds, cold) => {
      const s = h.newSession("claude");
      h.registry.updateSession(s.id, { lastContextTokens: tokens });
      h.registry.recordEngineSessionId(s.id, "claude", "claude-pinned", { lastSyncedAt: idleFor(idleSeconds) });
      const live = h.registry.getSession(s.id)!;
      const decision = decideAutoCompaction({
        config: { engines: { default: "claude", claude: {} } } as never, session: live, engine: "claude", opencodeMode: undefined,
        prompt: "carry on", compactionTurn: false, syncRequested: false, now: NOW,
      });
      expect(decision.compact && decision.trigger === "cold").toBe(cold);
      // The wire carries the rule's inputs and the clock the decision read, untouched.
      const wire = (await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body;
      expect(wire.contextTokens).toBe(tokens);
      expect(wire.autoCompact.coldTrigger).toEqual({ enabled: true, minContextTokens: 100_000, cacheWindowSeconds: 3600 });
      expect(wire.autoCompact.lastActivityAt).toBe(live.engineSessions?.claude?.lastSyncedAt);
    });

    it("reads terminal-typed activity as the idle clock, as the decision does", async () => {
      const s = h.newSession("claude");
      h.registry.updateSession(s.id, { lastContextTokens: 150_000 });
      h.registry.recordEngineSessionId(s.id, "claude", "claude-pinned", { lastSyncedAt: idleFor(80 * 60) });
      const typedAt = idleFor(2 * 60);
      const live = h.registry.getSession(s.id)!;
      h.registry.updateSession(s.id, { transportMeta: { ...(live.transportMeta ?? {}), [TRANSCRIPT_ACTIVITY_META_KEY]: typedAt } });
      const withTyped = h.registry.getSession(s.id)!;
      const decision = decideAutoCompaction({
        config: { engines: { default: "claude", claude: {} } } as never, session: withTyped, engine: "claude", opencodeMode: undefined,
        prompt: "carry on", compactionTurn: false, syncRequested: false, now: NOW,
      });
      expect(decision.compact && decision.trigger === "cold").toBe(false);
      const wire = (await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body;
      expect(wire.autoCompact.lastActivityAt).toBe(typedAt);
    });

    it("reports no idle clock when nothing records the engine's activity", async () => {
      const s = h.newSession("claude", { conversation: false });
      expect((await h.request("GET", `/api/sessions/${s.id}/context-usage`)).body.autoCompact.lastActivityAt).toBeNull();
    });
  });
});

