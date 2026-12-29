import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";
import { OpencodeTurn } from "../../engines/opencode-turn.js";
import { USAGE_NONE, type UsageAnalytics } from "../../shared/usage-analytics-wire.js";

/**
 * An opencode turn's cache writes, from opencode's step events to what the usage analytics answer (MAR-740).
 *
 * The token blocks are real ones, read from an opencode message database. Which provider reports a cache write decides
 * whether there is one: Anthropic's models, through OpenRouter, report them; DeepSeek's report cache hits and misses
 * only, so opencode's `cache.write` is 0 on every one of its steps and what missed is counted as `input`.
 */

createTestHome("hundredfold-opencode-cache-write-");
let registry: typeof import("../registry.js");
let store: typeof import("../usage-analytics-store.js");
let buckets: typeof import("../usage-analytics-buckets.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  registry = await import("../registry.js");
  store = await import("../usage-analytics-store.js");
  buckets = await import("../usage-analytics-buckets.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

beforeEach(() => {
  db.exec("DELETE FROM turn_usage; DELETE FROM engine_spend; DELETE FROM session_cost_marks; DELETE FROM sessions;");
});

/** Anthropic's `claude-sonnet-5` through OpenRouter: the first request writes the prompt to the cache, the next reads it back. */
const ANTHROPIC_STEPS = [
  { cost: 0.294114, tokens: { total: 117388, input: 2, output: 86, reasoning: 0, cache: { write: 117300, read: 0 } } },
  { cost: 0.024774, tokens: { total: 117646, input: 2, output: 60, reasoning: 0, cache: { write: 284, read: 117300 } } },
  { cost: 0.0330427, tokens: { total: 119438, input: 2, output: 732, reasoning: 19, cache: { write: 779, read: 117906 } } },
];

/** DeepSeek's `deepseek-v4.1-flash`: hits are `cache.read`, and no step has a write. */
const DEEPSEEK_STEPS = [
  { cost: 0.001043226, tokens: { total: 258616, input: 499, output: 72, reasoning: 253, cache: { write: 0, read: 257792 } } },
  { cost: 0.001092636, tokens: { total: 258033, input: 1310, output: 135, reasoning: 76, cache: { write: 0, read: 256512 } } },
];

/** What opencode 1.x's `run` writes for a step that has finished, fed through the turn that reads them. */
function turnOf(steps: Array<{ cost: number; tokens: object }>) {
  const turn = new OpencodeTurn("");
  steps.forEach(({ cost, tokens }, index) => {
    const reason = index === steps.length - 1 ? "stop" : "tool-calls";
    turn.readLine(JSON.stringify({ type: "step_finish", sessionID: "ses_mar740", part: { type: "step-finish", reason, cost, tokens } }), null);
  });
  return turn.result({ code: 0, terminationReason: null, stderr: "" });
}

/** The turn as the session settles it, and the analytics over the day it ran. */
async function analyticsAfter(model: string, steps: Array<{ cost: number; tokens: object }>): Promise<UsageAnalytics> {
  const session = registry.createSession({ engine: "opencode", model, source: "web", sourceRef: `web:${Math.random()}`, employee: "worker" });
  const result = turnOf(steps);
  registry.recordTurnAccounting(session.id, { cost: result.cost, numTurns: result.numTurns, usage: result.usage }, { receipt: true });
  const day = new Date().toISOString().slice(0, 10);
  const plan = buckets.planUsageBuckets(day, day, "UTC", "day");
  if ("error" in plan) throw new Error(plan.error);
  return store.readUsageAnalytics(db, { from: day, to: day, timeZone: "UTC", bucket: "day", buckets: plan, filters: {}, departments: new Map() });
}

describe("an opencode turn on a model that writes to the cache", () => {
  it("keeps every step's cache writes in the turn's usage", () => {
    expect(turnOf(ANTHROPIC_STEPS).usage).toEqual([{ inputTokens: 6, outputTokens: 897, cacheReadTokens: 235_206, cacheWriteTokens: 118_363 }]);
  });

  it("is a row of the ledger with its cache writes", () => {
    const session = registry.createSession({ engine: "opencode", model: "openrouter/anthropic/claude-sonnet-5", source: "web", sourceRef: "web:1", employee: "worker" });
    const result = turnOf(ANTHROPIC_STEPS);
    registry.recordTurnAccounting(session.id, { cost: result.cost, numTurns: result.numTurns, usage: result.usage }, { receipt: true });
    const row = db.prepare("SELECT engine, input_tokens AS i, output_tokens AS o, cache_read_tokens AS r, cache_write_tokens AS w FROM turn_usage").get();
    expect(row).toEqual({ engine: "opencode", i: 6, o: 897, r: 235_206, w: 118_363 });
  });

  it("shows in the analytics' totals, engine and model, as Claude's cache creation does", async () => {
    const answer = await analyticsAfter("openrouter/anthropic/claude-sonnet-5", ANTHROPIC_STEPS);
    const tokens = { input: 6, output: 897, cacheRead: 235_206, cacheWrite: 118_363, total: 6 + 897 + 235_206 + 118_363 };
    expect(answer.totals.tokens).toEqual(tokens);
    expect(answer.byEngine.find((group) => group.key === "opencode")?.tokens).toEqual(tokens);
    expect(answer.byModel.find((group) => group.key !== USAGE_NONE)?.tokens).toEqual(tokens);
    expect(answer.buckets.reduce((sum, bucket) => sum + bucket.tokens.cacheWrite, 0)).toBe(118_363);
  });
});

describe("an opencode turn on a model that reports only cache hits", () => {
  it("has no cache writes to keep, and counts what missed as input", async () => {
    expect(turnOf(DEEPSEEK_STEPS).usage).toEqual([{ inputTokens: 1_809, outputTokens: 536, cacheReadTokens: 514_304, cacheWriteTokens: 0 }]);
    const answer = await analyticsAfter("opencode-go/deepseek-v4.1-flash", DEEPSEEK_STEPS);
    expect(answer.totals.tokens).toEqual({ input: 1_809, output: 536, cacheRead: 514_304, cacheWrite: 0, total: 1_809 + 536 + 514_304 });
  });
});
