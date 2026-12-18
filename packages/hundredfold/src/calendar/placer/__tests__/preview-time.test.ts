import { describe, expect, it } from "vitest"

import { plannedSpans } from "../place.js"
import { at, block, busy, MONDAY_8AM, run, snapshot, timesOf, todo } from "./fixtures.js"

/** An occurrence of a repeat on the schedule that runs every day from 07:00 to 22:00, made but not placed, kept to a time. */
const occurrence = (id: string, keeps: Array<[string, string]>, parts = {}) =>
  todo(id, { estimateMin: 60, scheduleId: "any", keeps: keeps.map(([start, end]) => ({ start, end })), ...parts })

describe("the time a made Todo keeps", () => {
  it("is where its work goes when all of that time is free", () => {
    const input = snapshot({ todos: [occurrence("a", [[at(5, "13:00"), at(5, "14:00")]])] })
    expect(timesOf(run(input).plan, "a")).toEqual(["5 13:00-14:00"])
  })

  it("says it kept the time its repeat showed", () => {
    const { result } = run(snapshot({ todos: [occurrence("a", [[at(5, "13:00"), at(5, "14:00")]])] }))
    expect(result.adds[0]).toMatchObject({ start: at(5, "13:00"), reason: "Kept the time its repeat showed in Any time" })
  })

  it("is not used when any of it is taken: the work is placed as usual", () => {
    const input = snapshot({ busy: [busy("call", at(5, "13:30"), at(5, "14:30"))], todos: [occurrence("a", [[at(5, "13:00"), at(5, "14:00")]])] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 08:00-09:00"])
  })

  it("is not used in time that is past its schedule's hours", () => {
    const input = snapshot({ todos: [occurrence("a", [[at(5, "23:00"), at(5, "23:30")]])] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 08:00-09:00"])
  })

  it("covers only as much as the work wants, and the rest is placed as usual", () => {
    const input = snapshot({ todos: [occurrence("a", [[at(5, "13:00"), at(5, "14:00")]], { estimateMin: 90 })] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 08:00-08:30", "5 13:00-14:00"])
  })

  it("goes to a Todo due first when two want the same time, as any placement does", () => {
    const keeps: Array<[string, string]> = [[at(5, "13:00"), at(5, "14:00")]]
    const first = occurrence("first", keeps, { deadline: { due: { at: at(5, "17:00") }, kind: "soft" } })
    const second = occurrence("second", keeps, { deadline: { due: { at: at(6, "17:00") }, kind: "soft" } })
    const plan = run(snapshot({ todos: [second, first] })).plan
    expect(timesOf(plan, "first")).toEqual(["5 13:00-14:00"])
    expect(timesOf(plan, "second")).not.toEqual(["5 13:00-14:00"])
  })

  it("is left alone by a Todo that already has a block", () => {
    const input = snapshot({
      todos: [occurrence("a", [[at(5, "13:00"), at(5, "14:00")]])],
      blocks: [block("b1", "a", at(4, "10:00"), at(4, "11:00"))],
    })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 10:00-11:00"])
  })
})

describe("where the work of Todos with no block yet would go", () => {
  const occurrenceFor = (id: string, parts = {}) => todo(id, { estimateMin: 60, scheduleId: "any", ...parts })

  it("is read from one pass and applies nothing", () => {
    const input = snapshot({ todos: [occurrenceFor("a")] })
    const found = plannedSpans(input, MONDAY_8AM, new Set(["a"]))
    expect([...found]).toEqual([["a", [{ start: at(4, "08:00"), end: at(4, "09:00") }]]])
    expect(input.blocks).toEqual([])
  })

  it("leaves out Todos it was not asked about, and Todos that already have blocks", () => {
    const input = snapshot({
      todos: [occurrenceFor("a"), occurrenceFor("b"), occurrenceFor("c")],
      blocks: [block("b1", "c", at(4, "09:00"), at(4, "10:00"))],
    })
    expect([...plannedSpans(input, MONDAY_8AM, new Set(["a", "c"])).keys()]).toEqual(["a"])
  })

  it("goes around time that is held and time that is taken", () => {
    const input = snapshot({
      reserved: [{ start: at(4, "08:00"), end: at(4, "09:00") }],
      busy: [busy("call", at(4, "09:00"), at(4, "10:00"))],
      todos: [occurrenceFor("a")],
    })
    const spans = plannedSpans(input, MONDAY_8AM, new Set(["a"])).get("a")!
    expect(spans[0]!.start >= at(4, "10:00")).toBe(true)
  })
})
