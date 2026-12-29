import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";
import type { EngineResult, TurnTokenUsage } from "../../shared/types.js";

/** What recordTurnAccounting writes to the usage ledger, and when it writes nothing. */

createTestHome("hundredfold-usage-ledger-record-");
let registry: typeof import("../registry.js");
let accounting: typeof import("../turn/accounting.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  registry = await import("../registry.js");
  accounting = await import("../turn/accounting.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

beforeEach(() => {
  db.exec("DELETE FROM turn_usage; DELETE FROM engine_spend; DELETE FROM session_cost_marks; DELETE FROM sessions;");
});

interface LedgerRow {
  turn_id: string; session_id: string; engine: string; model: string | null; employee: string | null; source: string;
  at_ms: number; turns: number; duration_ms: number | null;
  input_tokens: number | null; output_tokens: number | null; cache_read_tokens: number | null; cache_write_tokens: number | null; cost: number | null;
}
const rows = () => db.prepare("SELECT * FROM turn_usage ORDER BY id").all() as LedgerRow[];
const session = (extra: Record<string, unknown> = {}) =>
  registry.createSession({ engine: "claude", model: "opus", source: "web", sourceRef: `web:${Math.random()}`, employee: "worker", ...extra }).id;
const totals = (id: string) => db.prepare("SELECT total_cost AS cost, total_turns AS turns FROM sessions WHERE id = ?").get(id);

/** What `settleTurn` passes: the turn's own receipt. */
const RECEIPT = { receipt: true } as const;

const OPUS: TurnTokenUsage = { model: "claude-opus-5-5", inputTokens: 100, outputTokens: 10, cacheReadTokens: 1_000, cacheWriteTokens: 50, cost: 0.4 };
const HAIKU: TurnTokenUsage = { model: "claude-haiku-4-5", inputTokens: 30, outputTokens: 3, cacheReadTokens: 300, cost: 0.1 };

describe("a turn's unpriced count", () => {
  it("goes on the first row only, and is NULL where nothing said", () => {
    const id = session();
    registry.recordTurnAccounting(id, { cost: 0.5, numTurns: 4, unpricedTurns: 2, usage: [{ ...OPUS, cost: undefined }, { ...HAIKU, cost: undefined }] }, RECEIPT);
    registry.recordTurnAccounting(id, { cost: 0.2, numTurns: 1, unpricedTurns: 0 }, RECEIPT);
    const unpriced = db.prepare("SELECT unpriced_turns AS n FROM turn_usage ORDER BY id").all();
    expect(unpriced).toEqual([{ n: 2 }, { n: null }, { n: 0 }]);
    expect(db.prepare("SELECT unpriced_turns AS n FROM sessions WHERE id = ?").get(id)).toEqual({ n: 2 });
  });

  it("is a column an older ledger gains, with its rows kept", async () => {
    const { migrateUsageLedger } = await import("../usage-ledger.js");
    db.exec("DROP INDEX IF EXISTS idx_turn_usage_engine_account_model_at; ALTER TABLE turn_usage DROP COLUMN unpriced_turns");
    db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, source, at_ms, turns, cost) VALUES ('old', 'gone', 'claude', 'web', 1000, 1, 0.5)").run();
    migrateUsageLedger(db);
    migrateUsageLedger(db);
    expect(db.prepare("SELECT cost, unpriced_turns AS n FROM turn_usage WHERE turn_id = 'old'").get()).toEqual({ cost: 0.5, n: null });
  });
});

describe("a turn's rows", () => {
  it("are one for each model that answered, with the turn's count and engine time on the first only", () => {
    const id = session();
    registry.recordTurnAccounting(id, { cost: 0.5, numTurns: 4, durationMs: 1_234, usage: [OPUS, HAIKU] }, RECEIPT);
    const [first, second, ...rest] = rows();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      session_id: id, engine: "claude", model: "claude-opus-5-5", employee: "worker", source: "web", turns: 1, duration_ms: 1_234,
      input_tokens: 100, output_tokens: 10, cache_read_tokens: 1_000, cache_write_tokens: 50, cost: 0.4,
    });
    expect(second).toMatchObject({
      session_id: id, engine: "claude", model: "claude-haiku-4-5", employee: "worker", source: "web", turns: 0, duration_ms: null,
      input_tokens: 30, output_tokens: 3, cache_read_tokens: 300, cache_write_tokens: 0, cost: 0.1,
    });
    expect(second!.turn_id).toBe(first!.turn_id);
    expect(second!.at_ms).toBe(first!.at_ms);
    // A plain sum over the rows is right.
    const sum = db.prepare("SELECT SUM(turns) AS turns, SUM(duration_ms) AS ms, SUM(cost) AS cost FROM turn_usage").get() as { turns: number; ms: number; cost: number };
    // One turn, whatever the engine's count of model requests says.
    expect(sum).toEqual({ turns: 1, ms: 1_234, cost: 0.5 });
    expect(totals(id)).toEqual({ cost: 0.5, turns: 4 });
  });

  it("put the turn's cost on the first row when no entry has one of its own", () => {
    const id = session();
    const bare = (model: string, inputTokens: number): TurnTokenUsage => ({ model, inputTokens, outputTokens: 1 });
    registry.recordTurnAccounting(id, { cost: 0.9, numTurns: 1, usage: [bare("a", 1), bare("b", 2)] }, RECEIPT);
    expect(rows().map((r) => r.cost)).toEqual([0.9, null]);
  });

  it("keep an entry whose cost is not known without one, beside entries that have it", () => {
    const id = session();
    registry.recordTurnAccounting(id, { cost: 0.4, numTurns: 2, usage: [OPUS, { model: "claude-nova-9", inputTokens: 5, outputTokens: 1 }] }, RECEIPT);
    expect(rows().map((r) => [r.model, r.cost])).toEqual([["claude-opus-5-5", 0.4], ["claude-nova-9", null]]);
  });

  it("are one row with NULL tokens when the engine reported no usage, so the screen can count what is missing", () => {
    const id = session();
    registry.recordTurnAccounting(id, { cost: 0.25, numTurns: 1, durationMs: 80 }, RECEIPT);
    registry.recordTurnAccounting(id, { numTurns: 2 }, RECEIPT);
    expect(rows()).toMatchObject([
      { model: "opus", turns: 1, duration_ms: 80, input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, cost: 0.25 },
      { model: "opus", turns: 1, duration_ms: null, input_tokens: null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null, cost: null },
    ]);
  });

  it("have no engine time and no turn for work recorded between turns, whose tokens and cost still count", () => {
    const id = session();
    registry.recordTurnAccounting(id, { cost: 0.1, numTurns: 3, usage: [HAIKU] });
    expect(rows()).toMatchObject([{ turns: 0, duration_ms: null, input_tokens: 30, cost: 0.1 }]);
    // The session's own count is as it was.
    expect(totals(id)).toEqual({ cost: 0.1, turns: 3 });
  });

  it("are none for a record that is not a turn and has no tokens, cost or time", () => {
    const id = session();
    registry.recordTurnAccounting(id, { numTurns: 1 });
    registry.recordTurnAccounting(id, { cost: 0, numTurns: 1, usage: [] });
    expect(rows()).toEqual([]);
    expect(totals(id)).toEqual({ cost: 0, turns: 2 });
    // Engine time alone is something, as is a turn.
    registry.recordTurnAccounting(id, { numTurns: 1, durationMs: 5 });
    registry.recordTurnAccounting(id, { numTurns: 1 }, RECEIPT);
    expect(rows()).toHaveLength(2);
  });

  it("name the model the entry names, else the one the turn ran on, else the session's", () => {
    const id = session({ model: "sonnet" });
    registry.recordTurnAccounting(id, { numTurns: 1, model: "claude-sonnet-5-5", usage: [{ inputTokens: 1, outputTokens: 1 }, { model: "claude-haiku-4-5", inputTokens: 1, outputTokens: 1 }] }, RECEIPT);
    registry.recordTurnAccounting(id, { numTurns: 1, usage: [{ inputTokens: 1, outputTokens: 1 }] }, RECEIPT);
    expect(rows().map((r) => r.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-4-5", "sonnet"]);
  });

  it("copy the session's attributes as they are, and keep them when the session is gone", () => {
    const id = session({ source: "cron", sourceRef: "cron:nightly", employee: "" });
    registry.recordTurnAccounting(id, { numTurns: 1, usage: [HAIKU] }, RECEIPT);
    registry.deleteSession(id);
    expect(rows()).toMatchObject([{ session_id: id, employee: null, source: "cron", input_tokens: 30 }]);
  });

  it("are not written for a session that no longer exists", () => {
    expect(() => registry.recordTurnAccounting("gone", { cost: 1, numTurns: 1, usage: [OPUS] }, RECEIPT)).not.toThrow();
    expect(rows()).toEqual([]);
  });
});

describe("a turn that fell back to another engine", () => {
  it("is charged to the engine that ran it, with its model", () => {
    const id = session({ engine: "codex", model: "gpt-5.5" });
    registry.recordTurnAccounting(id, { cost: 0.4, numTurns: 1, engine: "claude", model: "claude-opus-5-5", usage: [{ inputTokens: 9, outputTokens: 1 }] }, RECEIPT);
    expect(rows()).toMatchObject([{ engine: "claude", model: "claude-opus-5-5", input_tokens: 9 }]);
  });
});

describe("a failed or interrupted turn that spent tokens", () => {
  it.each([
    ["failed", "Claude exited with code 1"],
    ["interrupted", "Interrupted: stopped by the operator"],
  ])("is recorded when it was %s", (_how, error) => {
    const id = session();
    const result: EngineResult = { sessionId: "s", result: "", error, cost: 0.12, numTurns: 2, runMs: 900, usage: [HAIKU] };
    registry.recordTurnAccounting(id, accounting.accountingOf(result, "claude-haiku-4-5"), RECEIPT);
    expect(rows()).toMatchObject([{ model: "claude-haiku-4-5", turns: 1, duration_ms: 900, input_tokens: 30, output_tokens: 3, cost: 0.1 }]);
  });
});

describe("accountingOf", () => {
  it("carries the usage and the engine time of a result into what is recorded", () => {
    const usage = [HAIKU];
    expect(accounting.accountingOf({ sessionId: "", result: "", cost: 1, numTurns: 2, usage, runMs: 55, durationMs: 9_999 }, "m"))
      .toEqual({ cost: 1, numTurns: 2, unpricedTurns: undefined, usage, durationMs: 55, model: "m" });
  });

  it("leaves both out when the result has none, and never takes the engine's own duration for the gateway's", () => {
    expect(accounting.accountingOf({ sessionId: "", result: "", durationMs: 9_999 }, undefined)).not.toHaveProperty("durationMs");
    expect(accounting.accountingOf({ sessionId: "", result: "" }, undefined)).not.toHaveProperty("usage");
  });
});

describe("a refused cost", () => {
  const mark = { conversation: "c1", mark: { from: 5, counted: {} }, after: 0 };

  it("records no tokens or cost either, and records them once when it is not refused", () => {
    const id = session();
    const turn = { cost: 0.5, numTurns: 1, usage: [OPUS], costMark: mark };

    expect(registry.recordTurnAccounting(id, turn, RECEIPT)).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(totals(id)).toEqual({ cost: 0.5, turns: 1 });

    // The same requests counted again, from the mark that has been replaced since: refused as a whole.
    expect(registry.recordTurnAccounting(id, turn, { receipt: false })).toBe(false);
    expect(rows()).toHaveLength(1);
    expect(totals(id)).toEqual({ cost: 0.5, turns: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM engine_spend").get()).toEqual({ n: 1 });
  });

  it("writes nothing for a refused record that is not a receipt, however much time it carries", () => {
    const id = session();
    db.prepare("INSERT INTO session_cost_marks (session_id, conversation, mark, revision, total_turns) VALUES (?, 'c1', '{}', 3, 0)").run(id);
    expect(registry.recordTurnAccounting(id, { cost: 0.5, numTurns: 1, durationMs: 10, usage: [OPUS], costMark: mark })).toBe(false);
    expect(rows()).toEqual([]);
  });

  it("still counts a refused receipt's turn and engine time, with no tokens or cost: the record that counted its requests has those", () => {
    const id = session();
    db.prepare("INSERT INTO session_cost_marks (session_id, conversation, mark, revision, total_turns) VALUES (?, 'c1', '{}', 3, 0)").run(id);
    expect(registry.recordTurnAccounting(id, { cost: 0.5, numTurns: 3, durationMs: 777, usage: [OPUS], costMark: mark }, RECEIPT)).toBe(false);
    expect(rows()).toMatchObject([{ turns: 1, duration_ms: 777, input_tokens: null, output_tokens: null, cost: null }]);
    expect(totals(id)).toEqual({ cost: 0, turns: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM engine_spend").get()).toEqual({ n: 0 });
  });
});
