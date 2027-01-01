/** An order never moves a later one from a repeat out of its period while that runs. */

import { describe, expect, it } from "vitest"

import { placeSince } from "../place.js"
import type { PlacerSnapshot, PlacerTodo } from "../types.js"
import { after } from "./order-fixtures.js"
import { applied, at, block, MONDAY_8AM, snapshot, soft, timesOf, todo } from "./fixtures.js"

const pinned = (todoId: string, from: string, to: string) => block(`k-${todoId}`, todoId, at(4, from), at(4, to), { pinned: true, source: "person" })

/** L is Monday's occurrence, and E holds the whole working day. */
function fullDay(later: Partial<PlacerTodo> = {}): PlacerSnapshot {
  const l = todo("L", { periodStart: "2027-01-04", periodEnd: at(5, "00:00"), deadline: soft(at(5, "00:00")), ...later })
  return snapshot({ todos: [todo("E", { estimateMin: 510 }), l], blocks: [pinned("E", "09:00", "17:30")], orders: [after("L", "E")] })
}

function placed(input: PlacerSnapshot) {
  const result = placeSince(input, MONDAY_8AM, "repair", undefined)
  return { result, times: timesOf(applied(input, result), "L") }
}

describe("a later one from a repeat", () => {
  it("gets no time when none is left in its period", () => {
    const { result, times } = placed(fullDay())
    expect(times).toEqual([])
    expect(result.unplaced).toEqual([{ todoId: "L", min: 60, why: "waiting_for_order", waitsFor: ["E"] }])
  })

  it("is placed as any overdue one is once its period is over", () => {
    const input = fullDay({ periodStart: "2027-01-01", periodEnd: at(2, "00:00"), deadline: soft(at(2, "00:00")) })
    expect(placed(input).times).toEqual(["5 09:00-10:00"])
  })

  it.each([
    ["earlier", soft(at(4, "10:00"))],
    ["later", soft(at(8, "17:00"))],
    ["taken away", null],
  ])("is held to its period whatever its due date: moved %s", (_, deadline) => {
    expect(placed(fullDay({ deadline })).times).toEqual([])
    const roomy = fullDay({ deadline })
    const short = { ...roomy, blocks: [pinned("E", "09:00", "16:00")], todos: [todo("E", { estimateMin: 420 }), roomy.todos[1]!] }
    expect(placed(short).times).toEqual(["4 16:00-17:00"])
  })

  it("has no such limit without a period's end, or without an order", () => {
    expect(placed(fullDay({ periodEnd: undefined })).times).toEqual(["5 09:00-10:00"])
    expect(placed({ ...fullDay(), orders: undefined }).times).toEqual(["5 09:00-10:00"])
  })
})
