import { describe, expect, it } from "vitest"

import type { PlacerSnapshot, PlacerTodo } from "../types.js"
import { at, block, run, snapshot, timesOf, todo } from "./fixtures.js"

/**
 * A repeating Todo's occurrence: 15 minutes, aimed at noon, on the schedule that runs every day. Its work is placed again each
 * time the calendar is read after its block ended unworked; that must not leave a block behind for every time it slid by.
 */
const feed = (parts: Partial<PlacerTodo> = {}): PlacerTodo =>
  todo("feed", { estimateMin: 15, noChunks: true, scheduleId: "any", preferred: { time: "12:00", flexMin: 60 }, ...parts })

/** The calendar ticking every 20 minutes between `from` and `to`, each tick placed on what the one before left. */
function ticks(input: PlacerSnapshot, from: string, to: string): { plan: PlacerSnapshot; moves: string[] } {
  const moves: string[] = []
  let plan = input
  for (let now = Date.parse(from); now <= Date.parse(to); now += 20 * 60_000) {
    const result = run(plan, "repair", new Date(now).toISOString())
    moves.push(...result.result.moves.map((move) => move.reason))
    plan = result.plan
  }
  return { plan, moves }
}

describe("a block that ended without being worked", () => {
  it("is taken by the placement of its work again, so a 15-minute Todo keeps one block through the day", () => {
    const { plan } = ticks(snapshot({ todos: [feed()] }), at(4, "08:00"), at(4, "16:20"))
    const own = timesOf(plan, "feed")
    expect(own).toHaveLength(1)
    // The last tick is 16:20 and the block it left is the next free 5 minutes after it, no earlier block behind it.
    expect(own[0]).toMatch(/^4 1[67]:/)
  })

  it("is one move, with the reason, and not a new block beside the old", () => {
    const input = snapshot({ todos: [feed()], blocks: [block("b1", "feed", at(4, "12:00"), at(4, "12:15"))] })
    const { result, plan } = run(input, "repair", at(4, "12:17"))
    expect(result.adds).toEqual([])
    expect(result.removes).toEqual([])
    expect(result.moves).toHaveLength(1)
    expect(result.moves[0]).toMatchObject({ blockId: "b1", start: at(4, "12:20"), end: at(4, "12:35") })
    expect(result.moves[0]!.reason).toMatch(/^Ended without being worked; /)
    expect(timesOf(plan, "feed")).toEqual(["4 12:20-12:35"])
  })

  it("holds for a Todo of several blocks: only the ones that lapsed are placed again", () => {
    const input = snapshot({
      todos: [todo("long", { estimateMin: 120, scheduleId: "any" })],
      blocks: [block("old", "long", at(4, "09:00"), at(4, "10:00")), block("next", "long", at(4, "13:00"), at(4, "14:00"))],
    })
    const { plan } = run(input, "repair", at(4, "10:30"))
    expect(timesOf(plan, "long")).toEqual(["4 10:30-11:30", "4 13:00-14:00"])
  })

  it("stays where the occurrence has no room left to place it again", () => {
    // The period of the occurrence ended with the afternoon: nothing can be placed after it, so the block is the record.
    const input = snapshot({
      todos: [feed({ avoid: [{ start: "1970-01-01T00:00:00.000Z", end: at(4, "00:00") }, { start: at(4, "13:00"), end: "2200-01-01T00:00:00.000Z" }] })],
      blocks: [block("b1", "feed", at(4, "12:00"), at(4, "12:15"))],
    })
    const { result, plan } = run(input, "repair", at(4, "16:00"))
    expect([result.adds, result.moves, result.removes]).toEqual([[], [], []])
    expect(timesOf(plan, "feed")).toEqual(["4 12:00-12:15"])
  })

  it("stays when part of it was marked done, or a person or a pin holds it", () => {
    const base = snapshot({ todos: [feed({ estimateMin: 30, noChunks: false })] })
    const kept = (parts: Parameters<typeof block>[4]) => {
      const input = { ...base, blocks: [block("b1", "feed", at(4, "12:00"), at(4, "12:15"), parts)] }
      const { result, plan } = run(input, "repair", at(4, "12:17"))
      return [result.removes, result.moves.map((move) => move.blockId), timesOf(plan, "feed")[0]]
    }
    expect(kept({ doneMin: 10 })).toEqual([[], [], "4 12:00-12:15"])
    expect(kept({ pinned: true, source: "person" })).toEqual([[], [], "4 12:00-12:15"])
    expect(kept({ source: "google", pinned: true })).toEqual([[], [], "4 12:00-12:15"])
  })

  it("changes nothing when read again at the same moment", () => {
    const input = snapshot({ todos: [feed()], blocks: [block("b1", "feed", at(4, "12:00"), at(4, "12:15"))] })
    const first = run(input, "repair", at(4, "12:17"))
    const again = run(first.plan, "repair", at(4, "12:17")).result
    expect([again.adds, again.moves, again.removes]).toEqual([[], [], []])
  })
})

/** Who last placed a block does not matter: a scheduler run that moves one makes it the run's (`source: "run"`), and it may lapse as any other. */
describe("a block a scheduler run placed that ended without being worked", () => {
  const lapsed = (id: string, day: number, from: string, to: string, parts: Parameters<typeof block>[4] = {}) =>
    block(id, "short", at(day, from), at(day, to), { source: "run", ...parts })
  const short = todo("short", { estimateMin: 20, noChunks: true, scheduleId: "any" })

  it.each(["repair", "replan"] as const)("%s gives its place to the work placed again", (mode) => {
    const { result, plan } = run(snapshot({ todos: [short], blocks: [lapsed("b1", 4, "09:00", "09:20")] }), mode, at(4, "10:00"))
    expect(result.adds).toEqual([])
    expect(result.moves.map((move) => move.blockId)).toEqual(["b1"])
    expect(result.moves[0]!.reason).toMatch(/^Ended without being worked; /)
    expect(timesOf(plan, "short")).toEqual(["4 10:00-10:20"])
  })

  it.each(["placer", "run", "person"] as const)("goes on the next pass when a block of the %s already holds the work", (source) => {
    const live = block("live", "short", at(5, "14:00"), at(5, "14:20"), { source, pinned: source === "person" })
    const old = [lapsed("b1", 4, "09:00", "09:20"), lapsed("b2", 4, "11:00", "11:20"), lapsed("b3", 5, "09:00", "09:20"), lapsed("b4", 5, "10:00", "10:20")]
    const { result, plan } = run(snapshot({ todos: [short], blocks: [...old, live] }), "repair", at(5, "12:00"))
    expect([result.adds, result.moves]).toEqual([[], []])
    expect(result.removes.map((gone) => [gone.blockId, gone.reason])).toEqual(old.map(({ id }) => [id, "Ended without being worked"]))
    expect(timesOf(plan, "short")).toEqual(["5 14:00-14:20"])
  })

  it.each([
    ["pinned", { pinned: true }],
    ["a person's", { source: "person" }],
    ["a fixed time's", { source: "fixed", pinned: true }],
    ["Google's", { source: "google", pinned: true }],
    ["partly worked", { doneMin: 5 }],
    ["put back once it was over", { record: true }],
  ] as const)("does not take one that is %s with it", (_name, parts) => {
    // A block of a fixed time is history while the Todo has a fixed time, whose own block then holds the work.
    const fixed = "source" in parts && parts.source === "fixed" ? { start: at(5, "14:00"), durationMin: 20 } : null
    const held = lapsed("held", 4, "09:00", "09:20", parts)
    for (const blocks of [[held], [held, block("live", "short", at(5, "14:00"), at(5, "14:20"))]]) {
      const { plan } = run(snapshot({ todos: [{ ...short, fixed }], blocks }), "repair", at(5, "12:00"))
      expect(plan.blocks.find((other) => other.id === "held")).toEqual(held)
    }
  })

  it("stays while some of the work has no time, and when no work is left", () => {
    const avoid = [{ start: "1970-01-01T00:00:00.000Z", end: at(4, "00:00") }, { start: at(4, "13:00"), end: "2200-01-01T00:00:00.000Z" }]
    const noRoom = snapshot({ todos: [{ ...short, avoid }], blocks: [lapsed("b1", 4, "12:00", "12:20")] })
    expect(timesOf(run(noRoom, "repair", at(4, "16:00")).plan, "short")).toEqual(["4 12:00-12:20"])
    const worked = snapshot({ todos: [{ ...short, progressMin: 20 }], blocks: [lapsed("b1", 4, "12:00", "12:20")] })
    expect(timesOf(run(worked, "repair", at(4, "16:00")).plan, "short")).toEqual(["4 12:00-12:20"])
  })

  it.each(["placer", "run"] as const)("stays where progress was recorded on the Todo and not on a block of the %s: it may have been worked", (source) => {
    const live = block("live", "long", at(5, "09:00"), at(5, "10:00"))
    const worked = block("worked", "long", at(4, "09:00"), at(4, "10:00"), { source })
    const long = todo("long", { estimateMin: 120, progressMin: 60, dailyCapMin: 60, scheduleId: "any" })
    const { result } = run(snapshot({ todos: [long], blocks: [worked, live] }), "repair", at(4, "10:02"))
    expect([result.adds, result.moves, result.removes]).toEqual([[], [], []])
  })

  it("goes where the progress is what its blocks were marked with", () => {
    const blocks = [lapsed("old", 4, "09:00", "09:20"), lapsed("part", 4, "11:00", "11:20", { doneMin: 5 }), block("live", "short", at(5, "14:00"), at(5, "14:15"))]
    const { result } = run(snapshot({ todos: [{ ...short, progressMin: 5 }], blocks }), "repair", at(5, "12:00"))
    expect(result.removes.map((gone) => gone.blockId)).toEqual(["old"])
  })

  it("stays while its Todo waits for a sprint, when nothing of it is planned again", () => {
    const pin = block("pin", "short", at(5, "14:00"), at(5, "14:20"), { source: "person", pinned: true })
    const waiting = { ...short, sprintWait: "carried" as const }
    const { result } = run(snapshot({ todos: [waiting], blocks: [lapsed("old", 4, "09:00", "09:20"), pin] }), "repair", at(5, "12:00"))
    expect(result.removes).toEqual([])
  })
})
