import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineResult, EngineRunOpts, StreamDelta } from "../../shared/types.js";
import type { GatewayEmit } from "../../shared/gateway-events.js";
import { createHarness, playedAll } from "./hub-harness.js";
import { settle } from "./fakes.js";

/**
 * A session compacting during a voice call. The engine streams the summary it writes like any other reply, so it was
 * read out in full, ahead of the answer the caller was waiting for. Driven through the real turn runner, web surface
 * and voice hub: only the engine and the speech providers are fakes.
 */

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));

const { reg, configWith, coldSession, runOne, answered, ENABLED, MINUTE } = await import("../../sessions/__tests__/helpers/auto-compact-harness.js");
const { createWebTurnSurface } = await import("../../gateway/web-turn-surface.js");
const { CompactionStreamGate } = await import("../../engines/claude-interactive.js");

/** What Claude Code 2.1.357 streams for a compaction: one text block, with no `<analysis>` ahead of the summary. */
const SUMMARY = ["<summ", "ary>\n1. Primary Request and Intent:\n", "   The caller asked for a bigger model. It was agreed.\n", "</summary>"];
const REPLY = "I am back. Shall we carry on?";

const text = (content: string): StreamDelta => ({ type: "text", content });
const COMPACTED: EngineResult = { sessionId: "thread-1", result: "", compaction: { preTokens: 162_000, postTokens: 21_800 }, contextTokens: 21_800 };

/** An engine that streams a summary for a `/compact` and a reply for anything else. */
function compactingEngine(name: string, onMessage?: (opts: EngineRunOpts) => void): Engine {
  return {
    name,
    async run(opts) {
      if (opts.prompt.startsWith("/compact")) {
        opts.onStream?.({ type: "thinking", content: "What matters here?" });
        for (const chunk of SUMMARY) opts.onStream?.(text(chunk));
        return COMPACTED;
      }
      onMessage?.(opts);
      opts.onStream?.(text(REPLY));
      return answered("thread-1", REPLY);
    },
  };
}

/** A call on `sessionId`, with the gateway's events reaching the voice hub as they do in the gateway. */
function call(sessionId: string) {
  const h = createHarness();
  const { socket, attachment } = h.connect({ sessionId });
  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const emit = ((event: string, payload: Record<string, unknown>) => {
    events.push({ event, payload });
    h.hub.onEvent(event, payload);
  }) as unknown as GatewayEmit;
  const surface = createWebTurnSurface({ sessionId, emit, connectors: new Map(), getConfig: () => configWith(undefined) });
  return {
    async turn(engine: Engine, prompt: string, config = configWith({ enabled: false })) {
      emit("session:started", { sessionId, userTurn: false } as never);
      await runOne(engine, sessionId, prompt, surface, config);
      await settle();
    },
    async spoken(): Promise<string> {
      for (let i = 0; i < 12; i += 1) {
        playedAll(socket, attachment);
        await settle();
      }
      return h.tts.calls.join(" ");
    },
    /** The reply text the live chat was sent. */
    shown: () => events.filter((e) => e.event === "session:delta" && ["text", "text_snapshot", "thinking"].includes(String(e.payload.type))).map((e) => e.payload.content).join(""),
    stored: () => reg.getMessages(sessionId).filter((m) => m.role === "assistant" || m.role === "thinking").map((m) => m.content),
  };
}

describe("a compaction during a voice call is never spoken", () => {
  beforeEach(async () => {
    const db = (await import("../../shared/db.js")).initDb();
    db.exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
  });

  it.each<[string, { model: string; engine?: string } | undefined]>([
    ["with no switch", undefined],
    ["before a switch to another model", { model: "sonnet" }],
    ["before a switch to another engine", { engine: "opencode", model: "x/y" }],
  ])("says only the reply after a /compact turn %s", async (_name, move) => {
    const sessionId = coldSession("claude", `web:voice-compact-${move?.engine ?? move?.model ?? "same"}`, 162_000, 0);
    const c = call(sessionId);

    await c.turn(compactingEngine("claude"), "/compact keep the ids");
    if (move) reg.updateSession(sessionId, move);
    await c.turn(compactingEngine(move?.engine ?? "claude"), "Resume from the handoff.");

    expect(await c.spoken()).toBe(REPLY);
    expect(c.shown()).toBe(REPLY);
    expect(c.stored()).toEqual([REPLY]);
  });

  it("says only the reply when the gateway compacts the session ahead of the message", async () => {
    const sessionId = coldSession("claude", "web:voice-auto-compact", 180_000, 30 * MINUTE);
    const prompts: string[] = [];
    const c = call(sessionId);

    await c.turn(compactingEngine("claude", (opts) => prompts.push(opts.prompt)), "carry on", configWith(ENABLED));

    expect(prompts).toEqual(["carry on"]);
    expect(reg.getMessages(sessionId).some((m) => m.content.includes("compacted"))).toBe(true);
    expect(await c.spoken()).toBe(REPLY);
    expect(c.stored()).toEqual([REPLY]);
  });

  it("says only the reply when Claude Code compacts on its own in the middle of the turn", async () => {
    const sessionId = coldSession("claude", "web:voice-native-compact", 162_000, 0);
    const c = call(sessionId);
    // The engine's own seam: every assistant message of the turn goes through the gate.
    const engine: Engine = {
      name: "claude",
      async run(opts) {
        const gate = new CompactionStreamGate();
        for (const message of [SUMMARY, [REPLY]]) {
          gate.reset();
          for (const chunk of message) for (const d of gate.accept([text(chunk)])) opts.onStream?.(d);
          for (const d of gate.end()) opts.onStream?.(d);
        }
        return answered("thread-1", REPLY);
      },
    };

    await c.turn(engine, "carry on");

    expect(await c.spoken()).toBe(REPLY);
    expect(c.shown()).toBe(REPLY);
    expect(c.stored()).toEqual([REPLY]);
  });
});
