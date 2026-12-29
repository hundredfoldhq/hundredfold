import { describe, expect, it } from "vitest"

import { place } from "../place.js"
import type { PlaceMode, PlacerResult, PlacerSnapshot } from "../types.js"
import { at, block, busy, hard, meeting, MONDAY_8AM, run, snapshot, soft, timesOf, todo } from "./fixtures.js"

const MODES: PlaceMode[] = ["repair", "replan"]
const untouched = { adds: [], moves: [], removes: [] }
const changes = ({ adds, moves, removes }: PlacerResult) => ({ adds, moves, removes })
const touched = (result: PlacerResult) => [...result.moves, ...result.removes].map((change) => change.blockId)

describe("repair and replan", () => {
  const later = snapshot({ todos: [todo("a")], blocks: [block("b1", "a", at(4, "14:00"), at(4, "15:00"))] })

  it("repair keeps a valid block where it is", () => {
    expect(changes(run(later, "repair").result)).toEqual(untouched)
  })

  it("replan moves it to the earliest free time and says why", () => {
    const { result } = run(later, "replan")
    expect(result.moves).toEqual([
      {
        blockId: "b1",
        todoId: "a",
        start: at(4, "09:00"),
        end: at(4, "10:00"),
        from: { start: at(4, "14:00"), end: at(4, "15:00") },
        reason: "Re-planned; earliest free time in Work hours",
      },
    ])
    expect([result.adds, result.removes]).toEqual([[], []])
  })

  it.each(MODES)("%s changes nothing when run again on its own result", (mode) => {
    const input = snapshot({
      buffers: { beforeMeetingMin: 10, afterMeetingMin: 10, betweenBlocksMin: 5, breakAfterMin: 90, breakMin: 15 },
      external: [meeting("standup", at(4, "09:30"), at(4, "10:00")), meeting("review", at(5, "13:00"), at(5, "15:00"))],
      busy: [busy("school", at(1, "15:00"), at(1, "15:30"), { repeat: { freq: "daily", interval: 1 } })],
      todos: [
        todo("a", { estimateMin: 400, dailyCapMin: 180, deadline: soft(at(6, "12:00")) }),
        todo("b", { estimateMin: 200, noChunks: true }),
        todo("c", { estimateMin: 700, deadline: hard(at(4, "20:00")) }),
        todo("d", { estimateMin: 95, minChunkMin: 60, start: { date: "2027-01-05" } }),
      ],
    })
    const first = run(input, mode)
    expect(first.result.adds.length).toBeGreaterThan(4)
    expect(changes(run(first.plan, mode).result)).toEqual(untouched)
  })

  it("gives every change a reason", () => {
    const input = snapshot({
      todos: [todo("a", { estimateMin: 120 }), todo("done", { closed: true }), todo("b")],
      blocks: [block("b1", "a", at(9, "09:00"), at(9, "10:00")), block("b2", "done", at(4, "10:00"), at(4, "11:00"))],
    })
    const { result } = run(input, "replan")
    const reasons = [...result.adds, ...result.moves, ...result.removes].map((change) => change.reason)
    expect(reasons.length).toBeGreaterThanOrEqual(3)
    expect(reasons.filter((reason) => !reason)).toEqual([])
  })
})

/** SC-007: nothing the placer is asked to do moves a pinned block or a fixed time. */
describe("pins and fixed times", () => {
  // Every reason to move something at once: time off, a meeting, a rival fixed time and a hard deadline with no room.
  const hostile: PlacerSnapshot = snapshot({
    busy: [busy("leave", at(4, "00:00"), at(5, "00:00"), { allDay: true })],
    external: [meeting("board", at(5, "09:00"), at(5, "11:00"))],
    todos: [
      todo("pinned", { estimateMin: 120 }),
      todo("appointment", { fixed: { start: at(4, "10:00"), durationMin: 60 } }),
      todo("urgent", { estimateMin: 2000, deadline: hard(at(5, "12:00")) }),
    ],
    blocks: [
      block("on-leave", "pinned", at(4, "09:00"), at(4, "10:00"), { pinned: true, source: "person" }),
      block("on-meeting", "pinned", at(5, "09:00"), at(5, "10:00"), { pinned: true, source: "google" }),
      block("fixed", "appointment", at(4, "10:00"), at(4, "11:00"), { pinned: true, source: "fixed" }),
    ],
  })

  it.each(MODES)("%s never moves, shortens or removes one", (mode) => {
    const { result, plan } = run(hostile, mode)
    expect(touched(result)).toEqual([])
    expect(plan.blocks.slice(0, 3)).toEqual(hostile.blocks)
    const overUrgent = result.adds.filter((add) =>
      hostile.blocks.some((held) => add.start < held.end && held.start < add.end),
    )
    expect(overUrgent).toEqual([])
  })

  it("reports each collision as a conflict", () => {
    const { result } = run(hostile)
    const conflicts = result.atRisk.filter((item) => item.kind === "conflict")
    expect(conflicts).toEqual([
      { kind: "conflict", todoId: "pinned", blockId: "on-leave", with: { kind: "busy", id: "leave" } },
      { kind: "conflict", todoId: "appointment", blockId: "fixed", with: { kind: "busy", id: "leave" } },
      { kind: "conflict", todoId: "pinned", blockId: "on-meeting", with: { kind: "external", id: "board" } },
    ])
  })

  it("keeps two overlapping fixed times and flags them", () => {
    const fixed = { start: at(4, "10:00"), durationMin: 60 }
    const { result, plan } = run(snapshot({ todos: [todo("a", { fixed }), todo("b", { fixed })] }))
    expect([timesOf(plan, "a"), timesOf(plan, "b")]).toEqual([["4 10:00-11:00"], ["4 10:00-11:00"]])
    expect(result.atRisk).toContainEqual({ kind: "conflict", todoId: "a", blockId: null, with: { kind: "todo", id: "b" } })
  })

  it("flags a pin beyond the horizon that a meeting lands on", () => {
    const pin = block("pin", "a", "2027-03-01T09:00:00.000Z", "2027-03-01T10:00:00.000Z", { pinned: true, source: "person" })
    const external = [meeting("offsite", "2027-03-01T09:00:00.000Z", "2027-03-01T12:00:00.000Z")]
    const { result } = run(snapshot({ todos: [todo("a", { autoSchedule: false })], blocks: [pin], external }))
    expect(result.atRisk).toContainEqual({ kind: "conflict", todoId: "a", blockId: "pin", with: { kind: "external", id: "offsite" } })
  })

  it("does not count pinned time twice", () => {
    const pin = block("pin", "a", at(6, "09:00"), at(6, "10:00"), { pinned: true, source: "person" })
    const { plan } = run(snapshot({ todos: [todo("a", { estimateMin: 150 })], blocks: [pin] }))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:30", "6 09:00-10:00"])
  })
})

describe("fixed times (FR-012)", () => {
  const fixedAt = (start: string) => todo("a", { estimateMin: 240, fixed: { start, durationMin: 60 } })
  const old = block("f", "a", at(5, "10:00"), at(5, "11:00"), { source: "fixed", pinned: true })

  it("adds the one block, even outside working hours, and nothing else", () => {
    const { result } = run(snapshot({ todos: [fixedAt(at(9, "20:00"))] }))
    expect(result.adds).toEqual([{ todoId: "a", start: at(9, "20:00"), end: at(9, "21:00"), source: "fixed", reason: "Fixed time" }])
  })

  it("moves its block when the time changes, and frees the Todo's placed blocks", () => {
    const placed = block("b", "a", at(4, "09:00"), at(4, "10:00"))
    const { result } = run(snapshot({ todos: [fixedAt(at(6, "14:00"))], blocks: [old, placed] }))
    expect(result.moves.map((move) => [move.blockId, move.start, move.reason])).toEqual([["f", at(6, "14:00"), "Fixed time changed"]])
    expect(result.removes).toEqual([{ blockId: "b", todoId: "a", reason: "Covered by its fixed time" }])
    expect(result.adds).toEqual([])
  })

  it("removes the block when the fixed time is cleared, and places the work instead", () => {
    const { result, plan } = run(snapshot({ todos: [todo("a")], blocks: [old] }))
    expect(result.removes).toEqual([{ blockId: "f", todoId: "a", reason: "Fixed time cleared" }])
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00"])
  })

  it("releases a missed block of a cleared fixed time, and keeps one with work done or still running", () => {
    const missed = block("missed", "a", at(4, "08:00"), at(4, "08:45"), { source: "fixed", pinned: true })
    const worked = block("worked", "a", at(3, "08:00"), at(3, "08:45"), { source: "fixed", pinned: true, doneMin: 15 })
    const running = block("running", "a", at(4, "09:30"), at(4, "10:30"), { source: "fixed", pinned: true })
    const { result } = run(snapshot({ todos: [todo("a")], blocks: [missed, worked, running] }), "repair", "2027-01-04T10:00:00.000Z")
    expect(result.removes).toEqual([{ blockId: "missed", todoId: "a", reason: "Fixed time cleared" }])
  })

  it("keeps the past blocks of a Todo whose fixed time only changed", () => {
    const past = block("past", "a", at(4, "08:00"), at(4, "08:45"), { source: "fixed", pinned: true })
    const { result } = run(snapshot({ todos: [fixedAt(at(6, "14:00"))], blocks: [past] }), "repair", "2027-01-04T10:00:00.000Z")
    expect(result.removes).toEqual([])
  })

  it("adds nothing for a time already over", () => {
    expect(run(snapshot({ todos: [fixedAt(at(1, "09:00"))] })).result.adds).toEqual([])
  })
})

describe("the past and the freeze window", () => {
  const tenOClock = "2027-01-04T10:00:00.000Z"

  it.each(MODES)("%s leaves started blocks and closed Todos' history; only done work counts as progress, and a lapsed block gives way", (mode) => {
    const input = snapshot({
      todos: [todo("a", { estimateMin: 120 }), todo("done", { closed: true })],
      blocks: [
        block("past", "a", at(1, "09:00"), at(1, "10:00")),
        block("running", "a", at(4, "09:30"), at(4, "10:30")),
        block("closed-past", "done", at(1, "11:00"), at(1, "12:00")),
      ],
    })
    const { result, plan } = run(input, mode, tenOClock)
    // The running block holds 60 of the 120 minutes; the unmarked past one holds none, so its work is placed again in its place.
    expect(touched(result)).toEqual(["past"])
    expect(timesOf(plan, "a")).toEqual(["4 09:30-10:30", "4 10:30-11:30"])
  })

  it("replan leaves a block that starts within the window, and moves one that starts at its edge", () => {
    const input = snapshot({
      todos: [todo("near"), todo("edge")],
      blocks: [block("near", "near", at(4, "10:55"), at(4, "11:55")), block("edge", "edge", at(4, "13:00"), at(4, "14:00"))],
    })
    expect(touched(run(input, "replan", tenOClock).result)).toEqual(["edge"])
    const atEdge = { ...input, settings: { ...input.settings, freezeWindowMin: 55 } }
    expect(touched(run(atEdge, "replan", tenOClock).result).sort()).toEqual(["edge", "near"])
  })

  it.each(MODES)("%s moves a block inside the window that now overlaps busy time", (mode) => {
    const input = snapshot({
      todos: [todo("a")],
      blocks: [block("b1", "a", at(4, "10:30"), at(4, "11:30"))],
      external: [meeting("urgent-call", at(4, "11:00"), at(4, "11:30"))],
    })
    const { result } = run(input, mode, tenOClock)
    expect(result.moves).toHaveLength(1)
    expect(result.moves[0].reason).toContain("Overlapped a meeting or busy time")
  })

  it("leaves a block inside the window that only breaks a softer rule", () => {
    const input = snapshot({ todos: [todo("a")], blocks: [block("b1", "a", at(4, "10:30"), at(4, "11:30"))] })
    const evenings = { ...input, todos: [todo("a", { scheduleId: "gone" })] }
    expect(changes(run(evenings, "repair", tenOClock).result)).toEqual(untouched)
  })
})

describe("repair of blocks that became invalid", () => {
  const two = [block("b1", "a", at(4, "09:00"), at(4, "10:00")), block("b2", "a", at(5, "09:00"), at(5, "10:00"))]
  const input = snapshot({ todos: [todo("a", { estimateMin: 120 })], blocks: two })
  const repaired = (parts: Partial<PlacerSnapshot>) => run({ ...input, ...parts })

  it("clears a day marked as time off", () => {
    const { plan, result } = repaired({ overrides: [{ date: "2027-01-04", kind: "off", ranges: [] }] })
    expect(timesOf(plan, "a")).toEqual(["5 09:00-10:00", "5 10:00-11:00"])
    expect(result.moves[0].reason).toBe("Overlapped days off; earliest free time in Work hours")
  })

  it("moves the less urgent of two overlapping blocks", () => {
    const blocks = [block("low", "low", at(4, "09:00"), at(4, "10:00")), block("high", "high", at(4, "09:00"), at(4, "10:00"))]
    const { result } = repaired({ todos: [todo("low", { priority: 1 }), todo("high", { priority: 3 })], blocks })
    expect(result.moves.map((move) => [move.blockId, move.start])).toEqual([["low", at(4, "10:00")]])
  })

  it.each([
    ["starts before the start date", { start: { date: "2027-01-05" } }, "Was before the start date"],
    ["is outside its schedule", { scheduleId: "any" }, null],
    ["is over the daily cap", { dailyCapMin: 30 }, "Was over the daily cap"],
  ])("when a block %s", (_name, parts, reason) => {
    const { result } = repaired({ todos: [todo("a", { estimateMin: 120, ...parts })] })
    const found = [...result.moves, ...result.removes].find((change) => change.blockId === "b1")?.reason
    expect(found?.split(";")[0] ?? null).toBe(reason)
  })

  it("moves a block out of a schedule it no longer fits", () => {
    const early = [block("b1", "a", at(5, "08:00"), at(5, "09:00"))]
    const { result } = repaired({ todos: [todo("a")], blocks: early })
    expect(result.moves[0].reason).toContain("Was outside its schedule")
  })

  it("moves a block out of a new meeting's buffer", () => {
    const { result } = repaired({ external: [meeting("early", at(4, "08:30"), at(4, "09:00"))] })
    expect(result.moves.find((move) => move.blockId === "b1")?.reason).toContain("Was in a meeting's buffer")
  })

  it.each(MODES)("%s removes a closed Todo's future blocks, pinned ones too", (mode) => {
    const blocks = [...two, block("pin", "a", at(6, "09:00"), at(6, "10:00"), { pinned: true, source: "person" })]
    const { result } = run({ ...input, todos: [todo("a", { closed: true })], blocks }, mode)
    expect(result.removes.map((removed) => [removed.blockId, removed.reason])).toEqual([
      ["b1", "Todo closed"],
      ["b2", "Todo closed"],
      ["pin", "Todo closed"],
    ])
  })

  it.each(MODES)("%s leaves the blocks of a Todo that is not auto-scheduled", (mode) => {
    const manual = { ...input, todos: [todo("a", { autoSchedule: false, estimateMin: 600, scheduleId: "gone" })] }
    expect(changes(run(manual, mode).result)).toEqual(untouched)
  })

  it.each(MODES)("%s moves the auto-scheduled block, not the one it cannot put back", (mode) => {
    const blocks = [block("auto", "auto", at(5, "09:00"), at(5, "10:00")), block("hand", "hand", at(5, "09:00"), at(5, "10:00"))]
    const todos = [todo("auto", { priority: 3 }), todo("hand", { autoSchedule: false, priority: 0 })]
    const { result } = run(snapshot({ todos, blocks }), mode)
    expect(touched(result)).toEqual(["auto"])
  })

  it("leaves a block whose Todo it was not told about", () => {
    expect(changes(place({ ...input, todos: [] }, MONDAY_8AM, "replan"))).toEqual(untouched)
  })
})

describe("progress and estimates (FR-014)", () => {
  const two = [block("b1", "a", at(4, "09:00"), at(4, "10:00")), block("b2", "a", at(5, "09:00"), at(5, "10:00"))]
  const after = (parts: Parameters<typeof todo>[1]) =>
    run(snapshot({ todos: [todo("a", { estimateMin: 120, ...parts })], blocks: two }))

  it("cuts the latest block down to what remains", () => {
    const { plan, result } = after({ progressMin: 30 })
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "5 09:00-09:30"])
    expect(result.moves[0].reason).toBe("Shortened: less work left")
  })

  it("removes every block once progress reaches the estimate", () => {
    const { result } = after({ progressMin: 150 })
    expect(result.removes.map((removed) => removed.reason)).toEqual(["Nothing left to schedule", "Nothing left to schedule"])
  })

  it("keeps a block with work marked done and places only the rest", () => {
    const done = [block("b1", "a", at(4, "09:00"), at(4, "10:00"), { doneMin: 30 })]
    const { plan } = run(snapshot({ todos: [todo("a", { estimateMin: 120, progressMin: 30 })], blocks: done }), "replan")
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "4 10:00-11:00"])
  })

  it("adds the difference when the estimate is raised", () => {
    const { result } = after({ estimateMin: 180 })
    expect(result.adds).toHaveLength(1)
    expect([result.moves, result.removes]).toEqual([[], []])
  })

  it("re-places a no-chunks Todo as one block", () => {
    const { plan } = after({ noChunks: true })
    expect(timesOf(plan, "a")).toEqual(["4 09:00-11:00"])
  })

  it("re-places all but the last block when the minimum chunk grows past them", () => {
    const halves = [4, 5, 6].map((day) => block(`b${day}`, "a", at(day, "09:00"), at(day, "09:30")))
    const { plan } = run(snapshot({ todos: [todo("a", { estimateMin: 90, minChunkMin: 60 })], blocks: halves }))
    expect(timesOf(plan, "a")).toEqual(["4 09:00-10:00", "6 09:00-09:30"])
  })
})
