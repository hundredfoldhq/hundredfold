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

describe("session cost marks", () => {
  it("has none for a session never counted, then the one its last cost came with", () => {
    expect(marks.readCostMark(db, id)).toBeUndefined();
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: mark(1) });
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 3, costMark: mark(2) });
    expect(marks.readCostMark(db, id)).toEqual(mark(2));
  });

  it("outlives a cost that says nothing of the conversation, as another engine's does", () => {
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: mark(1) });
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 4 });
    registry.recordTurnAccounting(id, {});
    expect(marks.readCostMark(db, id)).toEqual(mark(1));
  });

  it("is dropped when turns were recorded without it, so that they are not counted twice", () => {
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 2, costMark: mark(1) });
    db.prepare("UPDATE sessions SET total_turns = total_turns + 1 WHERE id = ?").run(id); // what an older gateway does
    expect(marks.readCostMark(db, id)).toBeUndefined();
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 1 });
    expect(marks.readCostMark(db, id)).toBeUndefined();
    registry.recordTurnAccounting(id, { cost: 1, numTurns: 1, costMark: mark(9) });
    expect(marks.readCostMark(db, id)).toEqual(mark(9));
  });

  it("goes with its session, and is never written for one that is gone", () => {
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM session_cost_marks WHERE session_id = ?").get(id) as { n: number }).n;
    registry.recordTurnAccounting(id, { cost: 1, costMark: mark(1) });
    expect(count()).toBe(1);
    registry.deleteSession(id);
    expect(count()).toBe(0);
    registry.recordTurnAccounting(id, { cost: 1, costMark: mark(1) });
    expect(count()).toBe(0);
  });

  it("charges spend found after the session moved to the engine that made it", () => {
    registry.recordTurnAccounting(id, { cost: 1 });
    registry.recordTurnAccounting(id, { cost: 2, engine: "codex" });
    expect(db.prepare("SELECT engine, cost FROM engine_spend WHERE session_id = ? ORDER BY id").all(id)).toEqual([{ engine: "claude", cost: 1 }, { engine: "codex", cost: 2 }]);
  });
});
