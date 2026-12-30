/** A later one that stays where it is gives its earlier ones a latest end (FR-012). */

import { describe, expect, it } from "vitest"

import type { PlacerSnapshot, PlacerTodo } from "../types.js"
import { after } from "./order-fixtures.js"
import { at, block, run, snapshot, timesOf, todo } from "./fixtures.js"

const pinned = (todoId: string, from: string, to: string) => block(`k-${todoId}`, todoId, at(4, from), at(4, to), { pinned: true, source: "person" })

const movable = (todoId: string, from: string, to: string) => block(`m-${todoId}`, todoId, at(4, from), at(4, to))

/** L is held at noon, and E, which it comes after, stands behind it. */
function behind(e: Partial<PlacerTodo> = {}, later: ReturnType<typeof block> = pinned("L", "12:00", "13:00")): PlacerSnapshot {
  return snapshot({ todos: [todo("E", e), todo("L")], blocks: [later, movable("E", "14:00", "15:00")], orders: [after("L", "E")] })
}

describe("in front of what stays put", () => {
  it("moves an earlier one in front of a later one placed by hand", () => {
    const { result, plan } = run(behind())
    expect(timesOf(plan, "E")).toEqual(["4 09:00-10:00"])
    expect(timesOf(plan, "L")).toEqual(["4 12:00-13:00"])
    expect(result.atRisk).toEqual([])
  })

  it("places a new earlier one there", () => {
    const input = behind()
    expect(timesOf(run({ ...input, blocks: [input.blocks[0]!] }).plan, "E")).toEqual(["4 09:00-10:00"])
  })

  it("goes in front of a later one that is not scheduled automatically", () => {
    const input = behind({}, movable("L", "12:00", "13:00"))
    const todos = input.todos.map((item) => (item.id === "L" ? { ...item, autoSchedule: false } : item))
    expect(timesOf(run({ ...input, todos }).plan, "E")).toEqual(["4 09:00-10:00"])
  })

  const NO_ROOM: [string, ReturnType<typeof block>, number, string][] = [
    ["there is no room in front", pinned("L", "09:00", "10:00"), 60, "15:00"],
    ["only some of its work fits in front", pinned("L", "10:00", "11:00"), 120, "16:00"],
  ]

  it.each(NO_ROOM)("moves neither when %s, on the first repair and on the second", (_, later, estimateMin, end) => {
    const first = run({ ...behind({ estimateMin }, later), blocks: [later, movable("E", "14:00", end)] })
    expect(first.result).toMatchObject({ adds: [], moves: [], removes: [] })
    expect(run(first.plan).result).toMatchObject({ adds: [], moves: [], removes: [] })
    expect(first.result.atRisk).toEqual([{ kind: "out_of_order", todoId: "L", blockId: "k-L", earlier: "E" }])
  })

  it("moves a whole chain in front, each less the work of the ones between", () => {
    const input = snapshot({
      todos: [todo("A"), todo("B"), todo("C")],
      blocks: [pinned("C", "12:00", "13:00"), movable("A", "14:00", "15:00"), movable("B", "15:00", "16:00")],
      orders: [after("B", "A"), after("C", "B")],
    })
    const { plan, result } = run(input)
    expect([timesOf(plan, "A"), timesOf(plan, "B")]).toEqual([["4 09:00-10:00"], ["4 10:00-11:00"]])
    expect(result.atRisk).toEqual([])
  })

  it("is quick where every Todo of a phase waits for every one of the phase before", () => {
    const phases = Array.from({ length: 20 }, (_, phase) => [`p${phase}a`, `p${phase}b`])
    const orders = phases.slice(1).flatMap((phase, i) => phase.flatMap((later) => phases[i]!.map((earlier) => after(later, earlier))))
    const input = snapshot({ todos: phases.flat().map((id) => todo(id, { estimateMin: 30 })), orders })
    const started = performance.now()
    run(input)
    // Walking every path through them takes seconds.
    expect(performance.now() - started).toBeLessThan(2000)
  })

  const PARTS = { members: ["S1", "S2"] }

  /** A parent's two sub-Todos, both behind a later one placed by hand. */
  function parts(s2: Partial<PlacerTodo> = {}, held = pinned("L", "10:00", "11:00")): PlacerSnapshot {
    const todos = [todo("S1"), todo("S2", { estimateMin: 120, ...s2 }), todo("L")]
    return snapshot({ todos, blocks: [held, movable("S1", "13:00", "14:00"), movable("S2", "14:00", "16:00")], orders: [after("L", "P", PARTS)] })
  }

  it.each([
    ["there is room for one of them only", {}],
    ["one of them is not the placer's to move", { autoSchedule: false }],
  ])("moves no sub-Todo of an earlier parent when %s", (_, s2) => {
    const first = run(parts(s2))
    expect(first.result).toMatchObject({ adds: [], moves: [], removes: [] })
  })

  it("moves them both when both fit", () => {
    const { plan } = run(parts({}, pinned("L", "12:00", "13:00")))
    expect([timesOf(plan, "S1"), timesOf(plan, "S2")]).toEqual([["4 09:00-10:00"], ["4 10:00-12:00"]])
  })

  it("leaves the room a sub-Todo was tried in to others, once the other sub-Todo does not fit", () => {
    const todos = [todo("S1", { estimateMin: 90, priority: 3 }), todo("S2", { estimateMin: 180 }), todo("U"), todo("L"), todo("M")]
    const blocks = [
      block("m-S1", "S1", at(4, "13:00"), at(4, "14:30")),
      block("m-S2", "S2", at(5, "09:00"), at(5, "12:00")),
      block("m-U", "U", at(5, "13:00"), at(5, "14:00")),
      pinned("L", "11:00", "12:00"),
      pinned("M", "12:00", "13:00"),
    ]
    const { plan } = run(snapshot({ todos, blocks, orders: [after("L", "P", PARTS), after("M", "U")] }))
    expect(timesOf(plan, "U")).toEqual(["4 09:00-10:00"])
  })

  it("pulls no sub-Todo off its preferred time when the other does not fit in front", () => {
    const todos = [todo("S1", { preferred: { time: "14:00", flexMin: 60 } }), todo("S2", { estimateMin: 180 }), todo("L", { fixed: { start: at(4, "12:00"), durationMin: 60 } })]
    const { plan } = run(snapshot({ todos, orders: [after("L", "P", { ...PARTS, must: false })] }))
    expect(timesOf(plan, "S1")).toEqual(["4 14:00-15:00"])
  })

  it("goes in front of the start of a day that has no Todo yet", () => {
    const input = snapshot({
      todos: [todo("E")],
      blocks: [movable("E", "14:00", "15:00")],
      orders: [after("day", "E", { laterStart: at(4, "12:00") })],
    })
    expect(timesOf(run(input).plan, "E")).toEqual(["4 09:00-10:00"])
  })

  it("places a flexible daily repeat before one fixed at 12:00, though it prefers the afternoon", () => {
    const e = todo("E", { preferred: { time: "14:00", flexMin: 60 }, periodStart: "2027-01-04", periodEnd: at(5, "00:00") })
    const l = todo("L", { fixed: { start: at(4, "12:00"), durationMin: 60 } })
    const { plan } = run(snapshot({ todos: [e, l], orders: [after("L", "E", { must: false })] }))
    expect(timesOf(plan, "L")).toEqual(["4 12:00-13:00"])
    expect(timesOf(plan, "E")).toEqual(["4 11:00-12:00"])
  })
})
