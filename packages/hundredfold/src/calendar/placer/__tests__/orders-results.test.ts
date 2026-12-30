/** What a placement says about orders, and which of them a set of blocks breaks. */

import { describe, expect, it } from "vitest"

import { brokenOrders } from "../after.js"
import { buildCalendar } from "../free.js"
import { place } from "../place.js"
import type { PlacerBlock, PlacerSnapshot } from "../types.js"
import { toMin } from "../../time.js"
import { after } from "./order-fixtures.js"
import { at, block, MONDAY_8AM, snapshot, soft, todo } from "./fixtures.js"

const pinned = (id: string, todoId: string, from: string, to: string, day = 4) => block(id, todoId, at(day, from), at(day, to), { pinned: true, source: "person" })

describe("results", () => {
  const waiting = snapshot({ todos: [todo("E", { autoSchedule: false }), todo("L")], orders: [after("L", "E")] })

  it("says what work with no time waits for, and lists no fault for it", () => {
    const result = place(waiting, MONDAY_8AM, "repair")
    expect(result.unplaced).toEqual([{ todoId: "L", min: 60, why: "waiting_for_order", waitsFor: ["E"] }])
    expect(result.atRisk).toEqual([])
  })

  it("lists each order that is not kept once, on its later one", () => {
    const input = snapshot({
      todos: [todo("A"), todo("B"), todo("L", { estimateMin: 120 })],
      blocks: [pinned("l1", "L", "09:00", "10:00"), pinned("l2", "L", "10:00", "11:00"), pinned("a", "A", "14:00", "15:00"), pinned("b", "B", "16:00", "17:00")],
      orders: [after("L", "A"), after("L", "B", { must: false })],
    })
    expect(place(input, MONDAY_8AM, "repair").atRisk).toEqual([
      { kind: "out_of_order", todoId: "L", blockId: "l1", earlier: "A" },
      { kind: "out_of_order", todoId: "L", blockId: "l1", earlier: "B" },
    ])
  })

  it("says a deadline is at risk because of an order", () => {
    const input = snapshot({
      todos: [todo("E"), todo("L", { deadline: soft(at(4, "14:00")) })],
      blocks: [pinned("e", "E", "09:00", "14:00")],
      orders: [after("L", "E")],
    })
    const { why } = place(input, MONDAY_8AM, "repair").deadlines[0]!
    expect(why).toMatchObject({ order: true, freeMin: 0, text: "Needs 1h before Mon 4 Jan 14:00, 0m free; it comes after another Todo" })
  })

  it("says nothing of an order where one is not why", () => {
    const input = snapshot({ todos: [todo("L", { deadline: soft(at(4, "09:30")) })], orders: [] })
    expect(place(input, MONDAY_8AM, "repair").deadlines[0]!.why).not.toHaveProperty("order")
  })
})

describe("which orders a set of blocks breaks", () => {
  const input: PlacerSnapshot = snapshot({ todos: [todo("E"), todo("L")], orders: [after("L", "E")] })
  const calendar = buildCalendar(input, toMin(MONDAY_8AM))
  const planned = (...blocks: PlacerBlock[]) => blocks.map((one) => ({ ...one, start: toMin(one.start), end: toMin(one.end), reason: null }))
  const hour = (id: string, todoId: string, from: string, to: string) => block(id, todoId, at(4, from), at(4, to))

  it("finds none in a calendar that keeps them", () => {
    expect(brokenOrders(calendar, planned(hour("e", "E", "09:00", "10:00"), hour("l", "L", "10:00", "11:00")))).toEqual([])
  })

  it("names the later one's first block that starts too soon", () => {
    const blocks = planned(hour("l", "L", "09:00", "10:00"), hour("e", "E", "11:00", "12:00"))
    expect(brokenOrders(calendar, blocks)).toEqual([{ later: "L", earlier: "E", blockId: "l" }])
  })

  it("finds none when both ends are moved together", () => {
    expect(brokenOrders(calendar, planned(hour("e", "E", "14:00", "15:00"), hour("l", "L", "15:00", "16:00")))).toEqual([])
  })

  it("counts what another calendar holds by hand, once", () => {
    const held = { ...input, elsewhere: [hour("e", "E", "11:00", "12:00")] }
    const blocks = planned(hour("l", "L", "09:00", "10:00"), hour("e", "E", "11:00", "12:00"))
    const there = buildCalendar(held, toMin(MONDAY_8AM))
    expect(brokenOrders(there, blocks)).toHaveLength(1)
    expect(brokenOrders(there, blocks.slice(0, 1))).toHaveLength(1)
  })

  it("is empty on a calendar with no orders", () => {
    const none = buildCalendar({ ...input, orders: undefined }, toMin(MONDAY_8AM))
    expect(brokenOrders(none, planned(hour("l", "L", "09:00", "10:00")))).toEqual([])
  })
})
