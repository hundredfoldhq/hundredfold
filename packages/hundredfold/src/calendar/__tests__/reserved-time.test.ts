import { describe, expect, it } from "vitest";
import { at, block, busy, MONDAY_8AM, run, snapshot, timesOf, todo } from "../placer/__tests__/fixtures.js";
import type { PlacerSnapshot } from "../placer/types.js";
import type { ProposedChange } from "../runs/store.js";
import { checkChanges } from "../runs/validate.js";

/**
 * Time held for the next occurrence of a repeat with a fixed time (call C65): other work is not planned there, so that
 * when its Todo is made it takes the time and nothing else moves. Nothing is placed, kept or moved for it by itself.
 */

const reserved = [{ start: at(4, "10:00"), end: at(4, "11:00") }];

/** A two-hour Todo: with 10:00 to 11:00 held it is cut into the hour before and the hour after. */
const wanting = (parts: Partial<PlacerSnapshot> = {}): PlacerSnapshot =>
  snapshot({ todos: [todo("a", { estimateMin: 120, minChunkMin: 60 })], ...parts });

describe("a reserved time", () => {
  it("is kept free: work is planned around it, and no block is made for it", () => {
    const free = run(wanting());
    expect(timesOf(free.plan, "a")).toEqual(["4 09:00-11:00"]);
    const held = run(wanting({ reserved }));
    expect(timesOf(held.plan, "a")).toEqual(["4 09:00-10:00", "4 11:00-12:00"]);
    expect(held.result.adds.every((add) => add.todoId === "a")).toBe(true);
    expect(held.result.atRisk).toEqual(held.result.atRisk.filter((item) => item.kind !== "conflict"));
  });

  it("makes a block planned there before it was held move away, and says why", () => {
    const input = wanting({ reserved, blocks: [block("b1", "a", at(4, "10:00"), at(4, "11:00")), block("b0", "a", at(4, "09:00"), at(4, "10:00"))] });
    const { result, plan } = run(input);
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "4 11:00-12:00"]);
    expect(result.moves).toEqual([expect.objectContaining({ blockId: "b1", reason: expect.stringContaining("reserved") })]);
  });

  it("never moves what a person or a meeting holds: a pinned block, a fixed time or a meeting is where it was", () => {
    const pinned = snapshot({
      reserved,
      todos: [todo("p", { estimateMin: 60 }), todo("f", { autoSchedule: false, fixed: { start: at(4, "10:30"), durationMin: 30 } })],
      blocks: [block("pin", "p", at(4, "10:00"), at(4, "11:00"), { pinned: true, source: "person" }), block("fx", "f", at(4, "10:30"), at(4, "11:00"), { source: "fixed", pinned: true })],
      busy: [busy("m", at(4, "11:00"), at(4, "11:30"))],
    });
    const { result } = run(pinned);
    expect(result.moves).toEqual([]);
    expect(result.removes).toEqual([]);
    expect(result.adds).toEqual([]);
  });

  it("is taken by the real Todo when it comes, and nothing else moves", () => {
    const before = run(wanting({ reserved }));
    // Its Todo is made: the time is no longer held, and the Todo has the fixed block there.
    const after = run({
      ...before.plan,
      reserved: undefined,
      todos: [...before.plan.todos, todo("rep", { autoSchedule: false, estimateMin: 60, fixed: { start: at(4, "10:00"), durationMin: 60 } })],
    });
    expect(after.result.moves).toEqual([]);
    expect(after.result.removes).toEqual([]);
    expect(after.result.adds).toEqual([expect.objectContaining({ todoId: "rep", start: at(4, "10:00"), end: at(4, "11:00"), source: "fixed" })]);
    expect(timesOf(after.plan, "a")).toEqual(["4 09:00-10:00", "4 11:00-12:00"]);
  });

  it("is not moved work's only loss: with no other time it is left unplaced, never put on the held time", () => {
    const input = snapshot({
      reserved: [{ start: at(4, "09:00"), end: at(4, "17:30") }, { start: at(5, "09:00"), end: at(5, "17:30") }],
      busy: [busy("off", at(6, "00:00"), at(19, "00:00"))],
      todos: [todo("a", { estimateMin: 60 })],
    });
    const { plan, result } = run(input);
    expect(timesOf(plan, "a")).toEqual([]);
    expect(result.unplaced).toEqual([expect.objectContaining({ todoId: "a" })]);
  });

  it("never keeps a Todo of its own, or of a twin repeat, from its fixed time", () => {
    const twin = snapshot({
      reserved,
      todos: [todo("a", { autoSchedule: false, estimateMin: 60, fixed: { start: at(4, "10:00"), durationMin: 60 } }), todo("b", { autoSchedule: false, estimateMin: 60, fixed: { start: at(4, "10:00"), durationMin: 60 } })],
    });
    const { result } = run(twin);
    expect(result.adds.map((add) => [add.todoId, add.start, add.source]).sort()).toEqual([["a", at(4, "10:00"), "fixed"], ["b", at(4, "10:00"), "fixed"]]);
    expect(result.moves).toEqual([]);
    expect(result.removes).toEqual([]);
  });

  it("is refused to a scheduler run, whatever it was told", () => {
    const input = snapshot({ reserved, todos: [todo("a", { estimateMin: 60 })], blocks: [block("k", "a", at(4, "13:00"), at(4, "14:00"))] });
    const verdict = (change: ProposedChange) => checkChanges({
      snapshot: input, now: Date.parse(MONDAY_8AM), changes: [change], unchanged: new Set(["k"]), readable: () => true,
    });
    const place: ProposedChange = { op: "move", todoId: "a", blockId: "k", start: at(4, "10:00"), end: at(4, "11:00"), why: "w" };
    expect(verdict(place).accepted).toEqual([]);
    expect(verdict(place).rejected).toEqual([expect.objectContaining({ reason: expect.stringContaining("reserved") })]);
    // Beside it is fine.
    expect(verdict({ ...place, start: at(4, "11:00"), end: at(4, "12:00") }).rejected).toEqual([]);
  });
});
