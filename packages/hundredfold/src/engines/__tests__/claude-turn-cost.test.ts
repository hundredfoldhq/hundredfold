import { describe, expect, it } from "vitest";
import { applyTurnCost, betweenTurnsCost, turnSpend, type SpendWindow } from "../claude-turn-cost.js";
import { isDeadSessionError, wasCharged } from "../../shared/rateLimit.js";
import type { CostMark } from "../../shared/cost-mark.js";
import type { EngineResult } from "../../shared/types.js";

/** Every request a session's transcripts hold is counted in exactly one cost, or is part of one that is unknown. */

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
const MINUTE = 60_000;

/** One entry of a request that costs a dollar per million input tokens of Haiku 4.5. */
const entry = (id: string, at: number, inputMillions = 1, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), requestId: `req-${id}`, message: { id, model: "claude-haiku-4-5", usage: { input_tokens: inputMillions * 1_000_000, output_tokens: 0, ...extra } } });
const boundary = (at: number) => JSON.stringify({ type: "system", subtype: "compact_boundary", timestamp: new Date(at).toISOString() });
/** A request logged apart from the conversation: what was sent, its prompt, and what came back. */
const call = (id: string, at: number, came: object | null = { requestId: `req-${id}`, usage: { input_tokens: 1_000_000, output_tokens: 0 } }) => {
  const line = (uuid: string, parentUuid: string | null, rest: object) => JSON.stringify({ uuid, parentUuid, timestamp: new Date(at).toISOString(), ...rest });
  return [
    line(`${id}-1`, null, { type: "attachment", attachment: { source: "compact", sent: { model: "claude-haiku-4-5" } } }),
    line(`${id}-2`, `${id}-1`, { type: "user" }),
    ...(came ? [line(`${id}-3`, `${id}-2`, { type: "attachment", attachment: { source: "compact", came } })] : []),
  ].join("\n");
};
const jsonl = (...entries: string[]) => entries.join("\n") + "\n";
const read = (main: string, subagents = "", calls = "", clockOffsetMs = 0) => ({ main, subagents, calls, clockOffsetMs });
/** A window in the one conversation these tests have; `mark` is what is counted already. */
const from = (turnFrom: number, mark?: CostMark, rest: Partial<SpendWindow> = {}): SpendWindow => ({ turnFrom, conversation: "c", ...(mark ? { stored: { mark, revision: 4 } } : {}), ...rest });
const result = (over: Partial<EngineResult> = {}): EngineResult => ({ sessionId: "s", result: "done", numTurns: 1, ...over });

describe("turnSpend", () => {
  it("adds the sub-agents' requests to the turn's own", () => {
    const spent = turnSpend(read(jsonl(entry("m1", T0)), jsonl(entry("a1", T0 + 1), entry("a1", T0 + 2), entry("a2", T0 + 3))), "haiku", from(T0));
    expect(spent.own).toEqual({ cost: 1, turns: 1, unpricedTurns: 0 });
    expect(spent.all).toEqual({ cost: 3, turns: 3, unpricedTurns: 0 });
  });

  it("leaves what was there before the session's first counted turn out", () => {
    const spent = turnSpend(read(jsonl(entry("m0", T0 - MINUTE), entry("m1", T0)), jsonl(entry("a0", T0 - 1))), "haiku", from(T0));
    expect(spent.all.turns).toBe(1);
  });

  it("starts from work seen before the first counted turn, when there was some", () => {
    const main = read(jsonl(entry("old", T0 - 9 * MINUTE), entry("typed", T0 - MINUTE), entry("m1", T0)));
    const spent = turnSpend(main, "haiku", from(T0, undefined, { since: T0 - 2 * MINUTE }));
    expect(spent).toMatchObject({ own: { turns: 1 }, all: { turns: 2 } });
  });

  it("counts every request once, whenever the transcripts are read and however late an entry reaches them", () => {
    const main = [entry("m1", T0), entry("m2", T0 + 2 * MINUTE), entry("m3", T0 + 3 * MINUTE), entry("m4", T0 + 20 * MINUTE)];
    const agent = [entry("a1", T0 + 1), entry("a2", T0 + MINUTE - 1), entry("a3", T0 + 4 * MINUTE)];
    let mark: CostMark | undefined;
    const costs: Array<number | undefined> = [];
    // The second read finds a2, which is older than m2 and was not on disk when m2 was counted.
    for (const [own, sub] of [[2, 1], [3, 2], [3, 3], [4, 3], [4, 3]] as const) {
      const spent = turnSpend(read(jsonl(...main.slice(0, own)), jsonl(...agent.slice(0, sub))), "haiku", from(T0, mark));
      mark = JSON.parse(JSON.stringify(spent.mark)) as CostMark;
      costs.push(spent.all.cost);
    }
    expect(costs).toEqual([3, 2, 1, 1, undefined]);
    // Only what could still change is remembered.
    expect(mark).toEqual({ from: T0 + 15 * MINUTE, counted: { m4: 0 } });
  });

  it("adds only the rest of an answer that was still being written when it was counted", () => {
    const part = read(jsonl(entry("m1", T0, 1, { output_tokens: 200_000 })));
    const whole = read(jsonl(entry("m1", T0, 1, { output_tokens: 200_000 }), entry("m1", T0 + 1, 1, { output_tokens: 1_000_000 })));
    const first = turnSpend(part, "haiku", from(T0));
    const second = turnSpend(whole, "haiku", from(T0, first.mark));
    expect(first.all).toEqual({ cost: 2, turns: 1, unpricedTurns: 0 });
    expect(second.all).toEqual({ cost: 4, turns: 0, unpricedTurns: 0 });
  });

  it("counts a request once when a forked sub-agent's transcript opens with a copy of it, whichever copy is fuller", () => {
    const launch = (output: number) => entry("m1", T0, 0, { output_tokens: output });
    const full = { cost: 5, turns: 1, unpricedTurns: 0 };
    expect(turnSpend(read(jsonl(launch(1_000_000)), jsonl(launch(6))), "haiku", from(T0)).all).toEqual(full);
    expect(turnSpend(read(jsonl(launch(6)), jsonl(launch(1_000_000))), "haiku", from(T0)).all).toEqual(full);
  });

  it("places a remote host's entries by that host's clock", () => {
    const ahead = 3 * MINUTE;
    const main = jsonl(entry("earlier", T0 - MINUTE + ahead), entry("m1", T0 + 1 + ahead));
    expect(turnSpend(read(main, "", "", ahead), "haiku", from(T0)).all.turns).toBe(1);
  });

  describe("a compaction", () => {
    it("costs its summary request, which only the request log has", () => {
      const spent = turnSpend(read(jsonl(entry("m1", T0), boundary(T0 + 3)), "", jsonl(call("c1", T0 + 2))), "haiku", from(T0));
      expect(spent.all).toEqual({ cost: 2, turns: 2, unpricedTurns: 0 });
      expect(turnSpend(read(jsonl(entry("m1", T0), boundary(T0 + 3)), "", jsonl(call("c1", T0 + 2))), "haiku", from(T0, spent.mark)).all.turns).toBe(0);
    });

    it("is cost unknown, once, when the log has no such request or not what it used", () => {
      const unknown = { turns: 1, unpricedTurns: 1 };
      const compacted = jsonl(boundary(T0 - 1), boundary(T0 + 3));
      const cases = [read(compacted), read(compacted, "", jsonl(call("c1", T0 + 2, {}))), read(compacted, "", jsonl(call("c0", T0 - MINUTE)))];
      for (const transcripts of cases) {
        const spent = turnSpend(transcripts, "haiku", from(T0));
        expect(spent.all).toEqual(unknown);
        expect(turnSpend(transcripts, "haiku", from(T0, spent.mark)).all).toEqual({ turns: 0, unpricedTurns: 0 });
      }
    });

    it("stays unknown when what it used is logged after all", () => {
      const first = turnSpend(read("", "", jsonl(call("c1", T0, {}))), "haiku", from(T0));
      const second = turnSpend(read("", "", jsonl(call("c1", T0))), "haiku", from(T0, first.mark));
      expect(second.all).toEqual({ turns: 0, unpricedTurns: 0 });
      expect(second.mark).toEqual(first.mark);
    });

    it("leaves a summary still being written for later, and counts it as unknown once its process has gone", () => {
      const main = jsonl(entry("m1", T0), entry("m2", T0 + 20 * MINUTE));
      const writing = read(main, "", jsonl(call("c1", T0 + 1, null)));
      const first = turnSpend(writing, "haiku", from(T0));
      expect(first).toMatchObject({ own: { turns: 2 }, all: { turns: 2, unpricedTurns: 0 }, inFlight: true });
      expect(turnSpend(read(main, "", jsonl(call("c1", T0 + 1))), "haiku", from(T0, first.mark))).toMatchObject({ all: { cost: 1, turns: 1 }, inFlight: false });
      const gone = turnSpend(writing, "haiku", from(T0, first.mark, { ended: true }));
      expect(gone).toMatchObject({ all: { turns: 1, unpricedTurns: 1 }, inFlight: false });
      expect(turnSpend(writing, "haiku", from(T0, gone.mark)).inFlight).toBe(false);
    });

    it("is not counted from the log when a transcript has the same request", () => {
      expect(turnSpend(read(jsonl(entry("m1", T0)), "", jsonl(call("m1", T0))), "haiku", from(T0)).all.turns).toBe(1);
    });
  });
});

describe("applyTurnCost", () => {
  it("records a failed read as cost unknown, whatever the result said before, and counts none of it later", () => {
    const stopped = result({ error: "Interrupted: stopped", numTurns: undefined, cost: 0.2 });
    applyTurnCost(stopped, "unreadable", "haiku", from(T0));
    expect(stopped.cost).toBeUndefined();
    expect(stopped.unpricedTurns).toBe(1);
    expect(stopped.costMark).toMatchObject({ conversation: "c", after: 0, mark: { gatewayClock: true, counted: {} } });
    expect(stopped.costMark!.mark.from).toBeGreaterThan(T0);
  });

  it.each([-3, 3])("counts on from a failed read by the host's clock, %i minutes off", (minutes) => {
    const offset = minutes * MINUTE;
    const failed = result();
    applyTurnCost(failed, "unreadable", "haiku", from(Date.now() - 1_000), true);
    const at = failed.costMark!.mark.from;
    const ran = result();
    const main = jsonl(entry("in the failed turn", at - 500 + offset), entry("m1", at + MINUTE + offset));
    applyTurnCost(ran, read(main, "", "", offset), "haiku", from(at + MINUTE - 1, failed.costMark!.mark), true);
    expect(ran).toMatchObject({ cost: 1, numTurns: 1, unpricedTurns: 0, costMark: { after: 4 } });
    expect(ran.costMark!.mark.gatewayClock).toBeUndefined();
  });

  it("says what the turn itself cost, apart from what came before it", () => {
    const silent = result({ result: "" });
    const transcripts = read(jsonl(entry("typed", T0 - MINUTE)));
    applyTurnCost(silent, transcripts, "haiku", from(T0, undefined, { since: T0 - 2 * MINUTE }));
    expect(silent).toMatchObject({ cost: 1, ownCost: 0 });
    expect(wasCharged(silent)).toBe(false);
    expect(wasCharged({ cost: 1 })).toBe(true);
  });

  it("leaves a resumed turn that never started looking like one, and what was spent between turns uncounted", () => {
    const dead = result({ error: "No conversation found", numTurns: 0 });
    const between = read(jsonl(entry("m0", T0 - MINUTE)), jsonl(entry("a1", T0 - MINUTE)));
    applyTurnCost(dead, between, "haiku", from(T0, { from: T0 - 5 * MINUTE, counted: {} }));
    expect(dead).toEqual(result({ error: "No conversation found", numTurns: 0 }));
  });

  it("adds what was spent between turns to a turn that ran", () => {
    const ran = result();
    const transcripts = read(jsonl(entry("m0", T0 - 2 * MINUTE), entry("follow-up", T0 - MINUTE), entry("m1", T0 + 1)));
    applyTurnCost(ran, transcripts, "haiku", from(T0, { from: T0 - 3 * MINUTE, counted: { m0: 0 } }), true);
    expect(ran).toMatchObject({ cost: 2, numTurns: 2, unpricedTurns: 0 });
  });

  it("does not take a turn for one whose requests never reached the disk when they were counted while it ran", () => {
    const ran = result();
    applyTurnCost(ran, read(jsonl(entry("m1", T0 + 1), entry("m2", T0 + 2))), "haiku", from(T0, { from: T0 - MINUTE, counted: { m1: 0 } }), true);
    expect(ran).toMatchObject({ cost: 1, unpricedTurns: 0 });

    const mark = { from: T0 - MINUTE, counted: { m1: 0, m2: 0 } };
    for (const error of [undefined, "Interrupted: stopped"]) {
      const taken = result({ error });
      applyTurnCost(taken, read(jsonl(entry("m1", T0 + 1), entry("m2", T0 + 2))), "haiku", from(T0, mark), !error);
      expect(taken).toMatchObject({ cost: 0, numTurns: 0, unpricedTurns: 0, costMark: { mark: { counted: mark.counted } } });
      expect(isDeadSessionError(taken)).toBe(false);
    }
  });
});

describe("betweenTurnsCost", () => {
  it("is nothing when nothing was spent, and unknown when the transcripts could not be read", () => {
    expect(betweenTurnsCost("missing", "haiku", from(T0)).cost).toBeUndefined();
    expect(betweenTurnsCost(read(jsonl(entry("m0", T0 - 1))), "haiku", from(T0)).cost).toBeUndefined();
    expect(betweenTurnsCost("unreadable", "haiku", from(T0)).cost).toMatchObject({ numTurns: 1, unpricedTurns: 1 });
  });
});
