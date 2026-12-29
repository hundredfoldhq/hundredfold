import { describe, expect, it } from "vitest"

import type { PlacerSnapshot, PlacerTodo } from "../types.js"
import { at, block, busy, MONDAY_8AM, run, snapshot, soft, timesOf, todo } from "./fixtures.js"

/** A Todo of half an hour on the schedule that runs every day from 07:00 to 22:00, aimed at a time of day. */
const walk = (time: string, flexMin = 60, parts: Partial<PlacerTodo> = {}) =>
  todo("walk", { estimateMin: 30, scheduleId: "any", preferred: { time, flexMin }, ...parts })

/** Where the placer puts the Todo `id`, as `"4 12:30-13:00"`. */
const placed = (input: PlacerSnapshot, id = "walk") => timesOf(run(input).plan, id)

describe("a preferred time", () => {
  it("puts the block at the time on its day when there is room", () => {
    expect(placed(snapshot({ todos: [walk("12:30")] }))).toEqual(["4 12:30-13:00"])
  })

  it("is placed in the day's earliest free time without one", () => {
    expect(placed(snapshot({ todos: [walk("12:30")].map((item) => ({ ...item, preferred: undefined })) }))).toEqual(["4 08:00-08:30"])
  })

  it("is not pinned, and says where it was aimed", () => {
    const { result } = run(snapshot({ todos: [walk("12:30")] }))
    expect(result.adds).toEqual([
      { todoId: "walk", start: at(4, "12:30"), end: at(4, "13:00"), source: "placer", reason: "Placed around 12:30, as the Todo prefers, in Any time" },
    ])
  })

  it("takes the later side of what is taken when that is nearer", () => {
    // 12:00 to 12:50 is busy and its buffer runs to 13:00: 11:30 is 60 minutes before 12:30, 13:00 is 30 after.
    const input = snapshot({ busy: [busy("lunch", at(4, "12:00"), at(4, "12:50"))], todos: [walk("12:30")] })
    expect(placed(input)).toEqual(["4 13:00-13:30"])
  })

  it("takes the earlier side when that is nearer", () => {
    // 12:20 to 13:10 is busy, to 13:20 with its buffer: 11:50 is 40 minutes before 12:30, 13:20 is 50 after.
    const input = snapshot({ busy: [busy("lunch", at(4, "12:20"), at(4, "13:10"))], todos: [walk("12:30")] })
    expect(placed(input)).toEqual(["4 11:50-12:20"])
  })

  it("takes the earlier side on a tie", () => {
    // 11:40 is 50 minutes before 12:30 and 13:20 is 50 after it.
    const input = snapshot({ busy: [busy("lunch", at(4, "12:10"), at(4, "13:10"))], todos: [walk("12:30")] })
    expect(placed(input)).toEqual(["4 11:40-12:10"])
  })

  it("takes the nearest free time that day when the window is full, and says so", () => {
    // Give or take 30 minutes is 12:00 to 13:00, which is taken, with 11:00 to 14:00 busy and 14:10 free again.
    const input = snapshot({ busy: [busy("away", at(4, "11:00"), at(4, "14:00"))], todos: [walk("12:30", 30)] })
    const { result, plan } = run(input)
    expect(timesOf(plan, "walk")).toEqual(["4 14:10-14:40"])
    expect(result.adds[0]!.reason).toBe("No room around 12:30 on Mon; placed at 14:10")
  })

  it("is within its window at the edge of it, and is not past it one step further", () => {
    // 12:00 to 12:50 is busy and its buffer runs to 13:00: the block is 30 minutes from 12:30, which is as far as 30 minutes allows.
    const edge = snapshot({ busy: [busy("lunch", at(4, "12:00"), at(4, "12:50"))], todos: [walk("12:30", 30)] })
    const { result, plan } = run(edge)
    expect(timesOf(plan, "walk")).toEqual(["4 13:00-13:30"])
    expect(result.adds[0]!.reason).toMatch(/^Placed around 12:30/)
    // 12:00 to 12:55: the block is 35 minutes from it, outside what 30 minutes allows.
    const past = snapshot({ busy: [busy("lunch", at(4, "12:00"), at(4, "12:55"))], todos: [walk("12:30", 30)] })
    expect(run(past).result.adds[0]!.reason).toBe("No room around 12:30 on Mon; placed at 13:05")
  })

  it("means any time that day with no time of day to aim at: it is placed as one with no preferred time is", () => {
    const input = snapshot({ busy: [busy("away", at(4, "09:00"), at(4, "17:00"))], todos: [walk("12:30", 1440)] })
    const { result, plan } = run(input)
    expect(timesOf(plan, "walk")).toEqual(["4 08:00-08:30"])
    expect(result.adds[0]!.reason).not.toMatch(/around/)
    // The clock it is held with is not read: the same Todo with another one is placed the same.
    expect(placed(snapshot({ busy: [busy("away", at(4, "09:00"), at(4, "17:00"))], todos: [walk("00:00", 1440)] }))).toEqual(["4 08:00-08:30"])
  })

  it("takes the next day when its day has no free time at all, aimed at the time again", () => {
    const input = snapshot({ busy: [busy("off", at(4, "00:00"), at(5, "00:00"))], todos: [walk("12:30")] })
    expect(placed(input)).toEqual(["5 12:30-13:00"])
  })

  it("is ordinary work when its day has none: a deadline that day is missed as it would be", () => {
    const input = snapshot({
      busy: [busy("off", at(4, "00:00"), at(5, "00:00"))],
      todos: [walk("12:30", 60, { deadline: soft(at(4, "20:00")) })],
    })
    const { result } = run(input)
    expect(result.adds.map((add) => add.start)).toEqual([at(5, "12:30")])
    expect(result.deadlines.find((status) => status.todoId === "walk")?.state).not.toBe("on_track")
  })

  it("never goes over time that is taken: a fixed time, a pinned block, Unavailable time and Days off win", () => {
    const fixed = todo("meeting", { estimateMin: 60, fixed: { start: at(4, "12:00"), durationMin: 75 }, autoSchedule: false })
    const pinned = block("held", "other", at(4, "13:30"), at(4, "14:00"), { pinned: true })
    const input = snapshot({
      todos: [walk("12:30"), fixed, todo("other", { autoSchedule: false })],
      blocks: [pinned],
      busy: [busy("late", at(4, "14:30"), at(4, "22:00"))],
    })
    const { plan } = run(input)
    const walkAt = timesOf(plan, "walk")
    expect(walkAt).toEqual(["4 11:30-12:00"])
    expect(plan.blocks.find((existing) => existing.todoId === "meeting")).toMatchObject({ start: at(4, "12:00"), end: at(4, "13:15"), pinned: true })
    expect(plan.blocks.find((existing) => existing.id === "held")).toMatchObject({ start: at(4, "13:30") })
  })

  it("skips a day of Days off for the next", () => {
    const input = snapshot({ busy: [busy("days-off", at(4, "00:00"), at(5, "00:00"), { allDay: true })], todos: [walk("12:30")] })
    expect(placed(input)).toEqual(["5 12:30-13:00"])
  })

  it("is read in the calendar's own zone", () => {
    // 12:30 in New York in January is 17:30 UTC.
    const input = snapshot({ timeZone: "America/New_York", todos: [walk("12:30")] })
    expect(run(input, "repair", at(4, "12:00")).result.adds.map((add) => add.start)).toEqual([at(4, "17:30")])
  })

  it("keeps a block that has started where it is", () => {
    const input = snapshot({ todos: [walk("12:30")], blocks: [block("running", "walk", at(4, "07:30"), at(4, "08:30"))] })
    expect(run(input, "repair").result.moves).toEqual([])
  })

  it("shapes the blocks of a longer Todo around the time", () => {
    const input = snapshot({ todos: [walk("12:30", 60, { estimateMin: 90 })] })
    const [first, ...rest] = placed(input)
    expect(first).toBe("4 12:30-14:00")
    expect(rest).toEqual([])
  })

  it("leaves a block where it is when a Todo with no preferred time would otherwise be in the way", () => {
    const input = snapshot({ todos: [walk("12:30"), todo("plain", { estimateMin: 60, scheduleId: "any" })] })
    const { plan } = run(input)
    expect(timesOf(plan, "walk")).toEqual(["4 12:30-13:00"])
    expect(timesOf(plan, "plain")).toEqual(["4 08:00-09:00"])
  })
})

describe("a preferred time on a Todo that has blocks", () => {
  const before = snapshot({
    todos: [walk("12:30")],
    blocks: [block("old", "walk", at(4, "15:00"), at(4, "15:30"))],
  })

  it("is moved to it by a repair, as the reason says", () => {
    const { result } = run(before, "repair")
    expect(result.moves).toEqual([
      {
        blockId: "old", todoId: "walk", start: at(4, "12:30"), end: at(4, "13:00"),
        from: { start: at(4, "15:00"), end: at(4, "15:30") },
        reason: "Was away from its preferred time; placed around 12:30, as the Todo prefers, in Any time",
      },
    ])
  })

  it("is moved to it by a re-plan too", () => {
    expect(timesOf(run(before, "replan").plan, "walk")).toEqual(["4 12:30-13:00"])
  })

  it.each(["repair", "replan"] as const)("is left alone by a second %s: nothing moves again", (mode) => {
    const first = run(before, mode)
    const again = run(first.plan, mode)
    expect([again.result.adds, again.result.moves, again.result.removes]).toEqual([[], [], []])
  })

  it("is not moved by a repair when no time is nearer", () => {
    const input = snapshot({
      busy: [busy("away", at(4, "11:00"), at(4, "14:00"))],
      todos: [walk("12:30", 30)],
      blocks: [block("old", "walk", at(4, "14:10"), at(4, "14:40"))],
    })
    expect(run(input, "repair").result.moves).toEqual([])
  })

  it("is not moved to a time that is only as near as the one it has", () => {
    // 12:05 to 12:50 is busy, and its buffer runs to 13:00: a block of five minutes at 12:00 or at 13:00 is 30 minutes from 12:30. A
    // fresh placement takes the earlier, but the block is as near where it is, and a repair does not move it for no gain.
    const input = snapshot({
      busy: [busy("lunch", at(4, "12:05"), at(4, "12:50"))],
      todos: [walk("12:30", 60, { estimateMin: 5 })],
    })
    expect(timesOf(run(input).plan, "walk")).toEqual(["4 12:00-12:05"])
    const later = snapshot({ ...input, blocks: [block("old", "walk", at(4, "13:00"), at(4, "13:05"))] })
    const { result } = run(later, "repair")
    expect([result.adds, result.moves, result.removes]).toEqual([[], [], []])
  })

  it("is not moved when it is a block somebody pinned", () => {
    const input = snapshot({ todos: [walk("12:30")], blocks: [block("old", "walk", at(4, "15:00"), at(4, "15:30"), { pinned: true })] })
    expect(run(input, "repair").result.moves).toEqual([])
    expect(run(input, "replan").result.moves).toEqual([])
  })

  it("is not moved inside the freeze window", () => {
    const input = snapshot({ todos: [walk("12:30")], blocks: [block("old", "walk", at(4, "08:30"), at(4, "09:00"))] })
    expect(run(input, "repair").result.moves).toEqual([])
  })

  it("is not kept by a Todo whose preferred time is cleared: it is placed as any other", () => {
    const input = snapshot({
      todos: [{ ...walk("12:30"), preferred: undefined }],
      blocks: [block("old", "walk", at(4, "12:30"), at(4, "13:00"))],
    })
    expect(run(input, "repair").result.moves).toEqual([])
    expect(run(input, "replan").result.moves.map((move) => move.start)).toEqual([at(4, "08:00")])
  })

  it("starts from now when it is placed late in the day, and says why", () => {
    const { result } = run(snapshot({ todos: [walk("12:30", 30)] }), "repair", at(4, "14:00"))
    expect(result.adds.map((add) => add.start)).toEqual([at(4, "14:00")])
    expect(result.adds[0]!.reason).toBe("No room around 12:30 on Mon; placed at 14:00")
  })

  it("stays out of the way of a start date that is later", () => {
    const input = snapshot({ todos: [walk("12:30", 60, { start: { date: "2027-01-06" } })] })
    expect(placed(input)).toEqual(["6 12:30-13:00"])
    expect(MONDAY_8AM).toBeDefined()
  })
})
