/** Whose turn it is: an earlier one takes the best whole turn of what waits for it (research R2). */

import { describe, expect, it } from "vitest"

import { after } from "./order-fixtures.js"
import { at, hard, run, snapshot, soft, timesOf, todo } from "./fixtures.js"

const comes = (later: string, earlier: string) => after(later, earlier, { must: false })

describe("whose turn it is", () => {
  it("puts an earlier one with no deadline before the work its later one's deadline beats", () => {
    const todos = [todo("E"), todo("L", { deadline: soft(at(5, "18:00")) }), todo("W", { deadline: soft(at(7, "18:00")) })]
    expect(timesOf(run(snapshot({ todos })).plan, "E")).toEqual(["4 11:00-12:00"])
    const { plan } = run(snapshot({ todos, orders: [comes("L", "E")] }))
    expect([timesOf(plan, "E"), timesOf(plan, "L"), timesOf(plan, "W")]).toEqual([["4 09:00-10:00"], ["4 10:00-11:00"], ["4 11:00-12:00"]])
  })

  it("lends no hard deadline's right to hours outside the schedule", () => {
    const input = snapshot({ todos: [todo("E", { estimateMin: 120 }), todo("L", { deadline: hard(at(4, "22:00")) })], orders: [comes("L", "E")] })
    expect(timesOf(run(input, "repair", at(4, "16:30")).plan, "E")).toEqual(["4 16:30-17:30", "5 09:00-10:00"])
  })

  it("borrows a whole turn, so it ranks no higher than the better of those that wait", () => {
    const due = soft(at(5, "18:00"))
    const todos = [
      todo("E"),
      todo("soon", { priority: 0, deadline: due }),
      todo("high", { priority: 3 }),
      todo("W", { priority: 1, deadline: due }),
    ]
    // The best of each part would be due soon and of high priority, which would beat W.
    const { plan } = run(snapshot({ todos, orders: [comes("soon", "E"), comes("high", "E")] }))
    expect(timesOf(plan, "W")).toEqual(["4 09:00-10:00"])
    expect(timesOf(plan, "E")).toEqual(["4 10:00-11:00"])
  })

  it("passes a turn up a chain", () => {
    const todos = [todo("A"), todo("B"), todo("C", { deadline: soft(at(5, "18:00")) }), todo("W", { deadline: soft(at(7, "18:00")) })]
    const { plan } = run(snapshot({ todos, orders: [comes("C", "B"), comes("B", "A")] }))
    expect(["A", "B", "C", "W"].map((id) => timesOf(plan, id)[0])).toEqual(["4 09:00-10:00", "4 10:00-11:00", "4 11:00-12:00", "4 12:00-13:00"])
  })

  it("gives the same turn to each open sub-Todo of an earlier parent", () => {
    const todos = [todo("S1"), todo("S2"), todo("L", { deadline: soft(at(5, "18:00")) }), todo("W", { deadline: soft(at(7, "18:00")) })]
    const { plan } = run(snapshot({ todos, orders: [after("L", "P", { members: ["S1", "S2"] })] }))
    expect(["S1", "S2", "L", "W"].map((id) => timesOf(plan, id)[0])).toEqual(["4 09:00-10:00", "4 10:00-11:00", "4 11:00-12:00", "4 12:00-13:00"])
  })

  it("takes an earlier one first when all else is equal, however old the later one is", () => {
    const todos = [todo("L", { createdAt: at(1, "00:00") }), todo("E", { createdAt: at(2, "00:00") })]
    const { plan } = run(snapshot({ todos, orders: [comes("L", "E")] }))
    expect([timesOf(plan, "E"), timesOf(plan, "L")]).toEqual([["4 09:00-10:00"], ["4 10:00-11:00"]])
  })

  it("is ranked by its own age among those whose turn is the same", () => {
    const todos = [
      todo("E", { priority: 1, createdAt: at(1, "00:00") }),
      todo("X", { priority: 3, createdAt: at(2, "00:00") }),
      todo("L", { priority: 3, createdAt: at(3, "00:00") }),
    ]
    const { plan } = run(snapshot({ todos, orders: [comes("L", "E")] }))
    expect(["E", "X", "L"].map((id) => timesOf(plan, id)[0])).toEqual(["4 09:00-10:00", "4 10:00-11:00", "4 11:00-12:00"])
  })

  it("ends when it is given a loop", () => {
    const { result } = run(snapshot({ todos: [todo("A"), todo("B")], orders: [comes("A", "B"), comes("B", "A")] }))
    expect(result.adds.length).toBeGreaterThan(0)
  })
})
