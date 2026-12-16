import { describe, expect, it } from "vitest"

import { at, block, busy, hard, run, snapshot, soft, stateOf, timesOf, todo } from "./fixtures.js"

describe("a block that ends after its deadline, in repair", () => {
  const due = soft(at(5, "12:00"))
  /** Late on the 6th, with the 4th and 5th free: it was placed when they were busy. */
  const late = (parts: Parameters<typeof block>[4] = {}) =>
    snapshot({ todos: [todo("a", { deadline: due })], blocks: [block("b1", "a", at(6, "14:00"), at(6, "15:00"), parts)] })

  it("moves to the earliest free time", () => {
    const { plan, result } = run(late())
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00"])
    expect(result.moves).toEqual([expect.objectContaining({ blockId: "b1", reason: expect.stringMatching(/^Was after its deadline; earliest free time/) })])
    expect(stateOf(result, "a")).toBe("on_track")
  })

  it.each([
    ["pinned", { pinned: true }],
    ["part done", { doneMin: 15 }],
    ["Google's", { source: "google" as const }],
  ])("stays when it is %s", (_why, parts) => {
    const { plan } = run(late(parts))
    expect(timesOf(plan, "a")).toContain("6 14:00-15:00")
  })

  it("stays when it has begun", () => {
    const { plan } = run(late(), "repair", at(6, "14:10"))
    expect(timesOf(plan, "a")).toEqual(["6 14:00-15:00"])
  })

  it("stays when it meets its deadline, though earlier time is free", () => {
    const input = snapshot({ todos: [todo("a", { deadline: soft(at(6, "17:00")) })], blocks: [block("b1", "a", at(6, "14:00"), at(6, "15:00"))] })
    expect(timesOf(run(input).plan, "a")).toEqual(["6 14:00-15:00"])
  })

  it("stays where nothing earlier is free, and a second repair changes nothing", () => {
    const input = snapshot({
      todos: [todo("a", { deadline: due })],
      busy: [busy("away", at(4, "00:00"), at(6, "13:50"))],
      blocks: [block("b1", "a", at(6, "14:00"), at(6, "15:00"))],
    })
    const first = run(input)
    expect(first.result.moves).toEqual([])
    expect(run(first.plan).result.moves).toEqual([])
  })

  it("does not move one that runs over the deadline when all it could gain is the time it already holds", () => {
    const input = snapshot({
      todos: [todo("a", { deadline: soft(at(4, "17:00")) })],
      busy: [busy("away", at(4, "09:00"), at(4, "16:00"))],
      blocks: [block("b1", "a", at(4, "16:10"), at(4, "17:10"))],
    })
    expect(run(input).result.moves).toEqual([])
  })

  it("moves a hard deadline's block too", () => {
    const input = snapshot({ todos: [todo("a", { deadline: hard(at(5, "12:00")) })], blocks: [block("b1", "a", at(6, "14:00"), at(6, "15:00"))] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 09:00-10:00"])
  })
})

describe("work in a sprint that has not started", () => {
  const held = (sprintWait?: "planned" | "carried") => todo("a", { sprintWait })
  const placed = block("b1", "a", at(4, "14:00"), at(4, "15:00"))

  it("is given no time, and is told as work with no time, for its sprint", () => {
    const { result, plan } = run(snapshot({ todos: [held("planned")] }))
    expect(result.adds).toEqual([])
    expect(timesOf(plan, "a")).toEqual([])
    expect(result.unplaced).toEqual([{ todoId: "a", min: 60, why: "sprint_not_started" }])
  })

  it("is not an item of the at-risk list: waiting for a sprint is no fault", () => {
    expect(run(snapshot({ todos: [held("planned")] })).result.atRisk).toEqual([])
  })

  it("has the blocks it had taken away", () => {
    const { result } = run(snapshot({ todos: [held("planned")], blocks: [placed] }))
    expect(result.removes).toEqual([expect.objectContaining({ blockId: "b1", reason: "Its sprint has not started" })])
  })

  it("keeps the blocks of a Todo that is no longer auto-scheduled, as it does without a sprint", () => {
    const input = snapshot({ todos: [todo("a", { autoSchedule: false, sprintWait: "planned" })], blocks: [placed] })
    expect(run(input).result.removes).toEqual([])
  })

  it("keeps a pinned block, and a fixed time", () => {
    const pinned = snapshot({ todos: [held("planned")], blocks: [{ ...placed, pinned: true }] })
    expect(run(pinned).result.removes).toEqual([])
    const fixed = snapshot({ todos: [todo("a", { sprintWait: "planned", fixed: { start: at(4, "10:00"), durationMin: 60 } })] })
    expect(timesOf(run(fixed).plan, "a")).toEqual(["4 10:00-11:00"])
  })

  it("keeps the blocks of work carried from a closed sprint, and places no more", () => {
    const input = snapshot({ todos: [todo("a", { sprintWait: "carried", estimateMin: 180 })], blocks: [placed] })
    const { plan, result } = run(input)
    expect(timesOf(plan, "a")).toEqual(["4 14:00-15:00"])
    expect(result.unplaced).toEqual([{ todoId: "a", min: 120, why: "sprint_not_started" }])
  })

  it("is placed as work with a sprint that runs, or none", () => {
    expect(timesOf(run(snapshot({ todos: [held()] })).plan, "a")).toEqual(["4 09:00-10:00"])
  })
})
