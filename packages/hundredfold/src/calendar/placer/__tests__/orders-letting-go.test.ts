/** What a repair lets go to keep an order: only what is broken, and in as few placements as it can (research R3). */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlacerBlock, PlacerOrder, PlacerSnapshot, PlacerTodo } from "../types.js"
import { after, roundsOf } from "./order-fixtures.js"
import { applied, at, block, meeting, MONDAY_8AM, run, schedule, snapshot, timesOf, todo } from "./fixtures.js"

const pinned = (todoId: string, from: string, to: string) => block(`k-${todoId}`, todoId, at(4, from), at(4, to), { pinned: true, source: "person" })

const ids = (count: number) => Array.from({ length: count }, (_, i) => `t${String(i).padStart(2, "0")}`)

const chainOf = (names: readonly string[], parts: Partial<PlacerOrder> = {}) => names.slice(1).map((later, i) => after(later, names[i]!, parts))

/** A chain planned back to back, each half an hour, from 09:00 on the Monday. */
function chained(count: number, parts: Partial<PlacerOrder> = {}): PlacerSnapshot {
  const names = ids(count)
  const input = snapshot({ todos: names.map((id) => todo(id, { estimateMin: 30 })), orders: chainOf(names, parts) })
  return run(input).plan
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
    it.each([true, false])("is placed twice, not once for each link (must: %s)", (must) => {
      const input = moved(chained(20, { must }))
      expect(roundsOf(input)).toBe(2)
      expect(kept(input)).toEqual([])
    })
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
