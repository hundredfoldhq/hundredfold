import { describe, expect, it } from "vitest";
import { applyTurnCost, turnSpend } from "../claude-turn-cost.js";
import type { EngineResult } from "../../shared/types.js";

/** A turn's cost takes in its sub-agents' requests, each in one turn only, and is unknown when they could not be read. */

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const MINUTE = 60_000;

/** One entry of a request that costs a dollar per million input tokens of Haiku 4.5. */
const entry = (id: string, at: number, inputMillions = 1, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { id, model: "claude-haiku-4-5", usage: { input_tokens: inputMillions * 1_000_000, output_tokens: 0, ...extra } } });
const jsonl = (...entries: string[]) => entries.join("\n") + "\n";
const read = (main: string, subagents = "", clockOffsetMs = 0) => ({ main, subagents, clockOffsetMs });
const window = (from: number, until: number, subagentsFrom = from) => ({ from, until, subagentsFrom });
const result = (over: Partial<EngineResult> = {}): EngineResult => ({ sessionId: "s", result: "done", numTurns: 1, ...over });

describe("turnSpend", () => {
  it("adds the sub-agents' requests to the turn's own", () => {
    const spent = turnSpend(read(jsonl(entry("m1", T0)), jsonl(entry("a1", T0 + 1), entry("a1", T0 + 2), entry("a2", T0 + 3))), "haiku", window(T0, T0 + MINUTE));
    expect(spent.own).toEqual({ cost: 1, turns: 1, unpricedTurns: 0 });
    expect(spent.all).toEqual({ cost: 3, turns: 3, unpricedTurns: 0 });
  });

  it("puts every request of a sub-agent that outlives its turn in exactly one turn", () => {
    const main = jsonl(entry("m1", T0), entry("m2", T0 + 10 * MINUTE));
    // Two in the first turn, one between the turns, one in the second; a2 goes on writing after the first has ended.
    const agent = jsonl(entry("a1", T0 + 1), entry("a2", T0 + MINUTE - 1), entry("a2", T0 + MINUTE + 1), entry("a3", T0 + 5 * MINUTE), entry("a4", T0 + 10 * MINUTE + 1));
    const first = turnSpend(read(main.split("\n")[0]!, agent), "haiku", window(T0, T0 + MINUTE));
    const second = turnSpend(read(main, agent), "haiku", window(T0 + 10 * MINUTE, T0 + 11 * MINUTE, T0 + MINUTE));
    expect([first.all.turns, second.all.turns]).toEqual([3, 3]);
  });

  it("counts a request once when a forked sub-agent's transcript opens with a copy of it, whichever copy is fuller", () => {
    const launch = (output: number) => entry("m1", T0, 0, { output_tokens: output });
    const full = { cost: 5, turns: 1, unpricedTurns: 0 };
    expect(turnSpend(read(jsonl(launch(1_000_000)), jsonl(launch(6))), "haiku", window(T0, T0 + MINUTE)).all).toEqual(full);
    expect(turnSpend(read(jsonl(launch(6)), jsonl(launch(1_000_000))), "haiku", window(T0, T0 + MINUTE)).all).toEqual(full);
  });

  it("places a remote host's entries by that host's clock", () => {
    const ahead = 3 * MINUTE;
    const main = jsonl(entry("earlier", T0 - MINUTE + ahead), entry("m1", T0 + 1 + ahead));
    expect(turnSpend(read(main, "", ahead), "haiku", window(T0, T0 + MINUTE)).all.turns).toBe(1);
  });
});

describe("applyTurnCost", () => {
  it("records a failed read as cost unknown, whatever the result said before", () => {
    const stopped = result({ error: "Interrupted: stopped", numTurns: undefined, cost: 0.2 });
    expect(applyTurnCost(stopped, "unreadable", "haiku", window(T0, T0 + MINUTE))).toBe(true);
    expect(stopped.cost).toBeUndefined();
    expect(stopped.unpricedTurns).toBe(1);
  });

  it("leaves a resumed turn that never started looking like one, and its background sub-agents to the next turn", () => {
    const dead = result({ error: "No conversation found", numTurns: 0 });
    const between = read(jsonl(entry("m0", T0 - 10 * MINUTE)), jsonl(entry("a1", T0 - MINUTE)));
    expect(applyTurnCost(dead, between, "haiku", window(T0, T0 + MINUTE, T0 - 5 * MINUTE))).toBe(false);
    expect(dead.cost).toBeUndefined();
    expect(dead.numTurns).toBe(0);
  });
});
