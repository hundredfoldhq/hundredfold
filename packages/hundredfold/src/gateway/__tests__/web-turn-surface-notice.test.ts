import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

// Isolate the DB: HUNDREDFOLD_HOME must be set before importing the registry.
process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-web-notice-"));
const reg = await import("../../sessions/registry.js");
const { createWebTurnSurface } = await import("../web-turn-surface.js");

describe("web turn surface notices", () => {
  it("are kept in the transcript and pushed to the live chat at once", async () => {
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:notice" });
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const surface = createWebTurnSurface({
      sessionId: session.id,
      emit: ((event: string, payload: unknown) => { emitted.push({ event, payload }); }) as never,
      connectors: new Map(),
      getConfig: () => ({}) as HundredfoldConfig,
    });

    await surface.notice("🗜️ Context compacted.");

    expect(reg.getMessages(session.id).map((m) => [m.role, m.content])).toEqual([["notification", "🗜️ Context compacted."]]);
    expect(emitted).toEqual([{ event: "session:notification", payload: { sessionId: session.id, message: "🗜️ Context compacted." } }]);
  });

  it("carry a fallback hop's record in the stored message and the live event", async () => {
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:notice-hop" });
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const surface = createWebTurnSurface({
      sessionId: session.id,
      emit: ((event: string, payload: unknown) => { emitted.push({ event, payload }); }) as never,
      connectors: new Map(),
      getConfig: () => ({}) as HundredfoldConfig,
    });
    const hop = { at: "2026-10-19T10:00:00.000Z", from: "a", to: "b", fromLabel: "claude · work", toLabel: "claude · spare", reason: "rate-limit" };

    await surface.notice("⚠️ claude · work hit its usage limit. Moving to claude · spare.", { fallbackHop: hop });

    expect(reg.getMessages(session.id).map((m) => [m.role, m.content, m.meta])).toEqual([["notification", "⚠️ claude · work hit its usage limit. Moving to claude · spare.", { fallbackHop: hop }]]);
    expect(emitted).toEqual([{ event: "session:notification", payload: { sessionId: session.id, message: "⚠️ claude · work hit its usage limit. Moving to claude · spare.", meta: { fallbackHop: hop } } }]);
  });

  it("report a confirmed compaction to the live chat with the sizes it has", () => {
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:compacted" });
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const surface = createWebTurnSurface({
      sessionId: session.id,
      emit: ((event: string, payload: unknown) => { emitted.push({ event, payload }); }) as never,
      connectors: new Map(),
      getConfig: () => ({}) as HundredfoldConfig,
    });

    surface.compacted!({ preTokens: 182_000, postTokens: 31_000 });
    surface.compacted!({ preTokens: 48_200 });

    expect(emitted).toEqual([
      { event: "session:compacted", payload: { sessionId: session.id, preTokens: 182_000, postTokens: 31_000 } },
      { event: "session:compacted", payload: { sessionId: session.id, preTokens: 48_200 } },
    ]);
  });

  it("says the session changed when it goes back to waiting or leaves it, so a screen that does not poll reads it again", async () => {
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:waiting" });
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const surface = createWebTurnSurface({
      sessionId: session.id,
      emit: ((event: string, payload: unknown) => { emitted.push({ event, payload }); }) as never,
      connectors: new Map(),
      getConfig: () => ({}) as HundredfoldConfig,
    });

    await surface.waiting(true);
    await surface.waiting(false);

    expect(emitted).toEqual([
      { event: "session:updated", payload: { sessionId: session.id } },
      { event: "session:updated", payload: { sessionId: session.id } },
    ]);
  });
});
