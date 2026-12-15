import { describe, expect, it } from "vitest";
import { MuseTurn } from "../musecode-turn.js";
import { addTokenUsage, parseUsageChanged } from "../musecode-turn-text.js";

const SESSION = "01a13f8f-4840-7f30-92cd-aa7c6655b28c";
const TURN = "01a13f8f-48cb-7e8f-ade4-adb3e742c322";
const RATES = { input: 1, cached: 0.1, output: 5 };

function turn() {
  const t = new MuseTurn(SESSION);
  t.setTurnId(TURN);
  const feed = (method: string, params: Record<string, unknown> = {}) => t.read(method, { sessionId: SESSION, ...params });
  return { t, feed };
}

const leg = (inputTokens: number, cachedTokens: number, outputTokens: number, turnId = TURN) => ({ turnId, usage: { inputTokens, cachedTokens, outputTokens, reasoningTokens: 0 } });

describe("a turn's token usage and its cost", () => {
  it("sums the model calls' session/tokenUsage when turn/completed carries no usage, as the real host's does not", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 20, 5));
    feed("session/tokenUsage", leg(50, 0, 10));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(t.result({ terminationReason: null, costRates: RATES }).cost).toBeCloseTo((130 * 1 + 20 * 0.1 + 15 * 5) / 1e6, 12);
  });

  it("prefers the aggregate turn/completed states over the sum of the calls", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed", usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 1 } });
    expect(t.result({ terminationReason: null, costRates: RATES }).cost).toBeCloseTo((10 * 1 + 1 * 5) / 1e6, 12);
  });

  it("ignores another turn's usage and another session's", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(1000, 0, 1000, "some-other-turn"));
    t.read("session/tokenUsage", { sessionId: "reminder-child", ...leg(1000, 0, 1000) });
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(t.result({ terminationReason: null, costRates: RATES }).cost).toBeCloseTo((100 + 25) / 1e6, 12);
  });

  it("omits cost, never 0, with no rates or with no usage", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(t.result({ terminationReason: null })).not.toHaveProperty("cost");
    const none = turn();
    none.feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(none.t.result({ terminationReason: null, costRates: RATES })).not.toHaveProperty("cost");
  });
});

describe("a turn's usage by kind", () => {
  const sum = (usage: Array<{ inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }> | undefined) =>
    (usage ?? []).reduce((total, u) => total + u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), 0);

  it("takes the cached tokens out of the input, which holds them, so no token is in two kinds", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 20, 5));
    feed("session/tokenUsage", leg(50, 0, 10));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    const result = t.result({ terminationReason: null, costRates: RATES });
    expect(result.usage).toEqual([{ inputTokens: 130, outputTokens: 15, cacheReadTokens: 20, cacheWriteTokens: 0, cost: result.cost }]);
    // 150 tokens went in and 15 came out; the cache's 20 are among the 150.
    expect(sum(result.usage)).toBe(150 + 15);
    expect(result.cost).toBeCloseTo((130 * 1 + 20 * 0.1 + 15 * 5) / 1e6, 12);
  });

  it("reads cachedTokens as the cache reads, and cacheWriteTokens as outside the input", () => {
    const { t, feed } = turn();
    feed("turn/completed", { turnId: TURN, terminal: "completed", usage: { inputTokens: 100, cachedTokens: 20, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 7 } });
    expect(t.result({ terminationReason: null }).usage).toEqual([{ inputTokens: 80, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 7 }]);
  });

  it("splits the input by the same cached figure the cost bills, whatever else the host sends", () => {
    // cacheReadTokens is neither taken for the cached count nor added to the input: the repository reads it two ways.
    for (const usage of [
      { inputTokens: 1_000, cachedTokens: 0, outputTokens: 5, cacheReadTokens: 800 },
      { inputTokens: 1_000, cachedTokens: 200, outputTokens: 5, cacheReadTokens: 800 },
      { inputTokens: 1_000, cachedTokens: 200, outputTokens: 5 },
    ]) {
      const { t, feed } = turn();
      feed("turn/completed", { turnId: TURN, terminal: "completed", usage });
      const result = t.result({ terminationReason: null, costRates: RATES });
      const [entry] = result.usage!;
      expect(entry!.cacheReadTokens).toBe(usage.cachedTokens);
      expect(entry!.inputTokens + entry!.cacheReadTokens!).toBe(usage.inputTokens);
      expect(result.cost).toBeCloseTo((entry!.inputTokens * RATES.input + entry!.cacheReadTokens! * RATES.cached + entry!.outputTokens * RATES.output) / 1e6, 12);
    }
  });

  it("never takes more out of the input than it holds", () => {
    const { t, feed } = turn();
    feed("turn/completed", { turnId: TURN, terminal: "completed", usage: { inputTokens: 10, cachedTokens: 40, outputTokens: 1 } });
    expect(t.result({ terminationReason: null }).usage).toEqual([{ inputTokens: 0, outputTokens: 1, cacheReadTokens: 10, cacheWriteTokens: 0 }]);
  });

  it("has the tokens with no cost when the model's rates are not known", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    const result = t.result({ terminationReason: null });
    expect(result).not.toHaveProperty("cost");
    expect(result.usage).toEqual([{ inputTokens: 100, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
  });

  it("is of the same tokens the cost is: the aggregate when there is one, else the calls", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed", usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 1 } });
    const result = t.result({ terminationReason: null, costRates: RATES });
    expect(result.usage).toEqual([expect.objectContaining({ inputTokens: 10, outputTokens: 1 })]);
  });

  it("ignores another turn's usage, as the cost does", () => {
    const { t, feed } = turn();
    feed("session/tokenUsage", leg(1000, 0, 1000, "some-other-turn"));
    feed("session/tokenUsage", leg(100, 0, 5));
    feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(t.result({ terminationReason: null }).usage).toEqual([expect.objectContaining({ inputTokens: 100, outputTokens: 5 })]);
  });

  it("is on a turn that was cut off or failed too, which spent its tokens", () => {
    const cancelled = turn();
    cancelled.feed("session/tokenUsage", leg(100, 20, 5));
    cancelled.feed("turn/completed", { turnId: TURN, terminal: "cancelled" });
    const result = cancelled.t.result({ terminationReason: null, costRates: RATES });
    expect(result.error).toMatch(/^Interrupted/);
    expect(result.usage).toEqual([expect.objectContaining({ inputTokens: 80, cacheReadTokens: 20, outputTokens: 5 })]);

    const stopped = turn();
    stopped.feed("session/tokenUsage", leg(7, 0, 1));
    expect(stopped.t.result({ terminationReason: "stopped by the operator" }).usage).toEqual([expect.objectContaining({ inputTokens: 7 })]);
  });

  it("is absent when the turn carried no usage, or none in it", () => {
    const none = turn();
    none.feed("turn/completed", { turnId: TURN, terminal: "completed" });
    expect(none.t.result({ terminationReason: null })).not.toHaveProperty("usage");
    const empty = turn();
    empty.feed("turn/completed", { turnId: TURN, terminal: "completed", usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0 } });
    expect(empty.t.result({ terminationReason: null })).not.toHaveProperty("usage");
  });
});

describe("addTokenUsage", () => {
  it("adds the counters and keeps the cache counters only when one side has them", () => {
    const a = { inputTokens: 1, cachedTokens: 2, outputTokens: 3, cacheReadTokens: 4 };
    const b = { inputTokens: 10, cachedTokens: 20, outputTokens: 30 };
    expect(addTokenUsage(a, b)).toEqual({ inputTokens: 11, cachedTokens: 22, outputTokens: 33, cacheReadTokens: 4 });
    expect(addTokenUsage(undefined, b)).toBe(b);
    expect(addTokenUsage(a, undefined)).toBe(a);
    expect(addTokenUsage(undefined, undefined)).toBeUndefined();
  });
});

describe("parseUsageChanged", () => {
  it("reads a snapshot, and nothing from params without a window, a weekly block or a stamp", () => {
    const params = { observedAtMs: 5, tier: "everyday", window: { usedPercent: 42, windowDurationMins: 300, resetsAtMs: 9 }, weekly: { usedPercent: 17, resetsAtMs: 99 } };
    expect(parseUsageChanged(params)).toEqual({ observedAtMs: 5, tier: "everyday", window: { usedPercent: 42, windowDurationMins: 300, resetsAtMs: 9 }, weekly: { usedPercent: 17, resetsAtMs: 99 } });
    expect(parseUsageChanged({ ...params, weekly: undefined })).toBeUndefined();
    expect(parseUsageChanged({ ...params, observedAtMs: undefined })).toBeUndefined();
  });
});
