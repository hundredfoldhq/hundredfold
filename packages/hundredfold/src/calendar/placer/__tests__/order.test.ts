import { describe, expect, it } from "vitest"

import type { PlacerSnapshot, PlacerTodo } from "../types.js"
import { at, busy, hard, meeting, run, snapshot, soft, timesOf, todo } from "./fixtures.js"

const noBuffers = { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 0, breakAfterMin: null, breakMin: null }
const plain = (todos: PlacerTodo[], parts: Partial<PlacerSnapshot> = {}) => snapshot({ buffers: noBuffers, todos, ...parts })

describe("chunking", () => {
  // Gaps of 1 hour, 45 minutes, 20 minutes and then the rest of the day.
  const gaps = [
    busy("one", at(4, "10:00"), at(4, "11:00")),
    busy("two", at(4, "11:45"), at(4, "12:00")),
    busy("three", at(4, "12:20"), at(4, "13:00")),
  ]

  it("splits across gaps in blocks of at least the minimum chunk", () => {
    const { plan } = run(plain([todo("a", { estimateMin: 180 })], { busy: gaps }))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "4 11:00-11:45", "4 13:00-14:15"])
  })

  it("lets only the final remainder be short", () => {
    const { plan } = run(plain([todo("a", { estimateMin: 70 })], { busy: gaps }))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "4 11:00-11:10"])
  })

  it("gives a no-chunks Todo one block, in the first gap that holds it", () => {
    const { plan } = run(plain([todo("a", { estimateMin: 90, noChunks: true })], { busy: gaps }))
    expect(timesOf(plan, "a")).toEqual(["4 13:00-14:30"])
  })

  it("leaves a no-chunks Todo unplaced when no slot holds it", () => {
    const { result } = run(plain([todo("a", { estimateMin: 600, noChunks: true })]))
    expect(result.adds).toEqual([])
    expect(result.unplaced).toEqual([{ todoId: "a", min: 600, why: "no_single_slot" }])
  })

  it("spreads work over days within the daily cap", () => {
    const { plan } = run(plain([todo("a", { estimateMin: 300, dailyCapMin: 120 })]))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-11:00", "5 09:00-11:00", "6 09:00-10:00"])
  })

  it("uses the default estimate and says so", () => {
    const { result, plan } = run(plain([todo("a", { estimateMin: null, estimateKind: null })]))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-09:30"])
    expect(result.atRisk).toEqual([{ kind: "needs_estimate", todoId: "a" }])
  })

  it("places nothing before the start date", () => {
    const { plan } = run(plain([todo("a", { start: { date: "2027-01-11" } }), todo("b", { start: { at: at(4, "14:02") } })]))
    expect(timesOf(plan, "a")).toEqual(["11 09:00-10:00"])
    expect(timesOf(plan, "b")).toEqual(["4 14:05-15:05"])
  })

  it("breaks up a long stretch of work", () => {
    const buffers = { ...noBuffers, breakAfterMin: 120, breakMin: 15 }
    const { plan } = run(plain([todo("a", { estimateMin: 300 })], { buffers }))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-11:00", "4 11:15-13:15", "4 13:30-14:30"])
  })

  it("keeps the gap between blocks of different Todos", () => {
    const buffers = { ...noBuffers, betweenBlocksMin: 15 }
    const { plan } = run(plain([todo("a"), todo("b", { createdAt: at(2, "00:00") })], { buffers }))
    expect(timesOf(plan, "b")).toEqual(["4 10:15-11:15"])
  })
})

describe("a hard deadline", () => {
  const lateMonday = "2027-01-04T16:30:00.000Z"

  it("goes outside its schedule to be met, where a soft one runs late", () => {
    const due = at(4, "19:00")
    const placed = run(plain([todo("a", { estimateMin: 120, deadline: hard(due) })]), "repair", lateMonday)
    // The hour inside and the hour outside touch, so they are one block.
    expect(timesOf(placed.plan, "a")).toEqual(["4 16:30-18:30"])
    expect(placed.result.adds[0].reason).toBe("Outside Work hours to meet a hard deadline, placed first as a hard deadline at risk")
    const late = run(plain([todo("a", { estimateMin: 120, deadline: soft(due) })]), "repair", lateMonday)
    expect(timesOf(late.plan, "a")).toEqual(["4 16:30-17:30", "5 09:00-10:00"])
    expect(late.result.adds[1].reason).toBe("Earliest free time in Work hours; no room before the deadline")
  })

  it("uses any free time once every schedule is full, but never busy time", () => {
    const input = plain([todo("a", { estimateMin: 120, deadline: hard(at(4, "23:30")) })], {
      busy: [busy("dinner", at(4, "16:30"), at(4, "22:30"))],
    })
    expect(timesOf(run(input, "repair", lateMonday).plan, "a")).toEqual(["4 22:30-23:30", "5 09:00-10:00"])
  })

  it("may use a meeting's buffer, which nothing else may", () => {
    const external = [meeting("call", at(4, "09:00"), at(4, "09:30"))]
    const buffers = { ...noBuffers, afterMeetingMin: 30 }
    const due = at(4, "10:30")
    const urgent = run(snapshot({ external, buffers, todos: [todo("a", { deadline: hard(due) })] }))
    expect(timesOf(urgent.plan, "a")).toEqual(["4 09:30-10:30"])
    const relaxed = run(snapshot({ external, buffers, todos: [todo("a", { deadline: soft(due) })] }))
    expect(timesOf(relaxed.plan, "a")).toEqual(["4 10:00-11:00"])
  })

  it("does not join a stretched block to the late one after the deadline", () => {
    const early = busy("early", at(4, "08:00"), at(4, "09:30"), { bufferAfterMin: 30 })
    const due = todo("a", { estimateMin: 90, deadline: hard(at(4, "10:30")) })
    const { plan, result } = run(snapshot({ busy: [early], todos: [due] }))
    // 09:30 to 10:30 uses the buffer, which the half hour past the deadline may not.
    expect(timesOf(plan, "a")).toEqual(["4 09:30-10:30", "4 10:30-11:00"])
    expect(result.adds[0].reason).toContain("In buffer time")
    const again = run(plan).result
    expect([again.adds, again.moves, again.removes]).toEqual([[], [], []])
  })
})

describe("order (FR-027)", () => {
  const starts = (todos: PlacerTodo[]) => run(plain(todos)).result.adds.map((add) => add.todoId)

  it("takes the soonest deadline, then the higher priority, then the older Todo", () => {
    const due = soft(at(20, "12:00"))
    expect(
      starts([
        todo("young", { createdAt: at(3, "00:00") }),
        todo("old", { createdAt: at(2, "00:00") }),
        todo("high", { priority: 3, createdAt: at(3, "00:00") }),
        todo("later", { priority: 3, deadline: soft(at(21, "12:00")) }),
        todo("due", { priority: 0, deadline: due }),
      ]),
    ).toEqual(["due", "later", "high", "old", "young"])
  })

  it("puts a hard deadline at risk ahead of a sooner soft one", () => {
    const soon = todo("soft", { estimateMin: 480, deadline: soft(at(4, "17:30")) })
    const urgent = todo("hard", { estimateMin: 480, deadline: hard(at(5, "17:30")) })
    expect(starts([soon, urgent])[0]).toBe("hard")
    // With room to spare the soft one keeps its place.
    expect(starts([soon, { ...urgent, estimateMin: 60, deadline: hard(at(15, "17:30")) }])[0]).toBe("soft")
  })
})
