/** Time that opens after the calendar was placed is filled by the work after it, and nothing else moves. */

import { describe, expect, it } from "vitest"

import { placeSince, type OpenTime } from "../place.js"
import type { PlacerSnapshot } from "../types.js"
import { applied, at, block, busy, hard, meeting, schedule, snapshot, soft, timesOf, todo } from "./fixtures.js"

const MONDAY_10 = at(4, "10:00")

/** What was open on a calendar as it stood. */
const openOn = (input: PlacerSnapshot, now = MONDAY_10): OpenTime => placeSince(input, now, "repair", undefined).open

/** Repair `after`, knowing what was open on `before`. */
function since(before: PlacerSnapshot, after: PlacerSnapshot, now = MONDAY_10) {
  const result = placeSince(after, now, "repair", openOn(before, now))
  return { result, plan: applied(after, result) }
}

/** Three hour-long Todos from 10:00, the first under way. */
const day = (parts: Partial<PlacerSnapshot> = {}) => snapshot({
  todos: [todo("a"), todo("b"), todo("c")],
  blocks: [block("a1", "a", at(4, "10:00"), at(4, "11:00")), block("b1", "b", at(4, "11:00"), at(4, "12:00")), block("c1", "c", at(4, "12:00"), at(4, "13:00"))],
  ...parts,
})

/** The same day with the first block done and cut at 10:20. */
const doneAt1020 = (input: PlacerSnapshot): PlacerSnapshot => ({
  ...input,
  todos: input.todos.map((one) => (one.id === "a" ? { ...one, progressMin: 60 } : one)),
  blocks: input.blocks.map((one) => (one.id === "a1" ? { ...one, end: at(4, "10:20"), doneMin: 60 } : one)),
})

const NOW = at(4, "10:18")
const early = (parts: Partial<PlacerSnapshot> = {}) => since(day(parts), doneAt1020(day(parts)), NOW)

describe("work done early", () => {
  it("lets the rest of the day close up from now, inside the freeze window too", () => {
    const { plan, result } = early()
    expect([timesOf(plan, "a"), timesOf(plan, "b"), timesOf(plan, "c")]).toEqual([["4 10:00-10:20"], ["4 10:20-11:20"], ["4 11:20-12:20"]])
    expect(result.moves.map((move) => move.blockId)).toEqual(["b1", "c1"])
    expect(result.moves[0]!.reason).toMatch(/^Earlier time was freed; earliest free time/)
    expect([result.adds, result.removes]).toEqual([[], []])
  })

  it("changes nothing on a second look", () => {
    const { plan, result } = early()
    const again = placeSince(plan, NOW, "repair", result.open)
    expect([again.adds, again.moves, again.removes]).toEqual([[], [], []])
  })

  it("goes around a pinned block, and the work after it still comes forward", () => {
    const { plan } = early({
      blocks: [day().blocks[0]!, { ...day().blocks[1]!, pinned: true }, block("c1", "c", at(4, "12:00"), at(4, "12:30"))],
      todos: [todo("a"), todo("b"), todo("c", { estimateMin: 30 })],
    })
    expect([timesOf(plan, "b"), timesOf(plan, "c")]).toEqual([["4 11:00-12:00"], ["4 10:20-10:50"]])
  })

  it("cuts a block to fill time it does not fit in whole, as a placement would", () => {
    const { plan } = early({
      external: [meeting("m", at(4, "11:00"), at(4, "11:30"), { bufferAfterMin: 0 })],
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "11:30"), at(4, "13:30"))],
      todos: [todo("a"), todo("b", { estimateMin: 120 })],
    })
    expect(timesOf(plan, "b")).toEqual(["4 10:20-11:00", "4 11:30-12:50"])
  })

  it.each([
    ["kept in one block", { noChunks: true }],
    ["cut no smaller than an hour", { minChunkMin: 60 }],
    ["not to start before the afternoon", { start: { at: at(4, "11:30") } }],
    ["no longer auto-scheduled", { autoSchedule: false }],
    ["aimed at a time of day", { preferred: { time: "11:30", flexMin: 30 } }],
  ])("leaves work %s where it is when the time does not suit it", (_why, fields) => {
    const { plan } = early({
      external: [meeting("m", at(4, "11:00"), at(4, "11:30"), { bufferAfterMin: 0 })],
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "11:30"), at(4, "13:30"))],
      todos: [todo("a"), todo("b", { estimateMin: 120, ...fields })],
    })
    expect(timesOf(plan, "b")).toEqual(["4 11:30-13:30"])
  })

  it("keeps the gap between blocks, a meeting's buffer and a break that is owed", () => {
    const gap = early({ buffers: { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 10, breakAfterMin: null, breakMin: null } })
    expect(timesOf(gap.plan, "b")).toEqual(["4 10:30-11:30"])
    const buffer = early({
      buffers: { beforeMeetingMin: 15, afterMeetingMin: 15, betweenBlocksMin: 0, breakAfterMin: null, breakMin: null },
      external: [meeting("m", at(4, "13:30"), at(4, "14:00"))],
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "14:15"), at(4, "15:15"), { pinned: true }), block("c1", "c", at(4, "15:15"), at(4, "16:15"))],
    })
    expect(timesOf(buffer.plan, "c")).toEqual(["4 10:20-11:20"])
    const rest = early({
      buffers: { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 0, breakAfterMin: 60, breakMin: 15 },
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "11:15"), at(4, "12:15"))],
      todos: [todo("a"), todo("b")],
    })
    expect(timesOf(rest.plan, "b")).toEqual(["4 10:35-11:35"])
  })

  it("keeps to a daily cap", () => {
    const { plan } = early({
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "13:00"), at(4, "14:00"), { pinned: true }), block("b2", "b", at(5, "09:00"), at(5, "10:00"))],
      todos: [todo("a"), todo("b", { estimateMin: 120, dailyCapMin: 60 })],
    })
    expect(timesOf(plan, "b")).toEqual(["4 13:00-14:00", "5 09:00-10:00"])
  })

  it("brings work back from another day, and from the evening a hard deadline had sent it to", () => {
    const later = early({ blocks: [day().blocks[0]!, block("b1", "b", at(5, "09:00"), at(5, "10:00"))], todos: [todo("a"), todo("b")] })
    expect(timesOf(later.plan, "b")).toEqual(["4 10:20-11:20"])
    const evening = early({
      external: [meeting("m", at(4, "11:30"), at(4, "17:30"))],
      blocks: [day().blocks[0]!, block("b1", "b", at(4, "18:00"), at(4, "19:00"))],
      todos: [todo("a"), todo("b", { deadline: hard(at(4, "23:00")) })],
    })
    expect(timesOf(evening.plan, "b")).toEqual(["4 10:20-11:20"])
  })

  it("leaves a gap that was there before alone, and stops at it", () => {
    const { plan } = early({ blocks: [day().blocks[0]!, block("b1", "b", at(4, "11:00"), at(4, "12:00"), { pinned: true }), block("c1", "c", at(4, "15:00"), at(4, "16:00"), { source: "run" })],
      todos: [todo("a"), todo("b"), todo("c", { minChunkMin: 60 })] })
    // Forty minutes opened; the hour from 12:00 has been open all along, and a run chose 15:00.
    expect(timesOf(plan, "c")).toEqual(["4 15:00-16:00"])
  })

  it("does nothing for a caller that does not say what was open before, nor in a re-plan", () => {
    const after = doneAt1020(day())
    expect(placeSince(after, NOW, "repair", undefined).moves).toEqual([])
    const replanned = placeSince(after, NOW, "replan", openOn(day(), NOW))
    expect(replanned.moves.every((move) => move.reason.startsWith("Re-planned"))).toBe(true)
  })
})

describe("a Todo finished while its block is under way", () => {
  const finished = (parts: Partial<PlacerSnapshot> = {}) => {
    const input = day(parts)
    return since(input, { ...input, todos: input.todos.map((one) => (one.id === "a" ? { ...one, closed: true, finished: true as const } : one)) }, NOW)
  }

  it("ends the block now, keeps it as the record, and closes the day up", () => {
    const { plan, result } = finished()
    expect([timesOf(plan, "a"), timesOf(plan, "b"), timesOf(plan, "c")]).toEqual([["4 10:00-10:20"], ["4 10:20-11:20"], ["4 11:20-12:20"]])
    expect(result.moves.find((move) => move.blockId === "a1")!.reason).toBe("Its Todo was finished early")
  })

  it("does so for a pinned block and a fixed time", () => {
    const pinned = finished({ blocks: [{ ...day().blocks[0]!, pinned: true }, day().blocks[1]!, day().blocks[2]!] })
    expect(timesOf(pinned.plan, "a")).toEqual(["4 10:00-10:20"])
    const fixed = finished({
      todos: [todo("a", { fixed: { start: at(4, "10:00"), durationMin: 60 } }), todo("b"), todo("c")],
      blocks: [{ ...day().blocks[0]!, source: "fixed", pinned: true }, day().blocks[1]!, day().blocks[2]!],
    })
    expect([timesOf(fixed.plan, "a"), timesOf(fixed.plan, "b")]).toEqual([["4 10:00-10:20"], ["4 10:20-11:20"]])
  })

  it("leaves the block of a Todo only planned on another calendar now", () => {
    const input = day()
    const { plan } = since(input, { ...input, todos: input.todos.map((one) => (one.id === "a" ? { ...one, closed: true } : one)) }, NOW)
    expect(timesOf(plan, "a")).toEqual(["4 10:00-11:00"])
  })
})

it("keeps a fixed block that was done early at the length it was worked", () => {
  const input = day({
    todos: [todo("a", { fixed: { start: at(4, "10:00"), durationMin: 60 } }), todo("b"), todo("c")],
    blocks: [{ ...day().blocks[0]!, source: "fixed", pinned: true }, day().blocks[1]!, day().blocks[2]!],
  })
  const { plan } = since(input, doneAt1020(input), NOW)
  expect([timesOf(plan, "a"), timesOf(plan, "b")]).toEqual([["4 10:00-10:20"], ["4 10:20-11:20"]])
})

describe("anything else that opens time", () => {
  const rest = { todos: [todo("b"), todo("c")], blocks: [day().blocks[1]!, day().blocks[2]!] }

  it.each<[string, Partial<PlacerSnapshot>]>([
    ["a meeting", { external: [meeting("m", at(4, "10:00"), at(4, "11:00"), { bufferAfterMin: 0 })] }],
    ["busy time", { busy: [busy("x", at(4, "10:00"), at(4, "11:00"), { bufferAfterMin: 0 })] }],
    ["a day's shorter hours", { overrides: [{ date: "2027-01-04", kind: "start_later", ranges: [["11:00", "17:30"]] }] }],
    ["shorter work hours", { schedules: [schedule("work", ["mon", "tue", "wed", "thu", "fri"], ["11:00", "17:30"])] }],
    ["another Todo's block", { todos: [todo("z"), ...rest.todos], blocks: [block("z1", "z", at(4, "10:00"), at(4, "11:00")), ...rest.blocks] }],
  ])("closes the day up when %s goes", (_what, was) => {
    const { plan } = since(snapshot({ ...rest, ...was }), snapshot(rest))
    expect([timesOf(plan, "b"), timesOf(plan, "c")]).toEqual([["4 10:00-11:00"], ["4 11:00-12:00"]])
  })

  it("fills the buffer a meeting had needed, with the meeting's own time", () => {
    const was = snapshot({ ...rest, external: [meeting("m", at(4, "10:00"), at(4, "10:50"))] })
    const { plan } = since(was, snapshot(rest))
    expect([timesOf(plan, "b"), timesOf(plan, "c")]).toEqual([["4 10:00-11:00"], ["4 11:00-12:00"]])
    // The later half has only the buffer's ten minutes and what the first left: no hole is left between them.
    const after = snapshot({ todos: [todo("p", { estimateMin: 45 }), todo("b")], blocks: [block("p1", "p", at(4, "10:00"), at(4, "10:45")), block("b1", "b", at(4, "11:40"), at(4, "12:40"))] })
    expect(timesOf(since({ ...after, external: [meeting("m", at(4, "10:45"), at(4, "11:30"))] }, after).plan, "b")).toEqual(["4 10:45-11:45"])
  })

  it("makes one block again of work a meeting had cut in two", () => {
    const cut = snapshot({ todos: [todo("b")], blocks: [block("b1", "b", at(4, "10:00"), at(4, "10:30")), block("b2", "b", at(4, "11:10"), at(4, "11:40"))] })
    const { plan, result } = since({ ...cut, external: [meeting("m", at(4, "10:30"), at(4, "11:00"))] }, cut)
    expect(timesOf(plan, "b")).toEqual(["4 10:00-11:00"])
    expect([result.moves.map((move) => move.blockId), result.removes.map((removed) => removed.blockId)]).toEqual([["b1"], ["b2"]])
    // Not with a part somebody pinned.
    const pinned = { ...cut, blocks: [{ ...cut.blocks[0]!, pinned: true }, cut.blocks[1]!] }
    expect(timesOf(since({ ...pinned, external: [meeting("m", at(4, "10:30"), at(4, "11:00"))] }, pinned).plan, "b")).toEqual(["4 10:00-10:30", "4 10:30-11:00"])
  })

  it("gives the time first to work that has none, and closes up after it", () => {
    const input = { ...rest, todos: [...rest.todos, todo("late", { deadline: soft(at(4, "11:00")) })] }
    const { plan } = since(snapshot({ ...rest, busy: [busy("x", at(4, "10:00"), at(4, "11:00"), { bufferAfterMin: 0 })] }), snapshot(input))
    expect([timesOf(plan, "late"), timesOf(plan, "b")]).toEqual([["4 10:00-11:00"], ["4 11:00-12:00"]])
  })
})

/**
 * Work that slides up may end closer behind a Todo aimed at a time of day than a placement of that Todo would leave: in the gap,
 * which a hard deadline may use, or in a break that is owed. The aimed work then moves again and the other slides after it. All of
 * that is one repair's.
 */
describe("work that slides up to a Todo aimed at a time of day", () => {
  const aimed = (parts: Parameters<typeof todo>[1]) => todo("a", { preferred: { time: "13:00", flexMin: 120 }, ...parts })
  const none = { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 10, breakAfterMin: null, breakMin: null }

  it.each([
    ["the gap, for a hard deadline", {
      buffers: none,
      todos: [aimed({ estimateMin: 300 }), todo("b", { deadline: hard(at(4, "22:00")) })],
      blocks: [block("a1", "a", at(4, "12:20"), at(4, "17:20")), block("b1", "b", at(4, "17:30"), at(4, "18:30"))],
      opening: [meeting("m", at(4, "17:20"), at(4, "17:30"))],
    }, [["4 11:20-16:20"], ["4 16:30-17:30"]]],
    ["a break that is owed, being work that is not cut", {
      buffers: { ...none, breakAfterMin: 90, breakMin: 15 },
      todos: [aimed({ estimateMin: 120 }), todo("b", { estimateMin: 120, noChunks: true })],
      blocks: [block("a1", "a", at(4, "12:15"), at(4, "12:45")), block("a2", "a", at(4, "13:00"), at(4, "14:30")), block("b1", "b", at(4, "15:30"), at(4, "17:30"))],
      opening: [meeting("m", at(4, "14:30"), at(4, "15:30"))],
    }, [["4 11:55-12:45", "4 13:00-14:10"], ["4 14:20-16:20"]]],
  ])("into %s, leaves the next repair nothing to move", (_room, { opening, ...parts }, settled) => {
    const { plan, result } = since(snapshot({ ...parts, external: opening }), snapshot(parts), at(4, "08:00"))
    expect([timesOf(plan, "a"), timesOf(plan, "b")]).toEqual(settled)
    const again = placeSince(plan, at(4, "08:00"), "repair", result.open)
    expect([again.adds, again.moves, again.removes]).toEqual([[], [], []])
  })

  it("leaves what another calendar holds out of the passes that follow", () => {
    const parts = {
      buffers: none,
      todos: [aimed({ estimateMin: 300 }), todo("b", { deadline: hard(at(4, "22:00")) }), todo("c", { keepsHandPlaced: true })],
      blocks: [block("a1", "a", at(4, "12:20"), at(4, "17:20")), block("b1", "b", at(4, "17:30"), at(4, "18:30"))],
      elsewhere: [block("c1", "c", at(5, "10:00"), at(5, "11:00"), { source: "person", pinned: true })],
    }
    const { plan, result } = since(snapshot({ ...parts, external: [meeting("m", at(4, "17:20"), at(4, "17:30"))] }), snapshot(parts), at(4, "08:00"))
    expect(plan.blocks.filter((other) => other.todoId === "c")).toEqual([])
    expect(result.days.find((day) => day.date === "2027-01-05")?.plannedMin).toBe(60)
  })

  it.each([["09:00", "09:30"], ["09:30", "09:00"]])("does not keep aimed work beside another (at %s) from a free time that suits it", (own, other) => {
    const half = (start: string) => [at(4, start), at(4, start === "09:00" ? "09:30" : "10:00")] as const
    const parts = {
      buffers: { beforeMeetingMin: 0, afterMeetingMin: 0, betweenBlocksMin: 0, breakAfterMin: 90, breakMin: 15 },
      todos: [todo("a", { preferred: { time: "16:00", flexMin: 30 } }), todo("b", { estimateMin: 30 })],
      external: [meeting("m", at(4, "10:00"), at(4, "17:30"))],
      blocks: [block("a1", "a", ...half(own)), block("b1", "b", ...half(other)), block("a2", "a", at(5, "10:00"), at(5, "10:30"))],
    }
    const { plan } = since(snapshot(parts), snapshot(parts), at(4, "08:00"))
    expect(timesOf(plan, "a")).toContain("5 16:00-16:30")
  })
})
