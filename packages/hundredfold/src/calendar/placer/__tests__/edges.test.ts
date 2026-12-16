/** Cases at the edges of the window, the grid and the present. */

import { describe, expect, it } from "vitest"

import type { PlacerResult, PlacerTodo } from "../types.js"
import { at, block, hard, run, snapshot, soft, stateOf, timesOf, todo } from "./fixtures.js"

const untouched = { adds: [], moves: [], removes: [] }
const changes = ({ adds, moves, removes }: PlacerResult) => ({ adds, moves, removes })
const outsideWorkHours = (result: PlacerResult) =>
  result.adds.filter((add) => add.start.slice(11, 16) < "09:00" || add.end.slice(11, 16) > "17:30")

describe("a hard deadline past the horizon", () => {
  it("stays inside its schedule, and leaves the rest for later", () => {
    const far = todo("a", { estimateMin: 6000, deadline: hard("2027-03-01T17:30:00.000Z") })
    const { result } = run(snapshot({ todos: [far] }))
    expect(outsideWorkHours(result)).toEqual([])
    expect(result.unplaced).toEqual([{ todoId: "a", min: 900, why: "beyond_horizon" }])
  })

  it("does not take an evening today because the horizon is full", () => {
    // The soft job is due first and takes all 85 working hours of the fortnight.
    const todos = [
      todo("big", { estimateMin: 5100, deadline: soft(at(15, "17:30")) }),
      todo("far", { deadline: hard("2027-02-26T12:00:00.000Z") }),
    ]
    const { result } = run(snapshot({ todos }))
    expect(result.adds.filter((add) => add.todoId === "far")).toEqual([])
  })
})

describe("remainders off the 5-minute grid", () => {
  const google = block("g", "a", at(4, "09:00"), at(4, "09:47"), { source: "google", pinned: true })
  const due = soft(at(8, "17:00"))

  it.each([false, true])("places the whole of one, no chunks %s", (noChunks) => {
    const input = snapshot({ todos: [todo("a", { estimateMin: 120, noChunks, deadline: due })], blocks: [google] })
    const { result, plan } = run(input)
    expect(timesOf(plan, "a")).toEqual(["4 09:00-09:47", "4 09:50-11:05"])
    expect(result.unplaced).toEqual([])
    expect(stateOf(result, "a")).toBe("on_track")
  })

  it("does the same around work marked done in a running block", () => {
    const running = block("r", "a", at(4, "07:30"), at(4, "08:30"), { doneMin: 7 })
    const todos = [todo("a", { estimateMin: 120, progressMin: 7, deadline: due })]
    const { result } = run(snapshot({ todos, blocks: [running] }))
    expect(result.unplaced).toEqual([])
    expect(stateOf(result, "a")).toBe("on_track")
  })

  it("never lengthens a block while cutting the excess", () => {
    const blocks = [block("b1", "a", at(4, "09:00"), at(4, "09:38")), block("b2", "a", at(5, "09:00"), at(5, "09:38"))]
    const { result } = run(snapshot({ todos: [todo("a", { estimateMin: 75 })], blocks }))
    expect(changes(result)).toEqual(untouched)
  })
})

describe("a fixed time whose length changes while it runs", () => {
  const running = block("f", "a", at(4, "09:00"), at(4, "10:00"), { source: "fixed", pinned: true })
  const lasting = (durationMin: number, now: string) =>
    run(snapshot({ todos: [todo("a", { fixed: { start: at(4, "09:00"), durationMin } })], blocks: [running] }), "repair", now)

  it.each([
    [90, at(4, "09:30"), "4 09:00-10:30"],
    [30, at(4, "09:45"), "4 09:00-09:30"],
    [90, at(4, "10:15"), "4 09:00-10:30"],
  ])("resizes its one block to %i minutes", (durationMin, now, expected) => {
    const { result, plan } = lasting(durationMin, now)
    expect(timesOf(plan, "a")).toEqual([expected])
    expect(result.moves.map((move) => [move.blockId, move.reason])).toEqual([["f", "Fixed time changed"]])
  })

  it("does not move a block that has ended to a new start", () => {
    const moved = todo("a", { fixed: { start: at(4, "09:30"), durationMin: 60 } })
    const { plan } = run(snapshot({ todos: [moved], blocks: [running] }), "repair", at(4, "10:15"))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "4 09:30-10:30"])
  })

  it("leaves history alone when both the old and new times are over", () => {
    expect(changes(lasting(90, at(4, "12:00")).result)).toEqual(untouched)
  })
})

describe("progress on a no-chunks Todo", () => {
  const thursday = block("b", "a", at(7, "14:00"), at(7, "16:00"))
  const after = (parts: Partial<PlacerTodo>) =>
    run(snapshot({ todos: [todo("a", { estimateMin: 120, noChunks: true, ...parts })], blocks: [thursday] }))

  it("shortens its block where it is", () => {
    const { result, plan } = after({ progressMin: 30 })
    expect(timesOf(plan, "a")).toEqual(["7 14:00-15:30"])
    expect(result.moves[0].reason).toBe("Shortened: less work left")
  })

  it("says nothing is left when it is all done", () => {
    expect(after({ progressMin: 120 }).result.removes).toEqual([{ blockId: "b", todoId: "a", reason: "Nothing left to schedule" }])
  })
})

describe("a block further out than the window", () => {
  it("is not judged against hours that were never worked out", () => {
    const may = block("m", "a", "2027-05-10T10:00:00.000Z", "2027-05-10T11:00:00.000Z")
    expect(changes(run(snapshot({ todos: [todo("a")], blocks: [may] })).result)).toEqual(untouched)
  })
})

describe("work that has just ended", () => {
  const morning = block("m", "done", at(4, "09:00"), at(4, "11:00"), { doneMin: 120 })
  const todos = [todo("done", { estimateMin: 120, progressMin: 120 }), todo("next")]
  const rest = { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 0, breakAfterMin: null, breakMin: null }

  it.each([
    ["a break", { ...rest, breakAfterMin: 120, breakMin: 15 }, "4 11:15-12:15"],
    ["the gap between blocks", { ...rest, betweenBlocksMin: 10 }, "4 11:10-12:10"],
  ])("is still followed by %s", (_name, buffers, expected) => {
    const input = snapshot({ todos, blocks: [morning], buffers })
    expect(timesOf(run(input, "repair", at(4, "11:00")).plan, "next")).toEqual([expected])
  })
})
