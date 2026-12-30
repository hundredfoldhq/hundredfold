import { describe, expect, it } from "vitest";
import { admit, AGED_AFTER_MS, queueOrder, UNSEEN_AFTER_MS, type Holder, type Waiter } from "../admission.js";

const NOW = 1_000_000_000;

function waiter(id: string, seq: number, changes: Partial<Waiter> = {}): Waiter {
  return { id, seq, session: id, callerAlive: true, seenAt: NOW, askedAt: NOW - 1000, asked: 4, ...changes };
}

const holds = (session: string | null, cpus: number): Holder => ({ session, cpus });
const ids = (rows: Waiter[]) => rows.map((row) => row.id);

describe("who is next", () => {
  it("is the one that asked first", () => {
    expect(ids(queueOrder([waiter("b", 2), waiter("a", 1)], [], NOW))).toEqual(["a", "b"]);
  });

  it("passes over a waiting row with no live caller, or not seen for ten seconds", () => {
    const rows = [
      waiter("dead", 1, { callerAlive: false }),
      waiter("silent", 2, { seenAt: NOW - UNSEEN_AFTER_MS - 1 }),
      waiter("just", 3, { seenAt: NOW - UNSEEN_AFTER_MS }),
    ];
    expect(ids(queueOrder(rows, [], NOW))).toEqual(["just"]);
  });

  it("puts a session with nothing running before one that has a grant", () => {
    const rows = [waiter("busy", 1), waiter("idle", 2)];
    expect(ids(queueOrder(rows, [holds("busy", 4)], NOW))).toEqual(["idle", "busy"]);
  });

  it("counts each of a person's requests as a session of its own", () => {
    const rows = [waiter("first", 1, { session: null }), waiter("second", 2)];
    expect(ids(queueOrder(rows, [holds(null, 4)], NOW))).toEqual(["first", "second"]);
  });

  it("makes a row that has waited ten minutes next, whatever its session has running", () => {
    const rows = [waiter("idle", 1), waiter("old-busy", 2, { askedAt: NOW - AGED_AFTER_MS })];
    expect(ids(queueOrder(rows, [holds("old-busy", 4)], NOW))).toEqual(["old-busy", "idle"]);
    expect(ids(queueOrder(rows, [holds("old-busy", 4)], NOW - 1))).toEqual(["idle", "old-busy"]);
  });
});

describe("what it starts with", () => {
  const start = (asked: number, used: number, budget = 8) =>
    admit([waiter("a", 1, { asked })], used ? [holds("x", used)] : [], budget, NOW);

  it("is what it asked for, or what is free if that is at least half", () => {
    expect(start(4, 0)).toEqual({ id: "a", cpus: 4 });
    expect(start(4, 6)).toEqual({ id: "a", cpus: 2 });
    expect(start(4, 7)).toBeNull();
    expect(start(3, 7)).toBeNull();
    expect(start(3, 6)).toEqual({ id: "a", cpus: 2 });
  });

  it("needs one CPU free at the least", () => {
    expect(start(1, 8)).toBeNull();
    expect(start(1, 7)).toEqual({ id: "a", cpus: 1 });
  });

  it("cuts a request larger than the budget to the budget", () => {
    expect(start(64, 0)).toEqual({ id: "a", cpus: 8 });
    expect(start(64, 4)).toEqual({ id: "a", cpus: 4 });
    expect(start(64, 5)).toBeNull();
  });

  it("starts anything where there is no budget", () => {
    expect(admit([waiter("a", 1, { asked: 1 })], [holds("x", 1), holds("y", 1)], Infinity, NOW)).toEqual({ id: "a", cpus: 1 });
  });

  it("never lets a smaller request overtake the next in line", () => {
    const rows = [waiter("large", 1, { asked: 8 }), waiter("small", 2, { asked: 1 })];
    expect(admit(rows, [holds("x", 6)], 8, NOW)).toBeNull();
  });
});
