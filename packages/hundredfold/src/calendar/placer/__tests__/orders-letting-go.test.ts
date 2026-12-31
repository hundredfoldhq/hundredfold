/** What a repair lets go to keep an order: only what is broken, and in as few placements as it can (research R3). */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlacerBlock, PlacerOrder, PlacerSnapshot, PlacerTodo } from "../types.js"
import { after, roundsOf } from "./order-fixtures.js"
import { applied, at, block, meeting, MONDAY_8AM, run, schedule, snapshot, soft, timesOf, todo } from "./fixtures.js"

const pinned = (todoId: string, from: string, to: string) => block(`k-${todoId}`, todoId, at(4, from), at(4, to), { pinned: true, source: "person" })

const ids = (count: number) => Array.from({ length: count }, (_, i) => `t${String(i).padStart(2, "0")}`)

const chainOf = (names: readonly string[], parts: Partial<PlacerOrder> = {}) => names.slice(1).map((later, i) => after(later, names[i]!, parts))

/** A chain planned back to back, each half an hour, from 09:00 on the Monday. */
function chained(count: number, parts: Partial<PlacerOrder> = {}): PlacerSnapshot {
  const names = ids(count)
  const input = snapshot({ todos: names.map((id) => todo(id, { estimateMin: 30 })), orders: chainOf(names, parts) })
  return run(input).plan
}

/** A chain of an hour each in three days that hold it and five hours of other work, so that there is no time to spare. */
function full(parts: Partial<PlacerOrder>): PlacerSnapshot {
  const names = ids(20)
  const todos = [...names.map((id) => todo(id, { priority: 3 })), ...Array.from({ length: 10 }, (_, i) => todo(`u${i}`, { estimateMin: 30 }))]
  const base = snapshot({ todos, orders: chainOf(names, parts) })
  return run({ ...base, settings: { ...base.settings, horizonDays: 3 } }).plan
}

const kept = (input: PlacerSnapshot) => placeSince(input, MONDAY_8AM, "repair", undefined).atRisk.filter((item) => item.kind === "out_of_order")

describe("letting go what is broken", () => {
  it.each([true, false])("gives a new earlier one the time its later one held (must: %s)", (must) => {
    const input = snapshot({ todos: [todo("E"), todo("L")], blocks: [block("l", "L", at(4, "09:00"), at(4, "10:00"))], orders: [after("L", "E", { must })] })
    const { plan } = run(input)
    expect([timesOf(plan, "E"), timesOf(plan, "L")]).toEqual([["4 09:00-10:00"], ["4 10:00-11:00"]])
  })

  it("places a calendar in order once, and changes nothing", () => {
    const input = chained(10)
    expect(roundsOf(input)).toBe(1)
    expect(run(input).result).toMatchObject({ adds: [], moves: [], removes: [] })
  })

  it("places once when an order is added to a finished plan", () => {
    const plan = run(snapshot({ todos: [todo("L"), todo("E")] })).plan
    const input = { ...plan, orders: [after("L", "E")] }
    expect(roundsOf(input)).toBe(1)
    expect(kept(input)).toEqual([])
  })

  it("lets a chain of 10 planned back to front go whole before the first placement", () => {
    const names = ids(10)
    const plan = run(snapshot({ todos: names.map((id) => todo(id, { estimateMin: 30 })), orders: chainOf([...names].reverse()) })).plan
    const input = { ...plan, orders: chainOf(names) }
    expect(roundsOf(input)).toBe(1)
    expect(kept(input)).toEqual([])
  })

  const MOVES: [string, (input: PlacerSnapshot) => PlacerSnapshot][] = [
    ["a meeting lands on it", (input) => ({ ...input, external: [meeting("m", at(4, "09:00"), at(4, "09:30"), { bufferAfterMin: 0 })] })],
    ["it grows", (input) => ({ ...input, todos: input.todos.map((item): PlacerTodo => (item.id === "t00" ? { ...item, estimateMin: 90 } : item)) })],
  ]

  describe.each(MOVES)("a chain of 20 planned back to back, whose first one moves as %s", (_, moved) => {
    it.each([true, false])("is placed at most three times, not once for each link (must: %s)", (must) => {
      const input = moved(chained(20, { must }))
      expect(roundsOf(input)).toBeLessThanOrEqual(3)
      expect(kept(input)).toEqual([])
    })

  })

  it.each([true, false])("is placed at most three times in a full calendar too, where those behind hold the time the next needs (must: %s)", (must) => {
    const plan = full({ must })
    const input = { ...plan, external: [meeting("m", at(4, "09:00"), at(4, "10:00"), { bufferAfterMin: 0 })] }
    expect(roundsOf(input)).toBeLessThanOrEqual(3)
    expect(kept(input)).toEqual([])
  })

  it("leaves one in a chain that has enough of a gap in front of it", () => {
    const plan = chained(10)
    const blocks = plan.blocks.map((one) => (one.todoId >= "t05" ? { ...one, start: one.start.replace("-04T", "-06T"), end: one.end.replace("-04T", "-06T") } : one))
    const input = { ...plan, blocks, external: [meeting("m", at(4, "09:00"), at(4, "09:30"), { bufferAfterMin: 0 })] }
    const moved = run(input).plan
    expect(timesOf(moved, "t04")).toEqual(["4 11:30-12:00"])
    for (const id of ids(10).slice(5)) expect(timesOf(moved, id)).toEqual(timesOf(input, id))
  })

  const NO_TIME: [string, Partial<PlacerTodo>][] = [
    ["only part of it can be planned", { estimateMin: 12_000 }],
    ["no block of it fits any day", { estimateMin: 600, noChunks: true }],
  ]

  describe.each(NO_TIME)("behind a link that gets no time as %s", (_, grown) => {
    it.each([true, false])("leaves what only comes after it where it is (must: %s)", (must) => {
      const blocks = [block("e", "E", at(4, "09:00"), at(4, "10:00")), block("b", "B", at(4, "10:00"), at(4, "11:00")), block("c", "C", at(7, "14:00"), at(7, "15:00"))]
      const todos = [todo("E", grown), todo("B"), todo("C")]
      const { plan } = run(snapshot({ todos, blocks, orders: [after("B", "E", { must }), after("C", "B", { must: false })] }))
      expect(timesOf(plan, "C")).toEqual(["7 14:00-15:00"])
    })
  })

  it.each<[string, PlacerOrder[], Partial<PlacerTodo>]>([
    ["another order holds", [after("C", "X", { hold: true })], {}],
    ["is not scheduled automatically", [], { autoSchedule: false }],
  ])("leaves what comes after a link that %s", (_, others, parts) => {
    const blocks = [block("e", "E", at(4, "09:00"), at(4, "10:00")), block("b", "B", at(4, "10:00"), at(4, "11:00")), block("d", "D", at(4, "13:00"), at(4, "14:00"))]
    const orders = [after("B", "E"), after("C", "B", { must: false }), after("D", "C", { must: false }), ...others]
    const todos = [todo("E", { estimateMin: 120 }), todo("B"), todo("C", parts), todo("D")]
    const { plan } = run(snapshot({ todos, blocks, orders }))
    expect(timesOf(plan, "D")).toEqual(["4 13:00-14:00"])
  })

  it("judges a block a re-plan keeps against where its earlier one stood, in the one placement", () => {
    const base = snapshot({ todos: [todo("E"), todo("L")], blocks: [block("l", "L", at(4, "10:00"), at(4, "11:00")), block("e", "E", at(4, "14:00"), at(4, "15:00"))], orders: [after("L", "E")] })
    // L is inside the freeze window, and the only time in front of it is taken.
    const settings = { ...base.settings, freezeWindowMin: 180 }
    const input = { ...base, settings, external: [meeting("m", at(4, "09:00"), at(4, "10:00"), { bufferAfterMin: 0 })] }
    expect(roundsOf(input, "replan")).toBe(1)
  })

  it("lets a late block move up into time that was cut as no longer wanted, whatever orders the calendar has", () => {
    const todos = [todo("E"), todo("L"), todo("X", { estimateMin: 60 }), todo("U", { deadline: soft(at(4, "11:00")) })]
    const blocks = [
      pinned("E", "10:00", "12:00"),
      block("x1", "X", at(4, "08:00"), at(4, "09:00"), { pinned: true, source: "person" }),
      block("x2", "X", at(4, "09:00"), at(4, "10:00")),
      block("u", "U", at(5, "09:00"), at(5, "10:00")),
    ]
    const { plan } = run(snapshot({ todos, blocks, orders: [after("L", "E")] }))
    expect(timesOf(plan, "U")).toEqual(["4 09:00-10:00"])
  })

  it("does not let go of an unrelated late block for time that what was let go wants again", () => {
    const blocks = [block("l", "L", at(4, "09:00"), at(4, "10:00")), pinned("E", "10:00", "11:00"), block("u", "U", at(5, "09:00"), at(5, "10:00"))]
    const todos = [todo("E"), todo("L"), todo("U", { deadline: soft(at(4, "10:00")) })]
    const first = run(snapshot({ todos, blocks, orders: [after("L", "E")] })).plan
    expect(timesOf(first, "U")).toEqual(["5 09:00-10:00"])
    // Where it does stay free, the next repair takes it.
    expect(timesOf(run(first).plan, "U")).toEqual(["4 09:00-10:00"])
  })

  it("does not let go of one for time that a block in a meeting's buffer asks for again", () => {
    const todos = [
      todo("a", { priority: 3, noChunks: true, deadline: soft(at(4, "09:30")) }),
      todo("P"),
      todo("Q"),
      todo("U", { deadline: soft(at(4, "10:00")) }),
      todo("z"),
    ]
    const blocks = [
      block("a", "a", at(4, "09:00"), at(4, "10:00")),
      pinned("P", "10:00", "17:30"),
      block("q", "Q", at(5, "10:00"), at(5, "17:30"), { pinned: true, source: "person" }),
      block("u", "U", at(5, "09:00"), at(5, "10:00")),
    ]
    const external = [meeting("m", at(4, "08:00"), at(4, "09:00"))]
    const { plan } = run(snapshot({ todos, blocks, external, orders: [after("z", "P")] }))
    expect(timesOf(plan, "U")).toEqual(["5 09:00-10:00"])
  })

  it("moves a block a person unpinned as it does any other", () => {
    const blocks = [block("l", "L", at(4, "09:00"), at(4, "10:00"), { source: "person" }), pinned("E", "10:00", "11:00")]
    const { plan } = run(snapshot({ todos: [todo("E"), todo("L")], blocks, orders: [after("L", "E")] }))
    expect(timesOf(plan, "L")).toEqual(["4 11:00-12:00"])
  })

  it("gives work with no time what a later one leaves, in the same repair", () => {
    const day = schedule("work", ["mon"], ["09:00", "12:00"])
    const todos = [todo("E"), todo("L"), todo("P"), todo("X", { priority: 3 })]
    const blocks = [block("e", "E", at(4, "09:00"), at(4, "10:00")), block("l", "L", at(4, "10:00"), at(4, "11:00")), pinned("P", "11:00", "12:00")]
    const base = snapshot({ schedules: [day], todos, blocks, orders: [after("L", "E")] })
    const settings = { ...base.settings, horizonDays: 1 }
    const input = { ...base, settings, external: [meeting("m", at(4, "09:00"), at(4, "10:00"), { bufferAfterMin: 0 })] }
    const result = placeSince(input, MONDAY_8AM, "repair", undefined)
    expect(timesOf(applied(input, result), "X")).toEqual(["4 10:00-11:00"])
    expect(result.unplaced.map((item) => item.todoId).sort()).toEqual(["E", "L"])
  })

  it("moves a block inside the freeze window", () => {
    const input = snapshot({ todos: [todo("E"), todo("L")], blocks: [block("l", "L", at(4, "09:00"), at(4, "10:00"))], orders: [after("L", "E")] })
    const { plan } = run(input, "repair", at(4, "08:30"))
    expect([timesOf(plan, "E"), timesOf(plan, "L")]).toEqual([["4 09:00-10:00"], ["4 10:00-11:00"]])
  })

  const STAYING: [string, Partial<PlacerBlock>, Partial<PlacerTodo>, string?][] = [
    ["has started", {}, {}, at(4, "09:30")],
    ["is pinned", { pinned: true }, {}],
    ["is from the external calendar", { source: "google" }, {}],
    ["is partly done", { doneMin: 15 }, {}],
    ["is at a fixed time", { source: "fixed", pinned: true }, { fixed: { start: at(4, "09:00"), durationMin: 60 } }],
    ["is not scheduled automatically", {}, { autoSchedule: false }],
  ]

  it.each(STAYING)("leaves a block that %s", (_, parts, later, now = MONDAY_8AM) => {
    const blocks = [block("l", "L", at(4, "09:00"), at(4, "10:00"), parts), pinned("E", "10:00", "11:00")]
    const { plan } = run(snapshot({ todos: [todo("E"), todo("L", later)], blocks, orders: [after("L", "E")] }), "repair", now)
    expect(timesOf(plan, "L")[0]).toBe("4 09:00-10:00")
  })
})
