import { describe, expect, it } from "vitest";
import { applyTurnCost, betweenTurnsCost, turnSpend, type SpendWindow } from "../claude-turn-cost.js";
import type { CostMark } from "../../shared/cost-mark.js";
import type { EngineResult, TurnTokenUsage } from "../../shared/types.js";

/**
 * The tokens a Claude turn reports are those of exactly the requests its cost is of, by kind and with none counted
 * twice: whole the first time a request is counted, and only the output it has gained after that.
 */

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const MINUTE = 60_000;

interface Tokens {
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  write1h?: number;
}

/** One entry of a request, the way Claude Code writes its usage. `write` is every cache write, `write1h` those kept an hour. */
const entry = (id: string, at: number, tokens: Tokens, model = "claude-haiku-4-5") =>
  JSON.stringify({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    requestId: `req-${id}`,
    message: {
      id,
      model,
      usage: {
        input_tokens: tokens.input ?? 0,
        output_tokens: tokens.output ?? 0,
        cache_read_input_tokens: tokens.read ?? 0,
        cache_creation_input_tokens: tokens.write ?? 0,
        ...(tokens.write1h === undefined ? {} : { cache_creation: { ephemeral_1h_input_tokens: tokens.write1h } }),
      },
    },
  });
const boundary = (at: number) => JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: new Date(at).toISOString() });
/** A request logged apart from the conversation: what was sent, its prompt, and what came back. */
const call = (id: string, at: number, usage: object) => {
  const line = (uuid: string, parentUuid: string | null, rest: object) => JSON.stringify({ uuid, parentUuid, timestamp: new Date(at).toISOString(), ...rest });
  return [
    line(`${id}-1`, null, { type: "attachment", attachment: { source: "compact", sent: { model: "claude-haiku-4-5" } } }),
    line(`${id}-2`, `${id}-1`, { type: "user" }),
    line(`${id}-3`, `${id}-2`, { type: "attachment", attachment: { source: "compact", came: { requestId: `req-${id}`, usage } } }),
  ].join("\n");
};
const jsonl = (...entries: string[]) => entries.join("\n") + "\n";
const read = (main: string, subagents = "", calls = "", clockOffsetMs = 0) => ({ main, subagents, calls, clockOffsetMs });
const from = (turnFrom: number, mark?: CostMark, rest: Partial<SpendWindow> = {}): SpendWindow => ({ turnFrom, conversation: "c", ...(mark ? { stored: { mark, revision: 4 } } : {}), ...rest });
const result = (over: Partial<EngineResult> = {}): EngineResult => ({ sessionId: "s", result: "done", numTurns: 1, ...over });
const byModel = (usage: TurnTokenUsage[] | undefined) => Object.fromEntries((usage ?? []).map((u) => [u.model, u]));

describe("a Claude turn's usage", () => {
  it("is the tokens of every request by kind, with a five-minute and an hour cache write as one kind", () => {
    const main = jsonl(
      entry("m1", T0, { input: 10, output: 5, read: 1_000, write: 300, write1h: 100 }),
      entry("m2", T0 + 1, { input: 20, output: 7, read: 2_000, write: 50, write1h: 0 }),
    );
    const { allUsage, all } = turnSpend(read(main), "haiku", from(T0));
    expect(allUsage).toEqual([{
      model: "claude-haiku-4-5", inputTokens: 30, outputTokens: 12, cacheReadTokens: 3_000, cacheWriteTokens: 350, cost: all.cost,
    }]);
  });

  it("has one entry for each model, the sub-agents' and the compaction's requests included, and their costs make the turn's", () => {
    const main = jsonl(entry("m1", T0, { input: 100, output: 10 }, "claude-opus-5-5"), boundary(T0 + 3));
    const agents = jsonl(entry("a1", T0 + 1, { input: 40, output: 4, read: 400 }), entry("a2", T0 + 2, { input: 60, output: 6 }, "claude-opus-5-5"));
    const calls = jsonl(call("c1", T0 + 2, { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 70 }));
    const spent = turnSpend(read(main, agents, calls), "opus", from(T0));
    const models = byModel(spent.allUsage);
    expect(models["claude-opus-5-5"]).toMatchObject({ inputTokens: 160, outputTokens: 16, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(models["claude-haiku-4-5"]).toMatchObject({ inputTokens: 47, outputTokens: 7, cacheReadTokens: 470, cacheWriteTokens: 0 });
    expect(spent.allUsage).toHaveLength(2);
    expect(spent.all.turns).toBe(4);
    const entryCosts = spent.allUsage!.reduce((sum, u) => sum + u.cost!, 0);
    expect(entryCosts).toBeCloseTo(spent.all.cost!, 12);
    expect(models["claude-haiku-4-5"]!.cost).toBeGreaterThan(0);
  });

  it("covers the turn's own requests apart from the others, as `own` does", () => {
    const main = jsonl(entry("m1", T0, { input: 100 }));
    const agents = jsonl(entry("a1", T0 + 1, { input: 9 }));
    const spent = turnSpend(read(main, agents), "haiku", from(T0));
    expect(spent.ownUsage).toEqual([expect.objectContaining({ inputTokens: 100 })]);
    expect(spent.allUsage).toEqual([expect.objectContaining({ inputTokens: 109 })]);
  });

  it("counts a request once when a forked sub-agent's transcript opens with a copy of it, whichever copy is fuller", () => {
    const launch = (output: number) => entry("m1", T0, { input: 500, output });
    for (const [main, agents] of [[launch(900), launch(6)], [launch(6), launch(900)]]) {
      const { allUsage } = turnSpend(read(jsonl(main), jsonl(agents)), "haiku", from(T0));
      expect(allUsage).toEqual([expect.objectContaining({ inputTokens: 500, outputTokens: 900 })]);
    }
  });

  it("leaves out a request that is not recorded with its usage, as the cost is unknown for it", () => {
    const main = jsonl(entry("m1", T0, { input: 100, output: 1 }), boundary(T0 + 3));
    // The compaction has no request logged: its cost is unknown, and no tokens are made up for it.
    const spent = turnSpend(read(main), "haiku", from(T0));
    expect(spent.all.unpricedTurns).toBe(1);
    expect(spent.allUsage).toEqual([expect.objectContaining({ inputTokens: 100, outputTokens: 1 })]);
  });

  it("leaves out the notices Claude Code writes for itself, which have no tokens", () => {
    const main = jsonl(entry("m1", T0, { input: 3 }), entry("n1", T0 + 1, {}, "<synthetic>"));
    expect(turnSpend(read(main), "haiku", from(T0)).allUsage).toEqual([expect.objectContaining({ model: "claude-haiku-4-5", inputTokens: 3 })]);
    expect(turnSpend(read(jsonl(entry("n1", T0 + 1, {}, "<synthetic>"))), "haiku", from(T0)).allUsage).toBeUndefined();
  });

  it("has the tokens of a model whose price is not known, with no cost for it", () => {
    const main = jsonl(entry("m1", T0, { input: 8, output: 2 }, "claude-haiku-4-5"), entry("m2", T0 + 1, { input: 5, output: 1 }, "claude-nova-9"));
    const spent = turnSpend(read(main), "haiku", from(T0));
    const models = byModel(spent.allUsage);
    expect(models["claude-nova-9"]).toMatchObject({ inputTokens: 5, outputTokens: 1 });
    expect(models["claude-nova-9"]).not.toHaveProperty("cost");
    expect(spent.all.unpricedTurns).toBe(1);
    expect(models["claude-haiku-4-5"]!.cost).toBe(spent.all.cost);
  });

  describe("a request counted while it was still being answered", () => {
    const part = read(jsonl(entry("m1", T0, { input: 1_000, read: 5_000, write: 200, output: 20 })));
    const whole = read(jsonl(entry("m1", T0, { input: 1_000, read: 5_000, write: 200, output: 20 }), entry("m1", T0 + 1, { input: 1_000, read: 5_000, write: 200, output: 150 })));

    it("adds, the second time, only the output tokens not counted yet, and no input or cache tokens", () => {
      const first = turnSpend(part, "haiku", from(T0));
      const second = turnSpend(whole, "haiku", from(T0, first.mark));
      expect(first.allUsage).toEqual([expect.objectContaining({ inputTokens: 1_000, outputTokens: 20, cacheReadTokens: 5_000, cacheWriteTokens: 200 })]);
      expect(second.allUsage).toEqual([{ model: "claude-haiku-4-5", inputTokens: 0, outputTokens: 130, cacheReadTokens: 0, cacheWriteTokens: 0, cost: second.all.cost }]);
      expect(second.all.turns).toBe(0);
    });

    it("never counts a token twice over any number of reads", () => {
      let mark: CostMark | undefined;
      const sum = { input: 0, output: 0, read: 0, write: 0 };
      for (const transcript of [part, whole, whole, whole]) {
        const spent = turnSpend(transcript, "haiku", from(T0, mark));
        mark = JSON.parse(JSON.stringify(spent.mark)) as CostMark;
        for (const u of spent.allUsage ?? []) {
          sum.input += u.inputTokens;
          sum.output += u.outputTokens;
          sum.read += u.cacheReadTokens ?? 0;
          sum.write += u.cacheWriteTokens ?? 0;
        }
      }
      expect(sum).toEqual({ input: 1_000, output: 150, read: 5_000, write: 200 });
    });

    it("keeps the tokens of a request counted as unknown out of every later count", () => {
      // The compaction's request was logged with no usage the first time: its cost was counted as unknown.
      const main = jsonl(boundary(T0 + 3));
      const first = turnSpend(read(main, "", jsonl(call("c1", T0 + 2, undefined as never))), "haiku", from(T0));
      const second = turnSpend(read(main, "", jsonl(call("c1", T0 + 2, { input_tokens: 9, output_tokens: 1 }))), "haiku", from(T0, first.mark));
      expect(first.all).toEqual({ turns: 1, unpricedTurns: 1 });
      expect(first.allUsage).toBeUndefined();
      expect(second.allUsage).toBeUndefined();
      expect(second.all.cost).toBeUndefined();
    });

    it("loads a mark that predates this, since it holds nothing new", () => {
      const old: CostMark = { from: T0, counted: { m1: 20 } };
      expect(turnSpend(whole, "haiku", from(T0, old)).allUsage).toEqual([expect.objectContaining({ inputTokens: 0, outputTokens: 130 })]);
    });
  });
});

describe("applyTurnCost's usage", () => {
  const transcript = read(jsonl(entry("m1", T0, { input: 100, output: 10, read: 400 })));

  it("goes on the result beside the cost it is of", () => {
    const out = result();
    applyTurnCost(out, transcript, "haiku", from(T0), true);
    expect(out.usage).toEqual([expect.objectContaining({ inputTokens: 100, outputTokens: 10, cacheReadTokens: 400, cost: out.cost })]);
  });

  it("is of the turn's own requests when it reached no model, as its cost is", () => {
    const out = result({ error: "boom" });
    applyTurnCost(out, read(jsonl(entry("old", T0 - 5 * MINUTE, { input: 1 }), entry("m1", T0, { input: 100 }))), "haiku", from(T0));
    expect(out.usage).toEqual([expect.objectContaining({ inputTokens: 100 })]);
  });

  it("is absent when the cost is recorded as unknown", () => {
    const unreadable = result({ usage: [{ inputTokens: 1, outputTokens: 1 }] });
    applyTurnCost(unreadable, "unreadable", "haiku", from(T0));
    expect(unreadable.usage).toBeUndefined();
    expect(unreadable.cost).toBeUndefined();
    const lost = result({ usage: [{ inputTokens: 1, outputTokens: 1 }] });
    applyTurnCost(lost, read(jsonl(entry("old", T0 - 5 * MINUTE, { input: 1 }))), "haiku", from(T0), true);
    expect(lost.usage).toBeUndefined();
  });

  it("is absent for a turn that did not run, as it has nothing to count", () => {
    const out = result();
    applyTurnCost(out, read(""), "haiku", from(T0));
    expect(out.usage).toBeUndefined();
  });
});

describe("the output a request gains after it was counted", () => {
  const part = read(jsonl(entry("m1", T0, { input: 100, output: 10 }, "claude-nova-9")));
  const whole = read(jsonl(entry("m1", T0, { input: 100, output: 10 }, "claude-nova-9"), entry("m1", T0 + 1, { input: 100, output: 500 }, "claude-nova-9")));

  it("is recorded between turns on a model with no known price, as on one with a price", () => {
    const first = turnSpend(part, "haiku", from(T0));
    const { cost, inFlight } = betweenTurnsCost(whole, "haiku", from(T0, first.mark));
    expect(inFlight).toBe(false);
    expect(cost?.usage).toEqual([{ model: "claude-nova-9", inputTokens: 0, outputTokens: 490, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    expect(cost?.cost).toBeUndefined();
  });

  it("is recorded on a turn too, without a cost", () => {
    const first = turnSpend(part, "haiku", from(T0));
    const out = result();
    applyTurnCost(out, whole, "haiku", from(T0, first.mark), true);
    expect(out.usage).toEqual([expect.objectContaining({ model: "claude-nova-9", inputTokens: 0, outputTokens: 490 })]);
  });
});

describe("betweenTurnsCost's usage", () => {
  it("is the tokens of what the session spent with no turn to count it", () => {
    const { cost } = betweenTurnsCost(read(jsonl(entry("m1", T0, { input: 11, output: 2 }))), "haiku", from(T0));
    expect(cost?.usage).toEqual([expect.objectContaining({ inputTokens: 11, outputTokens: 2 })]);
  });
});
