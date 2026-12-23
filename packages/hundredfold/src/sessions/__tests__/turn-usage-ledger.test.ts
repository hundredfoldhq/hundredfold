import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  EMPLOYEE,
  apiContext,
  createTestHome,
  engineResult,
  eventually,
  postSession,
  rateLimitedResult,
  scriptedEngine,
  testConfig,
} from "./helpers/turn-parity-harness.js";
import { applyLegacyFallbackMigration } from "../../shared/engine-fallback.js";
import type { EngineResult, HundredfoldConfig } from "../../shared/types.js";

/**
 * Whole turns down the real runner, and what the usage ledger holds of them: the engine that ran each is charged with
 * its tokens, a turn a usage limit cut off keeps what it spent, and the time a turn waited for a limit to lift is not
 * engine time.
 */

createTestHome("hundredfold-turn-usage-ledger-");
const dbModule = await import("../../shared/db.js");

let registry: typeof import("../registry.js");
let api: typeof import("../../gateway/api.js");
let ManagerClass: typeof import("../manager.js").SessionManager;

beforeAll(async () => {
  [registry, api, { SessionManager: ManagerClass }] = await Promise.all([
    import("../registry.js"),
    import("../../gateway/api.js"),
    import("../manager.js"),
  ]);
  dbModule.initDb();
}, 60_000);

beforeEach(() => {
  dbModule.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions; DELETE FROM turn_usage;");
});

function hasSettled(id: string): boolean {
  const status = registry.getSession(id)?.status;
  return status === "idle" || status === "error" || status === "interrupted";
}

async function runTurn(config: HundredfoldConfig, claudeScript: EngineResult[], codexScript: EngineResult[] = [engineResult({ result: "fallback answer" })]) {
  const manager = new ManagerClass(
    config,
    new Map([["claude", scriptedEngine("claude", claudeScript) as never], ["codex", scriptedEngine("codex", codexScript) as never]]),
    "usage-boot",
  );
  const id = await postSession(api, apiContext(manager, config), { prompt: "probe", employee: EMPLOYEE });
  await eventually(() => hasSettled(id), 40_000);
  return id;
}

interface Row { engine: string; model: string | null; turns: number; duration_ms: number | null; input_tokens: number | null; output_tokens: number | null; cost: number | null }
const ledger = (id: string) =>
  dbModule.initDb().prepare("SELECT engine, model, turns, duration_ms, input_tokens, output_tokens, cost FROM turn_usage WHERE session_id = ? ORDER BY id").all(id) as Row[];

const fallbackConfig = () => {
  const config = testConfig({ sessions: { rateLimitStrategy: "fallback" } } as Partial<HundredfoldConfig>);
  applyLegacyFallbackMigration(config, () => {});
  return config;
};

describe("the usage ledger over whole turns", () => {
  it("holds a normal turn's tokens and the time its engine took", async () => {
    const id = await runTurn(testConfig(), [engineResult({ result: "done", sessionId: "n1", cost: 0.25, numTurns: 3, usage: [{ model: "claude-opus-5-5", inputTokens: 11, outputTokens: 2, cost: 0.25 }] })]);
    const [row, ...rest] = ledger(id);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ engine: "claude", model: "claude-opus-5-5", turns: 1, input_tokens: 11, output_tokens: 2, cost: 0.25 });
    expect(row!.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("holds a turn whose engine reported no usage as one row with NULL tokens", async () => {
    const id = await runTurn(testConfig(), [engineResult({ result: "done", sessionId: "n2", cost: 0.1, numTurns: 1 })]);
    expect(ledger(id)).toMatchObject([{ engine: "claude", input_tokens: null, output_tokens: null, cost: 0.1 }]);
  });

  it("charges a turn that fell back to another engine to the engine that ran it, and keeps what the first spent before its limit", async () => {
    const limited = { ...rateLimitedResult(-60), cost: 0.5, numTurns: 4, usage: [{ model: "claude-opus-5-5", inputTokens: 900, outputTokens: 40, cost: 0.5 }] };
    const recovered = engineResult({ result: "fallback answer", sessionId: "native-fb", cost: 0.25, numTurns: 1, usage: [{ model: "gpt-5.5", inputTokens: 70, outputTokens: 5, cost: 0.25 }] });
    const id = await runTurn(fallbackConfig(), [limited], [recovered]);

    expect(ledger(id)).toMatchObject([
      { engine: "claude", model: "claude-opus-5-5", turns: 0, input_tokens: 900, output_tokens: 40, cost: 0.5 },
      { engine: "codex", model: "gpt-5.5", turns: 1, input_tokens: 70, output_tokens: 5, cost: 0.25 },
    ]);
    // One turn in all, however many requests each engine made: what a person is shown as a turn.
    expect(ledger(id).reduce((sum, row) => sum + row.turns, 0)).toBe(1);
    // The fallback's own run was timed, and it is its row that has the time.
    expect(ledger(id)[1]!.duration_ms).not.toBeNull();
  });

  it("records what a turn a usage limit cut off spent when only its tokens are known", async () => {
    // No cost and no unpriced turn to say it ran: the tokens alone must make it worth recording.
    const limited = { ...rateLimitedResult(-60), usage: [{ model: "claude-opus-5-5", inputTokens: 300, outputTokens: 8 }] };
    const id = await runTurn(fallbackConfig(), [limited], [engineResult({ result: "fallback answer", sessionId: "native-fb2" })]);
    const rows = ledger(id);
    expect(rows[0]).toMatchObject({ engine: "claude", model: "claude-opus-5-5", input_tokens: 300, output_tokens: 8, cost: null });
    expect(rows.slice(1)).toMatchObject([{ engine: "codex", input_tokens: null }]);
  });

  it("keeps what a fallback spent before it was limited too, and what a retry spent before the limit came back", async () => {
    const spent = (model: string, inputTokens: number): EngineResult => ({ ...rateLimitedResult(-60), cost: 0.5, numTurns: 1, usage: [{ model, inputTokens, outputTokens: 1, cost: 0.5 }] });
    const id = await runTurn(
      fallbackConfig(),
      [rateLimitedResult(-60), spent("claude-opus-5-5", 8_888), engineResult({ result: "resumed answer", sessionId: "native-again", cost: 0.25, numTurns: 1, usage: [{ model: "claude-opus-5-5", inputTokens: 4, outputTokens: 1, cost: 0.25 }] })],
      [spent("gpt-5.5", 7_777)],
    );
    expect(ledger(id)).toMatchObject([
      { engine: "codex", model: "gpt-5.5", turns: 0, input_tokens: 7_777, cost: 0.5 },
      { engine: "claude", model: "claude-opus-5-5", turns: 0, input_tokens: 8_888, cost: 0.5 },
      { engine: "claude", model: "claude-opus-5-5", turns: 1, input_tokens: 4, cost: 0.25 },
    ]);
    expect(registry.getSession(id)!.totalCost).toBeCloseTo(1.25, 9);
  }, 90_000);

  it("holds an unknown price as no cost, not as a free turn", async () => {
    const id = await runTurn(testConfig(), [engineResult({ result: "done", sessionId: "n3", cost: 0, unpricedTurns: 1, numTurns: 1, usage: [{ model: "unlisted", inputTokens: 5, outputTokens: 1 }] })]);
    expect(ledger(id)).toMatchObject([{ model: "unlisted", turns: 1, input_tokens: 5, cost: null }]);
  });

  it("holds no model rather than an empty name, which no total would count", async () => {
    const id = await runTurn(testConfig(), [engineResult({ result: "done", sessionId: "n4", usage: [{ model: "", inputTokens: 5, outputTokens: 1 }] })]);
    expect(ledger(id)).toMatchObject([{ model: null, input_tokens: 5 }]);
  });

  it("leaves the time a turn waited for a usage limit to lift out of its engine time", async () => {
    // The reset passed a minute ago and the first retry waits out the retry floor.
    const limitedThenOk = [rateLimitedResult(-60), engineResult({ result: "resumed answer", sessionId: "native-retry", usage: [{ inputTokens: 4, outputTokens: 1 }] })];
    const started = Date.now();
    const id = await runTurn(testConfig(), limitedThenOk);
    const waited = Date.now() - started;
    const rows = ledger(id);
    const retried = rows.find((row) => row.input_tokens === 4)!;
    expect(waited).toBeGreaterThan(5_000);
    expect(retried.duration_ms).toBeLessThan(waited / 2);
  }, 60_000);
});
