import { describe, expect, it } from "vitest"

import type { PlacerDate, PlacerTodo } from "../types.js"
import { at, block, busy, hard, meeting, run, snapshot, soft, stateOf, timesOf, todo } from "./fixtures.js"

/** One pinned block ending at `end`, so the margin is measured against a known time. */
function endingAt(end: string, start: string, parts: Partial<PlacerTodo>) {
  const pin = block("pin", "a", start, end, { pinned: true, source: "person" })
  const input = snapshot({ todos: [todo("a", parts)], blocks: [pin] })
  return stateOf(run(input).result, "a")
}

describe("deadline states (FR-032)", () => {
  // Due Thursday 14th 17:00: one working day before is Wednesday 17:00, two is Tuesday 17:00.
  it.each([
    ["13 16:55", at(13, "15:55"), at(13, "16:55"), soft(at(14, "17:00")), "on_track"],
    ["13 17:00", at(13, "16:00"), at(13, "17:00"), soft(at(14, "17:00")), "on_track"],
    ["13 17:05", at(13, "16:05"), at(13, "17:05"), soft(at(14, "17:00")), "at_risk"],
    ["14 17:00", at(14, "16:00"), at(14, "17:00"), soft(at(14, "17:00")), "at_risk"],
    ["14 17:05", at(14, "16:05"), at(14, "17:05"), soft(at(14, "17:00")), "will_miss"],
    ["12 17:00 (hard)", at(12, "16:00"), at(12, "17:00"), hard(at(14, "17:00")), "on_track"],
    ["12 17:05 (hard)", at(12, "16:05"), at(12, "17:05"), hard(at(14, "17:00")), "at_risk"],
  ])("work ending %s", (_name, start, end, deadline, expected) => {
    expect(endingAt(end, start, { deadline })).toBe(expected)
  })

  it.each([
    // Due Monday 11th: the working day before is Friday the 8th.
    [at(8, "11:00"), at(8, "12:00"), soft(at(11, "12:00")), "on_track"],
    [at(8, "11:05"), at(8, "12:05"), soft(at(11, "12:00")), "at_risk"],
    // A whole day due Friday: one working day before is the end of Thursday.
    [at(7, "16:30"), at(7, "17:30"), { due: { date: "2027-01-08" }, kind: "soft" as const }, "on_track"],
    [at(8, "09:00"), at(8, "10:00"), { due: { date: "2027-01-08" }, kind: "soft" as const }, "at_risk"],
  ])("counts the margin in working days", (start, end, deadline, expected) => {
    expect(endingAt(end, start, { deadline })).toBe(expected)
  })

  it("does not count a day of time off as a working day", () => {
    const pin = block("pin", "a", at(7, "09:00"), at(7, "10:00"), { pinned: true, source: "person" })
    const input = snapshot({ todos: [todo("a", { deadline: soft(at(8, "09:00")) })], blocks: [pin] })
    expect(stateOf(run(input).result, "a")).toBe("at_risk")
    const leave = busy("leave", at(7, "00:00"), at(8, "00:00"), { allDay: true })
    // With Thursday off the margin reaches back to Wednesday 09:00, and Thursday's pin is later still.
    expect(stateOf(run({ ...input, busy: [leave] }).result, "a")).toBe("at_risk")
    const early = { ...pin, start: at(6, "09:00"), end: at(6, "10:00") }
    expect(stateOf(run({ ...input, blocks: [early] }).result, "a")).toBe("on_track")
  })

  const date = (day: number): string => `2027-01-${String(day).padStart(2, "0")}`
  // Its period ends as the next one starts: as that instant, and as the whole day before it, which is what it is made with.
  describe.each<[string, (to: number) => PlacerDate]>([
    ["due at its period's end", (to) => ({ at: at(to, "00:00") })],
    ["due on its period's last day", (to) => ({ date: date(to - 1) })],
  ])("a repeating Todo's occurrence (plan call C42), %s", (_name, end) => {
    const occurrence = (from: number, to: number, parts: Partial<PlacerTodo> = {}): Partial<PlacerTodo> =>
      ({ start: { at: at(from, "00:00") }, deadline: { due: end(to), kind: "soft" }, periodStart: date(from), ...parts })
    const states = (parts: Partial<PlacerTodo>, now?: string) => {
      const { result } = run(snapshot({ todos: [todo("a", parts)] }), "repair", now)
      return [stateOf(result, "a"), result.atRisk.filter((item) => item.kind === "deadline").length]
    }

    it("does not warn for a daily one that fits in its day, soft or hard, where the same Todo made by hand warns", () => {
      expect(states(occurrence(5, 6))).toEqual(["on_track", 0])
      expect(states(occurrence(5, 6, { deadline: { due: end(6), kind: "hard" } }))).toEqual(["on_track", 0])
      expect(states(occurrence(5, 6, { periodStart: undefined }))).toEqual(["at_risk", 1])
    })

    it("still warns for a daily one that does not fit, or is late already", () => {
      expect(states(occurrence(5, 6, { estimateMin: 600 }))).toEqual(["will_miss", 1])
      expect(states(occurrence(4, 5), at(5, "08:00"))).toEqual(["missed", 1])
    })

    it("still warns for a weekly one whose last block ends inside the margin", () => {
      // Due at the end of Sunday the 10th: one working day before is the start of Friday the 8th.
      expect(endingAt(at(7, "10:00"), at(7, "09:00"), occurrence(4, 11))).toBe("on_track")
      expect(endingAt(at(8, "10:00"), at(8, "09:00"), occurrence(4, 11))).toBe("at_risk")
    })
  })

  it("is missed from the deadline's own minute", () => {
    const input = snapshot({ todos: [todo("a", { deadline: soft(at(4, "08:00")) })] })
    expect(run(input).result.deadlines).toMatchObject([{ state: "missed", shortfallMin: 60 }])
    expect(stateOf(run(input, "repair", at(4, "07:55")).result, "a")).toBe("will_miss")
  })

  it("counts the minutes that do not fit before the deadline", () => {
    const input = snapshot({ todos: [todo("a", { estimateMin: 600, deadline: soft(at(4, "17:30")) })] })
    expect(run(input).result.deadlines).toMatchObject([{ state: "will_miss", shortfallMin: 90 }])
  })

  it("reads states from a replan, not from where repair had to put the work", () => {
    const filler = block("b1", "filler", at(4, "09:00"), at(4, "17:30"))
    const input = snapshot({
      todos: [todo("filler", { estimateMin: 510 }), todo("urgent", { estimateMin: 120, deadline: soft(at(5, "09:00")) })],
      blocks: [filler],
      settings: { ...snapshot().settings, warnMarginDays: { soft: 0, hard: 0 } },
    })
    const { result, plan } = run(input)
    // Repair leaves the filler, so the urgent work lands after its deadline...
    expect(timesOf(plan, "urgent")).toEqual(["5 09:00-11:00"])
    // ...but a re-plan would meet it, so no warning.
    expect(stateOf(result, "urgent")).toBe("on_track")
    expect(result.atRisk.filter((item) => item.kind === "deadline")).toEqual([])
  })

  it("does not cry miss over a deadline past the horizon with room to spare", () => {
    // 100 hours is more than the 14 days hold, but not more than the five weeks to the deadline.
    const far = todo("a", { estimateMin: 6000, deadline: soft("2027-02-10T17:30:00.000Z") })
    const { result } = run(snapshot({ todos: [far] }))
    expect(stateOf(result, "a")).toBe("on_track")
    expect(result.unplaced).toMatchObject([{ todoId: "a", why: "beyond_horizon" }])
    expect(result.atRisk).toEqual([])
    expect(stateOf(run(snapshot({ todos: [{ ...far, estimateMin: 60000 }] })).result, "a")).toBe("will_miss")
  })

  it("gives no state to a Todo the calendar was never used on, or a closed one", () => {
    const deadline = soft(at(4, "07:00"))
    const todos = [
      todo("plain", { autoSchedule: false, estimateMin: null, deadline }),
      todo("closed", { closed: true, deadline }),
      todo("estimated", { autoSchedule: false, deadline }),
    ]
    expect(run(snapshot({ todos })).result.deadlines.map((status) => status.todoId)).toEqual(["estimated"])
  })
})

describe("why a Todo is at risk (FR-033)", () => {
  it("accounts for every minute of the schedule before the deadline", () => {
    const input = snapshot({
      busy: [busy("errand", at(4, "09:00"), at(4, "10:00"))],
      external: [meeting("planning", at(4, "11:00"), at(4, "12:00"))],
      todos: [
        todo("a", { estimateMin: 480, deadline: soft(at(4, "17:30")) }),
        todo("first", { estimateMin: 120, deadline: soft(at(4, "14:00")) }),
        todo("held", { autoSchedule: false }),
      ],
      blocks: [block("pin", "held", at(4, "16:00"), at(4, "17:00"), { pinned: true, source: "person" })],
    })
    const why = run(input).result.deadlines.find((status) => status.todoId === "a")!.why!
    // 08:00 to 17:30 leaves 09:00 to 17:30, 510 minutes, of the schedule.
    expect(why).toEqual({
      neededMin: 480,
      freeMin: 190,
      taken: { offMin: 0, busyMin: 120, bufferMin: 20, pinnedMin: 60, todos: [{ todoId: "first", min: 120 }] },
      text: "Needs 8h before Mon 4 Jan 17:30, 3h 10m free",
    })
  })

  it("names a whole-day deadline as the end of its day", () => {
    const input = snapshot({ todos: [todo("a", { estimateMin: 900, deadline: { due: { date: "2027-01-04" }, kind: "soft" } })] })
    expect(run(input).result.deadlines[0].why?.text).toBe("Needs 15h before the end of Mon 4 Jan, 8h 30m free")
  })
})

describe("day load (FR-035)", () => {
  const loaded = (minutes: number) => {
    const pin = block("pin", "a", at(4, "09:00"), new Date(Date.parse(at(4, "09:00")) + minutes * 60_000).toISOString(), {
      pinned: true,
    })
    const input = snapshot({
      external: [meeting("m", at(4, "16:00"), at(4, "17:30"))],
      todos: [todo("a", { autoSchedule: false })],
      blocks: [pin],
    })
    return run(input).result.days[0]
  }

  // The day's free time is 8.5 h less a 90-minute meeting: 420 minutes.
  it.each([
    [355, 85, "near"],
    [350, 83, "ok"],
    [420, 100, "near"],
    [425, 101, "over"],
  ])("%i planned minutes", (plannedMin, loadPercent, level) => {
    expect(loaded(plannedMin)).toEqual({ date: "2027-01-04", freeMin: 420, plannedMin, loadPercent, level })
  })

  it("covers the horizon and measures no percentage on a day with no hours", () => {
    const pin = block("pin", "a", at(9, "09:00"), at(9, "10:00"), { pinned: true })
    const { days } = run(snapshot({ todos: [todo("a", { autoSchedule: false })], blocks: [pin] })).result
    expect(days).toHaveLength(14)
    expect(days[5]).toEqual({ date: "2027-01-09", freeMin: 0, plannedMin: 60, loadPercent: null, level: "over" })
    expect(days[6]).toEqual({ date: "2027-01-10", freeMin: 0, plannedMin: 0, loadPercent: null, level: "ok" })
  })
})
