import { describe, expect, it } from "vitest";
import { OpencodeTurn } from "../opencode-turn.js";
import { V2RunLines, type V2Event } from "../opencode-v2-events.js";
import { recordedTurnFromMessages } from "../opencode-v2-run-cost.js";
import { summaryReport } from "../opencode-server-compaction.js";
import { compactionReport } from "../opencode-v2-compaction.js";
import { usageFromStepTokens } from "../opencode-protocol.js";

/**
 * The tokens an opencode turn reports are of the steps its cost is of, by kind: opencode's `input` leaves out what the
 * cache served or took, so the kinds do not overlap, and its thinking tokens (`reasoning`) are output.
 */

const SES = "ses_usage0001";
const finished = { code: 0, terminationReason: null, stderr: "" } as const;

const stepFinish = (cost: number, tokens: object, reason = "stop") =>
  JSON.stringify({ type: "step_finish", sessionID: SES, part: { type: "step-finish", reason, cost, tokens } });
const text = (value: string) => JSON.stringify({ type: "text", sessionID: SES, part: { type: "text", text: value, time: { end: 1 } } });

const STEP_ONE = { input: 1_000, output: 40, reasoning: 10, cache: { read: 4_000, write: 300 } };
const STEP_TWO = { input: 50, output: 20, reasoning: 0, cache: { read: 5_000, write: 0 } };

describe("usageFromStepTokens", () => {
  it("is each kind as opencode counted it, with the thinking added to the output", () => {
    expect(usageFromStepTokens(STEP_ONE)).toEqual({ inputTokens: 1_000, outputTokens: 50, cacheReadTokens: 4_000, cacheWriteTokens: 300 });
  });

  it("is nothing for what is not a tokens block, and zeros for one that lacks a kind", () => {
    expect(usageFromStepTokens(undefined)).toBeUndefined();
    expect(usageFromStepTokens("12")).toBeUndefined();
    expect(usageFromStepTokens({ input: 5 })).toEqual({ inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });
});

describe("an opencode 1.x turn's events", () => {
  function turnOf(...lines: string[]) {
    const turn = new OpencodeTurn("");
    for (const line of lines) turn.readLine(line, null);
    return turn.result(finished);
  }

  it("add up the tokens of every step the cost adds up, so the two cover the same steps", () => {
    const result = turnOf(stepFinish(0.5, STEP_ONE, "tool-calls"), stepFinish(0.25, STEP_TWO), text("done"));
    expect(result.cost).toBeCloseTo(0.75, 12);
    expect(result.numTurns).toBe(2);
    expect(result.usage).toEqual([{ inputTokens: 1_050, outputTokens: 70, cacheReadTokens: 9_000, cacheWriteTokens: 300 }]);
  });

  it("report the tokens of a free model, which has no cost", () => {
    const result = turnOf(stepFinish(0, STEP_TWO), text("done"));
    expect(result).not.toHaveProperty("cost");
    expect(result.usage).toEqual([{ inputTokens: 50, outputTokens: 20, cacheReadTokens: 5_000, cacheWriteTokens: 0 }]);
  });

  it("report none for a turn whose steps carried no tokens", () => {
    expect(turnOf(stepFinish(0.1, undefined as never), text("done"))).not.toHaveProperty("usage");
    expect(turnOf(text("never finished a step"))).not.toHaveProperty("usage");
  });

  it("keep the tokens of the steps that finished on a turn that then failed", () => {
    const turn = new OpencodeTurn("");
    turn.readLine(stepFinish(0.1, STEP_ONE, "tool-calls"), null);
    const result = turn.result({ code: 1, terminationReason: "stopped by the operator", stderr: "" });
    expect(result.error).toBeDefined();
    expect(result.usage).toEqual([expect.objectContaining({ inputTokens: 1_000, outputTokens: 50 })]);
  });
});

describe("an opencode 2.x server turn's events", () => {
  const ev = (type: string, data: Record<string, unknown>): V2Event => ({ type, created: 1_700_000_000_000, data: { sessionID: SES, assistantMessageID: "msg_1", ...data } });

  it("carry each step's tokens through the translated step_finish", () => {
    const lines = new V2RunLines(SES);
    const turn = new OpencodeTurn("");
    for (const event of [
      ev("session.step.ended", { finish: "tool-calls", cost: 0.5, tokens: STEP_ONE }),
      ev("session.text.ended", { ordinal: 0, text: "done" }),
      ev("session.step.ended", { finish: "stop", cost: 0.25, tokens: STEP_TWO }),
    ]) {
      for (const line of lines.linesFor(event)) turn.readLine(line, null);
    }
    const result = turn.result(finished);
    expect(result.cost).toBeCloseTo(0.75, 12);
    expect(result.usage).toEqual([{ inputTokens: 1_050, outputTokens: 70, cacheReadTokens: 9_000, cacheWriteTokens: 300 }]);
  });
});

describe("an opencode 2.x `run` turn's recorded messages", () => {
  const message = (id: string, cost: number | undefined, tokens?: object, type = "assistant") => ({ id, type, ...(cost === undefined ? {} : { cost }), ...(tokens ? { tokens } : {}) });
  const listing = (...messages: object[]) => JSON.stringify({ data: messages, cursor: {} });

  it("give the cost and the tokens of the messages from the turn's first, and stop there", () => {
    const out = listing(message("msg_3", 0.003, STEP_TWO), message("msg_2", 0.002, STEP_ONE), message("msg_1", 0.5, STEP_ONE));
    const recorded = recordedTurnFromMessages(out, "msg_2")!;
    expect(recorded.cost).toBeCloseTo(0.005, 12);
    expect(recorded.usage).toEqual([{ inputTokens: 1_050, outputTokens: 70, cacheReadTokens: 9_000, cacheWriteTokens: 300 }]);
  });

  it("have no tokens when none of the messages carries any, and skip what is not an assistant message", () => {
    const out = listing(message("msg_3", 0.003, STEP_TWO, "user"), message("msg_2", 0.002));
    expect(recordedTurnFromMessages(out, "msg_2")).toEqual({ cost: 0.002 });
  });

  it("replace the events' tokens along with their cost, which are partial together", () => {
    const turn = new OpencodeTurn("");
    turn.readLine(stepFinish(0.004, STEP_ONE, "tool-calls"), null);
    turn.adoptRecordedCost({ cost: 0.007, usage: [{ inputTokens: 1_050, outputTokens: 70, cacheReadTokens: 9_000, cacheWriteTokens: 300 }] });
    const result = turn.result(finished);
    expect(result.cost).toBeCloseTo(0.007, 12);
    expect(result.usage).toEqual([{ inputTokens: 1_050, outputTokens: 70, cacheReadTokens: 9_000, cacheWriteTokens: 300 }]);
  });

  it("leave a turn with none recorded without usage rather than with the events' part of it", () => {
    const turn = new OpencodeTurn("");
    turn.readLine(stepFinish(0.004, STEP_ONE, "tool-calls"), null);
    turn.adoptRecordedCost({ cost: 0.007 });
    expect(turn.result(finished)).not.toHaveProperty("usage");
  });
});

describe("an opencode compaction's usage", () => {
  it("on 1.x is the summary message's tokens, as its cost is", () => {
    const messages = [
      { info: { role: "assistant", tokens: STEP_TWO, cost: 0.1 }, parts: [] },
      { info: { role: "assistant", summary: true, tokens: STEP_ONE, cost: 0.2 }, parts: [{ type: "text", text: "the summary" }] },
    ];
    const report = summaryReport(messages);
    expect(report.cost).toBe(0.2);
    expect(report.usage).toEqual([{ inputTokens: 1_000, outputTokens: 50, cacheReadTokens: 4_000, cacheWriteTokens: 300 }]);
  });

  it("on 2.x is the compaction item's tokens, as its cost is", () => {
    const newestFirst = [
      { id: "item", type: "compaction", cost: 0.2, tokens: STEP_ONE },
      { id: "reply", type: "assistant", tokens: STEP_TWO, cost: 0.1 },
    ];
    const report = compactionReport(newestFirst, "item");
    expect(report.cost).toBe(0.2);
    expect(report.usage).toEqual([{ inputTokens: 1_000, outputTokens: 50, cacheReadTokens: 4_000, cacheWriteTokens: 300 }]);
  });

  it("has no usage when the summary recorded none", () => {
    expect(summaryReport([{ info: { role: "assistant", summary: true, cost: 0.2 }, parts: [] }])).not.toHaveProperty("usage");
    expect(compactionReport([{ id: "item", type: "compaction", cost: 0.2 }], "item")).not.toHaveProperty("usage");
  });
});
