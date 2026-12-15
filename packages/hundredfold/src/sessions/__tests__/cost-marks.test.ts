import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";

/** A cost and the mark that says what it covers are written together, and a mark that fell behind is not used. */

createTestHome("hundredfold-cost-marks-");
let registry: typeof import("../registry.js");
let marks: typeof import("../cost-marks.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
let id: string;

beforeAll(async () => {
  registry = await import("../registry.js");
  marks = await import("../cost-marks.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);

beforeEach(() => {
  id = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` }).id;
});

const mark = (from: number) => ({ from, counted: { m1: 10 } });
const update = (from: number, after: number, conversation = "c1") => ({ conversation, mark: mark(from), after });
const marked = (conversation = "c1") => marks.readCostMark(db, id, conversation);
const total = () => registry.getSessionSpend([id]);

describe("session cost marks", () => {
  it("has none for a session never counted, then the one its last cost came with", () => {
    expect(marked()).toBeUndefined();
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: update(1, 0) });
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 3, costMark: update(2, 1) });
    expect(marked()).toEqual({ mark: mark(2), revision: 2 });
  });

  it("keeps one for each conversation, through costs of another and costs that name none", () => {
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: update(1, 0) });
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 4, costMark: update(5, 0, "c2") });
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 4 });
    registry.recordTurnAccounting(id, {});
    expect(marked()).toEqual({ mark: mark(1), revision: 1 });
    expect(marked("c2")).toEqual({ mark: mark(5), revision: 1 });
  });

  it("refuses a cost counted from a mark that has been replaced since", () => {
    expect(registry.recordTurnAccounting(id, { cost: 1, costMark: update(1, 0) })).toBe(true);
    expect(registry.recordTurnAccounting(id, { cost: 1, costMark: update(1, 0) })).toBe(false);
    expect(total()).toBe(1);
    expect(marked()?.revision).toBe(1);
  });

  it("is dropped when turns were recorded without it, so that they are not counted twice", () => {
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: update(1, 0) });
    db.prepare("UPDATE sessions SET total_turns = total_turns + 1 WHERE id = ?").run(id); // what an older gateway does
    expect(marked()).toBeUndefined();
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 1 });
    expect(marked()).toBeUndefined();
    expect(registry.recordTurnAccounting(id, { cost: 1, numTurns: 1, costMark: update(9, 0) })).toBe(true);
    expect(marked()).toEqual({ mark: mark(9), revision: 2 });
  });

  it("is kept from the result of a turn that settles", async () => {
    const { settleTurn } = await import("../turn/completion.js");
    const { accountingOf } = await import("../turn/accounting.js");
    const result = { sessionId: "c1", result: "done", cost: 2, numTurns: 1, costMark: update(3, 0) };
    await settleTurn({ sessionId: id, attemptToken: "none", outcome: "succeeded", result: "done", accounting: accountingOf(result, "opus"), surface: {} as never });
    expect(total()).toBe(2);
    expect(marked()).toEqual({ mark: mark(3), revision: 1 });
  });

  it("goes with its session, and is never written for one that is gone", () => {
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM session_cost_marks WHERE session_id = ?").get(id) as { n: number }).n;
    registry.recordTurnAccounting(id, { cost: 1, costMark: update(1, 0) });
    expect(count()).toBe(1);
    registry.deleteSession(id);
    expect(count()).toBe(0);
    registry.recordTurnAccounting(id, { cost: 1, costMark: update(1, 0) });
    expect(count()).toBe(0);
  });

  it("charges spend found after the session moved to the engine that made it", () => {
    registry.recordTurnAccounting(id, { cost: 1 });
    registry.recordTurnAccounting(id, { cost: 2, engine: "codex" });
    expect(db.prepare("SELECT engine, cost FROM engine_spend WHERE session_id = ? ORDER BY id").all(id)).toEqual([{ engine: "claude", cost: 1 }, { engine: "codex", cost: 2 }]);
  });
});
