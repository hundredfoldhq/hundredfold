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
