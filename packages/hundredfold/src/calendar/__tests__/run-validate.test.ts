import { describe, expect, it } from "vitest";
import { block, hard, schedule, snapshot, soft, todo, at, MONDAY_8AM, ANY, WORK } from "../placer/__tests__/fixtures.js";
import { after } from "../placer/__tests__/order-fixtures.js";
import { place } from "../placer/place.js";
import type { PlacerSnapshot, PlacerTodo } from "../placer/types.js";
import type { ProposedChange } from "../runs/store.js";
import { checkChanges } from "../runs/validate.js";
import { toInstant } from "../time.js";

/** The one check of a run's change set (FR-056): each rule, and that the placer's own proposals pass it. */

const NOW = Date.parse(MONDAY_8AM);

function check(snap: PlacerSnapshot, changes: ProposedChange[], opts: { changed?: string[]; hidden?: string[] } = {}) {
  return checkChanges({
    snapshot: snap,
    now: NOW,
    changes,
    unchanged: new Set(snap.blocks.map((item) => item.id).filter((id) => !opts.changed?.includes(id))),
    readable: (todoId) => !opts.hidden?.includes(todoId),
  });
}

const rules = (result: ReturnType<typeof check>) => result.rejected.map((item) => item.rule);

const placing = (todoId: string, day: number, from: string, to: string): ProposedChange =>
  ({ op: "place", todoId, start: at(day, from), end: at(day, to), why: "w" });
const moving = (todoId: string, blockId: string, day: number, from: string, to: string): ProposedChange =>
  ({ ...placing(todoId, day, from, to), op: "move", blockId });
const removing = (todoId: string, blockId: string): ProposedChange => ({ op: "remove", todoId, blockId, why: "w" });
const estimating = (todoId: string, estimateMin: number): ProposedChange => ({ op: "estimate", todoId, estimateMin, why: "w" });

/** One 60-minute Todo with its block on Monday at 10:00. */
const one = (parts: Partial<PlacerTodo> = {}, blockParts: Parameters<typeof block>[4] = {}) =>
  snapshot({ todos: [todo("a", parts)], blocks: [block("k", "a", at(4, "10:00"), at(4, "11:00"), blockParts)] });

describe("checkChanges", () => {
  it("accepts a move within the rules", () => {
    const result = check(one(), [moving("a", "k", 4, "14:00", "15:00")]);
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
  });

  it.each<[string, Partial<PlacerTodo>, string]>([
    ["a Todo that is not auto-scheduled", { autoSchedule: false }, "FR-020"],
    ["a closed Todo", { closed: true }, "FR-028"],
    ["a Todo with a fixed time", { fixed: { start: at(4, "10:00"), durationMin: 60 } }, "FR-022"],
  ])("refuses %s", (_what, parts, rule) => {
    expect(rules(check(one(parts), [moving("a", "k", 4, "14:00", "15:00")]))).toEqual([rule]);
  });

  it("refuses a Todo that is not there to the run's owner", () => {
    expect(rules(check(one(), [placing("zz", 4, "14:00", "15:00")]))).toEqual(["FR-020"]);
    expect(rules(check(one(), [removing("a", "k")], { hidden: ["a"] }))).toEqual(["FR-020"]);
  });

  it.each<[string, Parameters<typeof block>[4], string]>([
    ["pinned", { pinned: true, source: "person" }, "FR-022"],
    ["from the external calendar", { source: "google" }, "FR-022"],
    ["with work marked done", { doneMin: 10 }, "FR-031"],
  ])("leaves a block %s where it is", (_what, parts, rule) => {
    expect(rules(check(one({}, parts), [removing("a", "k")]))).toEqual([rule]);
  });

  it("refuses a block that changed since the run started, one that is not that Todo's, and one already started", () => {
    expect(rules(check(one(), [removing("a", "k")], { changed: ["k"] }))).toEqual(["FR-056"]);
    expect(rules(check(one(), [removing("a", "other")]))).toEqual(["FR-056"]);
    const started = snapshot({ todos: [todo("a")], blocks: [block("k", "a", at(4, "07:30"), at(4, "08:30"))] });
    expect(rules(check(started, [removing("a", "k")]))).toEqual(["FR-031"]);
  });

  it("holds the freeze window unless something now lies over the block", () => {
    const soon = (extra: Partial<PlacerSnapshot> = {}) =>
      snapshot({ todos: [todo("a")], blocks: [block("k", "a", at(4, "08:30"), at(4, "09:30"))], ...extra });
    expect(rules(check(soon(), [removing("a", "k")]))).toEqual(["FR-026"]);
    const busy = [{ id: "b", title: "x", start: at(4, "08:45"), end: at(4, "09:00"), allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null }];
    expect(rules(check(soon({ busy: busy as never }), [removing("a", "k")]))).toEqual([]);
  });

  it.each<[string, string, string, number, string]>([
    ["off the grid", "14:02", "15:00", 4, "FR-029"],
    ["ending before it starts", "15:00", "14:00", 4, "FR-029"],
    ["in the past", "07:00", "07:30", 4, "FR-031"],
    ["past the horizon", "10:00", "11:00", 25, "FR-021"],
  ])("refuses times %s", (_what, from, to, day, rule) => {
    expect(rules(check(one(), [moving("a", "k", day, from, to)]))).toEqual([rule]);
  });

  it("keeps the placer's rules for where a block may go", () => {
    const snap = snapshot({
      todos: [todo("a"), todo("b")],
      blocks: [block("k", "a", at(4, "10:00"), at(4, "11:00")), block("l", "b", at(4, "12:00"), at(4, "13:00"))],
    });
    // Over another block, and outside work hours.
    expect(check(snap, [moving("a", "k", 4, "12:30", "13:30")]).accepted).toEqual([]);
    expect(check(snap, [moving("a", "k", 4, "19:00", "20:00")]).accepted).toEqual([]);
  });

  it("never gives a Todo more time than it has left", () => {
    const result = check(one(), [placing("a", 4, "14:00", "15:00")]);
    expect(rules(result)).toEqual(["FR-056"]);
    // Taking the old block away first makes room for it.
    expect(check(one(), [removing("a", "k"), placing("a", 4, "14:00", "15:00")]).rejected).toEqual([]);
  });

  it("keeps a chunk at least the minimum unless it is the last remainder", () => {
    const snap = snapshot({ todos: [todo("a", { estimateMin: 90, minChunkMin: 60 })] });
    expect(rules(check(snap, [placing("a", 4, "10:00", "10:30")]))).toEqual(["FR-023"]);
    expect(check(snap, [placing("a", 4, "10:00", "11:00"), placing("a", 4, "14:00", "14:30")]).rejected).toEqual([]);
    const whole = snapshot({ todos: [todo("a", { estimateMin: 90, noChunks: true })] });
    expect(rules(check(whole, [placing("a", 4, "10:00", "11:00")]))).toEqual(["FR-023"]);
  });

  it("lets a no-chunks Todo take the rest in one block beside one that has started", () => {
    const snap = snapshot({
      todos: [todo("a", { estimateMin: 120, noChunks: true })],
      blocks: [block("k", "a", at(4, "07:30"), at(4, "08:30"))],
    });
    expect(check(snap, [placing("a", 4, "14:00", "15:00")]).rejected).toEqual([]);
    expect(rules(check(snap, [placing("a", 4, "14:00", "14:30")]))).toEqual(["FR-023"]);
    expect(rules(check(snap, [placing("a", 4, "14:00", "14:30"), placing("a", 4, "16:00", "16:30")]))).toEqual(["FR-023", "FR-023"]);
  });

  it("measures the time left against an estimate accepted beside it", () => {
    const snap = one({ estimateKind: "suggested" });
    const result = check(snap, [estimating("a", 120), placing("a", 4, "14:00", "15:00")]);
    expect(result.rejected).toEqual([]);
  });

  it.each([0, 1.5, 2_000_000])("refuses an estimate of %d", (value) => {
    expect(rules(check(one({ estimateKind: "suggested" }), [estimating("a", value)]))).toEqual(["FR-013"]);
  });

  it("never writes over an estimate a person confirmed", () => {
    expect(rules(check(one(), [estimating("a", 90)]))).toEqual(["FR-013"]);
  });

  it("takes a block once and an estimate once", () => {
    const result = check(one(), [removing("a", "k"), moving("a", "k", 4, "14:00", "15:00")]);
    expect(rules(result)).toEqual(["FR-056"]);
    expect(result.accepted).toEqual([removing("a", "k")]);
  });

  it("checks the rest again when one move is refused and its block stays", () => {
    const snap = snapshot({
      todos: [todo("a"), todo("b")],
      blocks: [block("k", "a", at(4, "10:00"), at(4, "11:00")), block("l", "b", at(4, "12:00"), at(4, "13:00"))],
    });
    // b cannot move (outside hours), so a cannot take its place.
    const result = check(snap, [moving("a", "k", 4, "12:00", "13:00"), moving("b", "l", 4, "19:00", "20:00")]);
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(2);
  });
});

function seeded(seed: number) {
  let state = seed;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { int, chance: (p: number) => next() < p, pick: <T>(items: readonly T[]) => items[int(0, items.length - 1)]! };
}

/** A working week or two of auto-scheduled work, some of it already placed where repair might have left it. */
function randomCalendar(seed: number): PlacerSnapshot {
  const random = seeded(seed);
  const when = () => toInstant(NOW / 60_000 + random.int(0, 9) * 1440 + random.int(1, 9) * 60 + random.int(0, 11) * 5);
  const todos = Array.from({ length: random.int(1, 14) }, (_, i) => todo(`t${i}`, {
    priority: random.int(0, 3),
    estimateMin: random.int(1, 40) * 10,
    progressMin: random.chance(0.15) ? random.int(1, 6) * 5 : 0,
    minChunkMin: random.pick([null, 15, 60]),
    noChunks: random.chance(0.15),
    dailyCapMin: random.chance(0.15) ? random.pick([60, 120]) : null,
    scheduleId: random.chance(0.2) ? "any" : null,
    deadline: random.chance(0.5) ? (random.chance(0.5) ? hard(when()) : soft(when())) : null,
  }));
  const empty = snapshot({
    todos,
    schedules: [WORK, ANY, schedule("short", ["mon", "wed"], ["09:00", "12:00"])],
    busy: [],
  });
  // What repair placed, before anything the run does: then some Todos grow, so there is work to rearrange.
  const first = place(empty, MONDAY_8AM, "repair");
  const blocks = first.adds.map((add, i) => block(`k${i}`, add.todoId, add.start, add.end));
  const grown = todos.map((item) => (random.chance(0.4) ? { ...item, priority: 3, estimateMin: item.estimateMin! + 60 } : item));
  // And meetings turn up, some of them over work already placed.
  const meetings = Array.from({ length: random.int(0, 4) }, (_, i) => {
    const day = random.int(4, 8);
    const hour = random.int(9, 15);
    return {
      id: `m${i}`, title: "m", start: at(day, `${String(hour).padStart(2, "0")}:00`), end: at(day, `${String(hour + 2).padStart(2, "0")}:00`),
      allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null,
    };
  });
  return { ...empty, busy: meetings, todos: grown, blocks };
}

describe("the placer's replan proposal", () => {
  it("is wholly accepted by the check, over many calendars", () => {
    const refused: string[] = [];
    let changes = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const snap = randomCalendar(seed);
      const { adds, moves, removes } = place(snap, MONDAY_8AM, "replan");
      const proposed: ProposedChange[] = [
        ...removes.map((item) => removing(item.todoId, item.blockId)),
        ...moves.map((item): ProposedChange => ({ op: "move", todoId: item.todoId, blockId: item.blockId, start: item.start, end: item.end, why: "w" })),
        ...adds.map((item): ProposedChange => ({ op: "place", todoId: item.todoId, start: item.start, end: item.end, why: "w" })),
      ];
      changes += proposed.length;
      for (const item of check(snap, proposed).rejected) {
        refused.push(`seed ${seed}: ${item.change.op} ${item.change.todoId} ${item.change.start} ${item.rule} ${item.reason}`);
      }
    }
    expect(refused).toEqual([]);
    expect(changes).toBeGreaterThan(300);
  });
});

describe("checkChanges with orders (specs/024-calendar-order, FR-014)", () => {
  /** E on Monday 10:00 and L at 14:00, both an hour, and L comes after E. */
  const ordered = (parts: Parameters<typeof after>[2] = {}) => snapshot({
    todos: [todo("e"), todo("l")],
    blocks: [block("ke", "e", at(4, "10:00"), at(4, "11:00")), block("kl", "l", at(4, "14:00"), at(4, "15:00"))],
    orders: [after("l", "e", parts)],
  });
  const refusedOf = (result: ReturnType<typeof check>) => result.rejected.map(({ change, rule }) => `${change.op} ${change.todoId} ${rule}`);
  /** The same, where nobody has confirmed E's estimate, so a run may change it. */
  const guessed = () => {
    const { todos, ...rest } = ordered();
    return { ...rest, todos: todos.map((item) => ({ ...item, estimateKind: "default" as const })) };
  };

  it("refuses the later one moved before the earlier one ends", () => {
    expect(refusedOf(check(ordered(), [moving("l", "kl", 4, "09:00", "10:00")]))).toEqual(["move l FR-014"]);
  });

  it("refuses the earlier one moved past the later one, and takes a move that keeps them in order", () => {
    expect(refusedOf(check(ordered(), [moving("e", "ke", 4, "16:00", "17:00")]))).toEqual(["move e FR-014"]);
    expect(check(ordered(), [moving("e", "ke", 4, "12:00", "13:00")]).rejected).toEqual([]);
  });

  it("takes both ends moved in one run", () => {
    const result = check(ordered(), [moving("e", "ke", 4, "15:00", "16:00"), moving("l", "kl", 4, "16:30", "17:30")]);
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(2);
  });

  it("refuses taking the time of an earlier one that the later one must come after", () => {
    expect(refusedOf(check(ordered({ must: true }), [removing("e", "ke")]))).toEqual(["remove e FR-014"]);
    expect(check(ordered({ must: false }), [removing("e", "ke")]).rejected).toEqual([]);
  });

  it("takes a longer estimate for an earlier one alone, though it then no longer has all its time", () => {
    const result = check(guessed(), [estimating("e", 120)]);
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
  });

  it("still refuses the move that breaks the order beside a longer estimate, and the move rather than the estimate", () => {
    expect(refusedOf(check(guessed(), [moving("e", "ke", 4, "16:00", "17:00"), estimating("e", 120)]))).toEqual(["move e FR-014"]);
    expect(check(guessed(), [estimating("e", 120), moving("e", "ke", 4, "10:30", "11:30")]).rejected).toEqual([]);
  });

  it("takes a shorter estimate for an earlier one with the block it no longer needs, and refuses to take the one it does", () => {
    const { blocks, ...rest } = guessed();
    const spare = { ...rest, todos: rest.todos.map((item) => (item.id === "e" ? { ...item, estimateMin: 120 } : item)),
      blocks: [...blocks, block("ke2", "e", at(4, "12:00"), at(4, "13:00"))], orders: [after("l", "e", { must: true })] };
    expect(refusedOf(check(spare, [removing("e", "ke2")]))).toEqual(["remove e FR-014"]);
    const result = check(spare, [estimating("e", 60), removing("e", "ke2")]);
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(2);
    expect(refusedOf(check(spare, [estimating("e", 60), removing("e", "ke2"), removing("e", "ke")]))).toEqual(["remove e FR-014"]);
  });

  it("refuses any time for a later one that is held", () => {
    const held = snapshot({ todos: [todo("e"), todo("l")], orders: [after("l", "e", { hold: true, members: [] })] });
    expect(refusedOf(check(held, [placing("l", 4, "14:00", "15:00")]))).toEqual(["place l FR-014"]);
  });

  it("leaves alone an order that was not kept before the run", () => {
    const broken = snapshot({
      todos: [todo("e"), todo("l"), todo("x")],
      blocks: [block("ke", "e", at(4, "14:00"), at(4, "15:00")), block("kl", "l", at(4, "10:00"), at(4, "11:00"), { pinned: true, source: "person" })],
      orders: [after("l", "e")],
    });
    expect(check(broken, [placing("x", 4, "12:00", "13:00")]).rejected).toEqual([]);
  });

  it("accepts what the placer itself proposes with the orders", () => {
    const snap = snapshot({ todos: [todo("e"), todo("l"), todo("x")], orders: [after("l", "e"), after("x", "l")] });
    const proposed = place(snap, MONDAY_8AM, "replan");
    const changes = proposed.adds.map((add) => ({ op: "place" as const, todoId: add.todoId, start: add.start, end: add.end, why: "w" }));
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(check(snap, changes).rejected).toEqual([]);
  });
});
