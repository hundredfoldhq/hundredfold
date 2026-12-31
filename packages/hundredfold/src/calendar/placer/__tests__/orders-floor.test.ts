/** The floor of a later one: data-model.md's table, one case for each cell (research R3). */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlacerOrder, PlacerSnapshot, PlacerTodo } from "../types.js"
import { toInstant } from "../../time.js"
import { after } from "./order-fixtures.js"
import { at, block, MONDAY_8AM, snapshot, todo } from "./fixtures.js"

const DUE = { at: at(6, "12:00") }

/** L's floor once the calendar is placed: an instant, "no time", or "none" for nothing to wait for. */
function floorOf(input: PlacerSnapshot, now = MONDAY_8AM): string {
  const at = placeSince(input, now, "repair", undefined).open.floors!.get("L")!
  if (at === Infinity) return "no time"
  return at === -Infinity ? "none" : toInstant(at)
}

/** E is not the placer's to place, so it stays in the state its blocks put it in. */
const earlier = (parts: Partial<PlacerTodo> = {}) => todo("E", { autoSchedule: false, ...parts })

const held = (from: string, to: string, day = 4) => block("e", "E", at(day, from), at(day, to), { pinned: true, source: "person" })

/** It ended on the Friday before, with nothing done. */
const ENDED = block("old", "E", at(1, "10:00"), at(1, "11:00"))

function calendar(e: PlacerTodo, blocks: PlacerSnapshot["blocks"], order: Partial<PlacerOrder> = {}, more: Partial<PlacerSnapshot> = {}): PlacerSnapshot {
  return snapshot({ todos: [e, todo("L")], blocks, orders: [after("L", "E", order)], ...more })
}

interface Cell {
  state: string
  todo: PlacerTodo
  blocks: PlacerSnapshot["blocks"]
  order?: Partial<PlacerOrder>
  /** With a due date still to come, and with none. */
  must: [string, string]
  comes: [string, string]
}

const END = at(4, "11:00")
const DUE_AT = DUE.at

const CELLS: Cell[] = [
  { state: "fully planned", todo: earlier(), blocks: [held("10:00", "11:00")], must: [END, END], comes: [END, END] },
  { state: "no work left and not done", todo: earlier({ progressMin: 60 }), blocks: [], must: [DUE_AT, "no time"], comes: ["none", "none"] },
  { state: "never planned", todo: earlier(), blocks: [], must: [DUE_AT, "no time"], comes: ["none", "none"] },
  { state: "partly planned", todo: earlier({ estimateMin: 120 }), blocks: [held("10:00", "11:00")], must: [DUE_AT, "no time"], comes: [END, END] },
  { state: "missed, in a pair", todo: earlier(), blocks: [ENDED], order: { pair: true }, must: ["no time", "no time"], comes: ["none", "none"] },
  { state: "missed otherwise", todo: earlier(), blocks: [ENDED], must: [DUE_AT, "no time"], comes: [DUE_AT, "no time"] },
]

describe("the floor of a later one", () => {
  it.each(CELLS)("when the earlier one is $state", ({ todo: e, blocks, order, must, comes }) => {
    const floor = (parts: Partial<PlacerOrder>) => floorOf(calendar(e, blocks, { ...order, ...parts }))
    expect([floor({ due: DUE }), floor({})]).toEqual(must)
    expect([floor({ must: false, due: DUE }), floor({ must: false })]).toEqual(comes)
  })

  it("takes the later of the due date and the last planned time of a partly planned one", () => {
    const e = earlier({ estimateMin: 120 })
    expect(floorOf(calendar(e, [held("10:00", "11:00", 7)], { due: DUE }))).toBe(at(7, "11:00"))
  })

  it("takes a whole day's due date as the end of that day", () => {
    expect(floorOf(calendar(earlier(), [], { due: { date: "2027-01-06" } }))).toBe(at(7, "00:00"))
  })

  it("gives up the time after a due date once it passes with the earlier one still open", () => {
    const input = calendar(earlier(), [], { due: DUE })
    const planned = placeSince(input, MONDAY_8AM, "repair", undefined)
    expect(planned.adds).toHaveLength(1)
    const kept = { ...input, blocks: [block("l", "L", planned.adds[0]!.start, planned.adds[0]!.end)] }
    const passed = placeSince(kept, at(6, "12:00"), "repair", undefined)
    expect(passed.open.floors!.get("L")).toBe(Infinity)
    expect(passed.unplaced).toEqual([{ todoId: "L", min: 60, why: "waiting_for_order", waitsFor: ["E"] }])
  })

  it("holds the latest of several orders", () => {
    const input = snapshot({
      todos: [todo("A", { autoSchedule: false }), todo("B", { autoSchedule: false }), todo("L")],
      blocks: [block("a", "A", at(5, "10:00"), at(5, "11:00")), block("b", "B", at(4, "10:00"), at(4, "11:00"))],
      orders: [after("L", "A"), after("L", "B")],
    })
    expect(floorOf(input)).toBe(at(5, "11:00"))
  })

  it("gives no time when any one of several orders gives none, and says which", () => {
    const input = snapshot({
      todos: [todo("A", { autoSchedule: false }), todo("B", { autoSchedule: false }), todo("L")],
      blocks: [block("a", "A", at(5, "10:00"), at(5, "11:00"))],
      orders: [after("L", "A"), after("L", "B")],
    })
    expect(placeSince(input, MONDAY_8AM, "repair", undefined).unplaced[0]).toMatchObject({ why: "waiting_for_order", waitsFor: ["B"] })
  })

  it("gives a held one no time, whatever its earlier one holds", () => {
    expect(floorOf(calendar(earlier(), [held("10:00", "11:00")], { hold: true }))).toBe("no time")
  })

  it("waits for the end of the time reserved for a day with no Todo yet", () => {
    const input = snapshot({ todos: [todo("L")], orders: [after("L", "day", { members: [], partial: true, plannedUntil: at(4, "14:00") })] })
    expect(floorOf(input)).toBe(at(4, "14:00"))
  })

  it("never takes one with work out of sight as fully planned", () => {
    expect(floorOf(calendar(earlier(), [held("10:00", "11:00")], { partial: true }))).toBe("no time")
    expect(floorOf(calendar(earlier(), [held("10:00", "11:00")], { partial: true, due: DUE }))).toBe(DUE_AT)
    const elsewhere = snapshot({ todos: [todo("L")], orders: [after("L", "E", { members: [], partial: true, due: DUE })] })
    expect(floorOf(elsewhere)).toBe(DUE_AT)
  })

  it("counts a fixed time as all of its Todo's work, and as missed once it has passed", () => {
    const fixed = (day: number) => todo("E", { estimateMin: 240, fixed: { start: at(day, "10:00"), durationMin: 60 } })
    expect(floorOf(calendar(fixed(5), []))).toBe(at(5, "11:00"))
    expect(floorOf(calendar(fixed(1), [], { pair: true }))).toBe("no time")
  })

  it("takes any block of a Todo nobody estimated or schedules as all of it", () => {
    expect(floorOf(calendar(earlier({ estimateMin: null }), [held("10:00", "10:30")]))).toBe(at(4, "10:30"))
  })

  it("counts the blocks another calendar holds by hand", () => {
    const input = calendar(earlier(), [], {}, { elsewhere: [held("15:00", "16:00")] })
    expect(floorOf(input)).toBe(at(4, "16:00"))
  })

  it("waits for each open member of the earlier one, and for none that is closed", () => {
    const input = snapshot({
      todos: [todo("S1", { autoSchedule: false }), todo("S2", { closed: true }), todo("L")],
      blocks: [block("a", "S1", at(4, "10:00"), at(4, "11:00"))],
      orders: [after("L", "P", { members: ["S1", "S2"] })],
    })
    expect(floorOf(input)).toBe(at(4, "11:00"))
  })
})
