import { describe, expect, it } from "vitest"
import { nextPeriodStart, runningPeriodStart, type SeriesRule } from "../../series-rule.js"
import { addDays, startOfDay } from "../../time.js"
import { place } from "../place.js"
import type { PlacerDate, PlacerResult } from "../types.js"
import { ANY, at, block, schedule, snapshot, todo, WORK } from "./fixtures.js"

/**
 * A repeating Todo's deadline is its period's last day, kept as a whole day so that it reads as that day. To the placer
 * it is the instant the period ends, as `calendar_occurrences.due_at` is: naming the day changes nothing it decides.
 */

let seed = 7
const below = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
const pick = <T,>(list: readonly T[]): T => list[below(list.length)]!

const RULES: ReadonlyArray<readonly [string, SeriesRule]> = [
  ["daily", { freq: "daily", interval: 1 }],
  ["every three days", { freq: "daily", interval: 3 }],
  ["weekly from Monday", { freq: "weekly", interval: 1, days: ["mon"] }],
  ["weekly from Saturday", { freq: "weekly", interval: 1, days: ["sat"] }],
  ["each working day", { freq: "weekly", interval: 1, days: ["mon", "tue", "wed", "thu", "fri"] }],
  ["every two weeks", { freq: "weekly", interval: 2, days: ["mon"] }],
]
const FIRST = "2026-12-28"
const WEEKENDS = schedule("weekends", ["sat", "sun"], ["10:00", "16:00"])

/** All it decided, but for how a reason words the deadline. */
const decided = ({ adds, moves, removes, unplaced, deadlines, days }: PlacerResult) => ({
  adds: adds.map(({ todoId, start, end }) => ({ todoId, start, end })), moves: moves.map(({ blockId, start, end }) => ({ blockId, start, end })),
  removes: removes.map(({ blockId }) => blockId), unplaced: unplaced.map(({ todoId }) => todoId),
  deadlines: deadlines.map(({ todoId, state, dueAt, shortfallMin }) => ({ todoId, state, dueAt, shortfallMin })), days,
})

/** The same occurrence among the same random work, given its dates as instants and as days. */
function bothWays(rule: SeriesRule) {
  const timeZone = pick(["UTC", "Europe/Berlin", "America/New_York", "Asia/Tokyo"])
  const today = addDays("2027-01-04", below(12))
  const start = runningPeriodStart(rule, FIRST, today)
  const next = nextPeriodStart(rule, FIRST, start) ?? addDays(start, 1)
  const instant = (date: string) => new Date(startOfDay(date, timeZone)).toISOString()
  const kinds = ["soft", "hard"] as const
  const kind = pick(kinds)
  const others = Array.from({ length: below(4) }, (_, index) => todo(`other-${index}`, {
    scheduleId: pick(["work", "any"]), estimateMin: 60 * (1 + below(7)), priority: below(4),
    deadline: below(2) ? { due: { at: instant(addDays(next, below(5) - 2)) }, kind: pick(kinds) } : null,
  }))
  const placed = others.slice(0, 2).map(({ id }, index) => block(`wb-${id}`, id, instant(addDays(today, 1 + index)).replace(/T.*/, "T10:00:00.000Z"), instant(addDays(today, 1 + index)).replace(/T.*/, "T11:00:00.000Z")))
  const own = { scheduleId: pick(["work", "any", "weekends"]), estimateMin: 30 * (1 + below(12)), periodStart: start }
  const settings = { ...snapshot().settings, warnMarginDays: pick([{ soft: 1, hard: 2 }, { soft: 0, hard: 1 }, { soft: 3, hard: 5 }]) }
  const now = new Date(startOfDay(today, timeZone) + below(22) * 3_600_000).toISOString()
  const run = (from: PlacerDate, due: PlacerDate) => decided(place(snapshot({
    timeZone, settings, blocks: placed, schedules: [WORK, ANY, WEEKENDS], todos: [todo("occurrence", { ...own, start: from, deadline: { due, kind } }), ...others],
  }), now, "repair"))
  return [run({ at: instant(start) }, { at: instant(next) }), run({ date: start }, { date: addDays(next, -1) })] as const
}

describe("a repeating Todo's deadline as its period's last day", () => {
  it.each(RULES)("is placed, warned of and due as the instant the period ends: %s", (_name, rule) => {
    for (let round = 0; round < 120; round++) {
      const [asInstant, asDay] = bothWays(rule)
      expect(asDay).toEqual(asInstant)
    }
  })

  it("still warns of a weekly one from Monday whose work is placed on Friday, though it is due on Sunday (plan call C42)", () => {
    const friday = block("wb", "weekly", at(8, "09:00"), at(8, "10:00"), { pinned: true })
    const stateOf = (periodStart?: string) => place(snapshot({
      blocks: [friday], todos: [todo("weekly", { periodStart, deadline: { due: { date: "2027-01-10" }, kind: "soft" } })],
    }), at(8, "08:00"), "repair").deadlines[0]!.state
    expect(stateOf("2027-01-04")).toBe("at_risk")
    // Any other Todo due that Sunday keeps the rule it had.
    expect(stateOf()).toBe("on_track")
  })
})
