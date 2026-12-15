import { describe, expect, it } from "vitest"

import { expandBusy, place } from "../place.js"
import type { PlacerBusyBlock } from "../types.js"
import { formatDuration, toInstant, toMin, Zone } from "../../time.js"
import { ANY, at, block, busy, hard, meeting, run, schedule, snapshot, timesOf, todo } from "./fixtures.js"

const hours = (minutes: number) => todo("a", { estimateMin: minutes })

describe("free time", () => {
  it("starts at the next 5-minute step inside the schedule", () => {
    const { plan } = run(snapshot({ todos: [hours(60)] }), "repair", "2027-01-04T09:02:30.000Z")
    expect(timesOf(plan, "a")).toEqual(["4 09:05-10:05"])
  })

  it("leaves busy blocks and meetings free, with the buffer after each", () => {
    const input = snapshot({
      todos: [hours(120)],
      busy: [busy("school", at(4, "09:30"), at(4, "10:00"))],
      external: [meeting("sync", at(4, "11:00"), at(4, "12:00"))],
    })
    // The half hour before the school run is exactly the minimum chunk.
    expect(timesOf(run(input).plan, "a")).toEqual(["4 09:00-09:30", "4 10:10-11:00", "4 12:10-12:50"])
  })

  it("takes an event's own buffers over the configured ones", () => {
    const input = snapshot({
      todos: [hours(60)],
      external: [meeting("site-visit", at(4, "10:30"), at(4, "11:00"), { bufferBeforeMin: 45, bufferAfterMin: 0 })],
    })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 09:00-09:45", "4 11:00-11:15"])
  })

  it("is not blocked by an ignored or a free event", () => {
    const input = snapshot({
      todos: [hours(60)],
      external: [
        meeting("ignored", at(4, "09:00"), at(4, "12:00"), { ignored: true }),
        meeting("free", at(4, "09:00"), at(4, "12:00"), { busy: false }),
      ],
    })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 09:00-10:00"])
  })

  it("places around a pinned block", () => {
    const pin = block("pin", "other", at(4, "09:00"), at(4, "12:00"), { pinned: true, source: "person" })
    const input = snapshot({ todos: [hours(60), todo("other", { autoSchedule: false })], blocks: [pin] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 12:00-13:00"])
  })

  it("places nothing on a day off, or on a day of time off", () => {
    const off = snapshot({ todos: [hours(60)], overrides: [{ date: "2027-01-04", kind: "off", ranges: [] }] })
    expect(timesOf(run(off).plan, "a")).toEqual(["5 09:00-10:00"])
    const leave = snapshot({ todos: [hours(60)], busy: [busy("leave", at(4, "00:00"), at(6, "00:00"), { allDay: true })] })
    expect(timesOf(run(leave).plan, "a")).toEqual(["6 09:00-10:00"])
  })

  it("keeps a day override to its date, on every schedule", () => {
    const overrides = [{ date: "2027-01-04", kind: "start_later" as const, ranges: [["11:00", "17:30"] as const] }]
    const input = snapshot({ overrides, todos: [todo("a", { estimateMin: 600, scheduleId: "any" })] })
    // "Any time" opens at 07:00; the override keeps the 4th to 11:00 onwards and leaves the 5th alone.
    expect(timesOf(run(input).plan, "a")).toEqual(["4 11:00-17:30", "5 07:00-10:30"])
  })

  it("does not let a hard deadline into hours an override took away", () => {
    const overrides = [{ date: "2027-01-04", kind: "stop_early" as const, ranges: [["09:00", "12:00"] as const] }]
    const input = snapshot({ overrides, todos: [todo("a", { estimateMin: 240, deadline: hard(at(4, "20:00")) })] })
    const { result, plan } = run(input)
    expect(timesOf(plan, "a")).toEqual(["4 09:00-12:00", "5 09:00-10:00"])
    expect(result.atRisk).toContainEqual({ kind: "deadline", todoId: "a", state: "will_miss", shortfallMin: 60 })
  })

  it("reads a schedule in its own zone", () => {
    const eastern = { ...schedule("eastern", ["mon"], ["09:00", "10:00"]), timeZone: "America/New_York" }
    const input = snapshot({ schedules: [eastern], defaultScheduleId: "eastern", todos: [hours(60)] })
    expect(timesOf(run(input).plan, "a")).toEqual(["4 14:00-15:00"])
  })

  it("reports a Todo whose schedule does not exist", () => {
    const { result } = run(snapshot({ todos: [todo("a", { scheduleId: "gone" })] }))
    expect(result.adds).toEqual([])
    expect(result.unplaced).toEqual([{ todoId: "a", min: 60, why: "no_schedule" }])
  })
})

describe("repeating busy blocks", () => {
  const zone = new Zone("UTC")
  const window = { start: toMin(at(4, "00:00")), end: toMin("2027-04-05T00:00:00.000Z") }
  const startsOf = (repeat: PlacerBusyBlock["repeat"]) =>
    expandBusy([busy("r", at(4, "15:00"), at(4, "15:30"), { repeat })], zone, window).map((time) => toInstant(time.start).slice(0, 10))

  it("repeats daily until its last date", () => {
    expect(startsOf({ freq: "daily", interval: 2, until: "2027-01-08" })).toEqual(["2027-01-04", "2027-01-06", "2027-01-08"])
  })

  it("repeats every other week on the chosen days", () => {
    const found = startsOf({ freq: "weekly", interval: 2, days: ["mon", "wed"], until: "2027-01-20" })
    expect(found).toEqual(["2027-01-04", "2027-01-06", "2027-01-18", "2027-01-20"])
  })

  it("repeats weekly on its own weekday, and monthly on its own day", () => {
    expect(startsOf({ freq: "weekly", interval: 1, until: "2027-01-18" })).toEqual(["2027-01-04", "2027-01-11", "2027-01-18"])
    expect(startsOf({ freq: "monthly", interval: 1 })).toEqual(["2027-01-04", "2027-02-04", "2027-03-04", "2027-04-04"])
    expect(startsOf({ freq: "monthly", interval: 1, days: [31] })).toEqual(["2027-01-31", "2027-03-31"])
  })

  it("keeps work off every occurrence", () => {
    const school = busy("school", at(1, "15:00"), at(1, "15:30"), { repeat: { freq: "daily", interval: 1 } })
    const { plan } = run(snapshot({ busy: [school], todos: [hours(900)] }))
    expect(timesOf(plan, "a")).toContain("5 09:00-15:00")
    expect(timesOf(plan, "a")).toContain("4 15:40-17:30")
  })
})

describe("daylight-saving changes", () => {
  const london = new Zone("Europe/London")
  const instant = (date: string, minute: number) => toInstant(london.at(date, minute))

  it("moves a skipped wall time to the next valid instant", () => {
    // 28 March 2027: 01:00 GMT becomes 02:00 BST.
    expect(instant("2027-03-28", 90)).toBe("2027-03-28T01:00:00.000Z")
    expect(instant("2027-03-28", 120)).toBe("2027-03-28T01:00:00.000Z")
  })

  it("reads a repeated wall time as its first occurrence", () => {
    // 31 October 2027: 02:00 BST becomes 01:00 GMT.
    expect(instant("2027-10-31", 90)).toBe("2027-10-31T00:30:00.000Z")
  })

  it("keeps a repeating block at its local time on both sides of each change", () => {
    const morning = busy("r", "2027-03-27T07:00:00.000Z", "2027-03-27T07:30:00.000Z", { repeat: { freq: "daily", interval: 1 } })
    const starts = (from: string, to: string) =>
      expandBusy([morning], london, { start: toMin(from), end: toMin(to) }).map((time) => toInstant(time.start))
    expect(starts("2027-03-27T00:00:00.000Z", "2027-03-29T00:00:00.000Z")).toEqual([
      "2027-03-27T07:00:00.000Z",
      "2027-03-28T06:00:00.000Z",
    ])
    expect(starts("2027-10-30T00:00:00.000Z", "2027-11-01T00:00:00.000Z")).toEqual([
      "2027-10-30T06:00:00.000Z",
      "2027-10-31T07:00:00.000Z",
    ])
  })

  it.each([
    // The spring-forward Sunday has no 01:00 hour; the autumn one has it twice.
    ["2027-03-27T12:00:00.000Z", "2027-03-28T00:00:00.000Z", 60],
    ["2027-10-30T12:00:00.000Z", "2027-10-30T23:00:00.000Z", 180],
  ])("counts a night schedule's real minutes from %s", (now, opens, free) => {
    const night = schedule("night", ["sun"], ["00:00", "02:00"])
    const input = snapshot({ timeZone: "Europe/London", schedules: [night], defaultScheduleId: "night" })
    const result = place({ ...input, todos: [todo("a", { estimateMin: 600 })] }, now, "repair")
    expect(result.adds[0].start).toBe(opens)
    expect(result.days[1].freeMin).toBe(free)
    expect(toMin(result.adds[0].end) - toMin(result.adds[0].start)).toBe(free)
  })

  it("ends a whole-day deadline at the owner's midnight", () => {
    const input = snapshot({
      timeZone: "Pacific/Auckland",
      schedules: [ANY],
      defaultScheduleId: "any",
      todos: [todo("a", { deadline: { due: { date: "2027-01-05" }, kind: "soft" } })],
    })
    expect(place(input, at(4, "08:00"), "repair").deadlines[0].dueAt).toBe("2027-01-05T11:00:00.000Z")
  })

  it("formats durations in hours and minutes", () => {
    expect([formatDuration(45), formatDuration(240), formatDuration(150)]).toEqual(["45 min", "4 h", "2 h 30 min"])
  })
})
