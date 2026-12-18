import { describe, expect, it } from "vitest"
import type { BlockWire, DeadlineWire, ExternalWire } from "@/lib/calendar-api"
import { chunkOf, closedBy, dayModel, dueOrder, dueMark, layoutLanes, monthBounds, monthGrid, openingTop, parseView, readBounds, restHours, viewDays, weekDayCount } from "../model"
import { firstOffer } from "../lists/unscheduled-list"
import { agenda, freeStretches } from "../phone/agenda"
import { clock, daysBetween, instantAt, spanParts, zoned } from "../time"
import { calendarFixture } from "./fixtures"

const WEST = "America/Los_Angeles"
const EAST = "Pacific/Auckland"

const block = (patch: Partial<BlockWire>): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Write it", start: "2026-03-05T17:00:00.000Z", end: "2026-03-05T18:00:00.000Z",
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

const deadline = (patch: Partial<DeadlineWire>): DeadlineWire =>
  ({ todoId: "TSK-2", title: "Send the quote", dueAt: "2026-03-06T00:00:00.000Z", dateOnly: true, kind: "soft", state: null, ...patch })

describe("a day's deadlines", () => {
  const ids = (list: DeadlineWire[]) => list.map((one) => one.todoId)

  it("are said with what will be missed first, then by time, and those with no time last", () => {
    const at = (time: string) => ({ dateOnly: false, dueAt: `2026-03-06T${time}:00.000Z` })
    expect(ids(dueOrder([
      deadline({ todoId: "whole", state: "on_track" }), deadline({ todoId: "late", state: "will_miss", ...at("17:00") }),
      deadline({ todoId: "noon", state: "at_risk", ...at("12:00") }), deadline({ todoId: "nine", ...at("09:00") }), deadline({ todoId: "gone", state: "missed", ...at("08:00") }),
    ]))).toEqual(["gone", "late", "nine", "noon", "whole"])
  })

  it("mark their date: a flag for something due, a triangle when one will be missed, and nothing for none", () => {
    expect(dueMark({ deadlines: [deadline({ state: "at_risk" })] })).toBe("due")
    expect(dueMark({ deadlines: [deadline({}), deadline({ state: "will_miss" })] })).toBe("late")
    expect(dueMark({ deadlines: [] })).toBeUndefined()
  })
})

describe("the time first offered when placing a Todo", () => {
  it.each([
    ["2026-03-05", 0, "2026-03-05", 540],
    ["2026-03-05", 540, "2026-03-05", 540],
    ["2026-03-05", 541, "2026-03-05", 555],
    ["2026-03-05", 704, "2026-03-05", 705],
    ["2026-03-05", 1425, "2026-03-05", 1425],
    ["2026-03-05", 1426, "2026-03-06", 540],
    ["2026-03-05", 1439, "2026-03-06", 540],
    ["2026-03-31", 1439, "2026-04-01", 540],
  ])("is nine, or the next quarter once that has gone (%s %i)", (today, now, day, minute) => {
    expect(firstOffer(now, today)).toEqual({ day, minute })
  })
})

describe("zone arithmetic", () => {
  it("reads an instant as the zone's own day and minute, and back", () => {
    expect(zoned("2026-03-05T03:00:00.000Z", WEST)).toEqual({ day: "2026-03-04", minute: 19 * 60 })
    expect(instantAt("2026-03-04", 19 * 60, WEST)).toBe("2026-03-05T03:00:00.000Z")
    expect(instantAt("2026-03-04", 24 * 60, "UTC")).toBe("2026-03-05T00:00:00.000Z")
  })

  it("moves a time a clock change skips forward, as the gateway reads it", () => {
    // 2026-03-08 02:30 does not happen in Los Angeles.
    expect(zoned(instantAt("2026-03-08", 2 * 60 + 30, WEST), WEST)).toEqual({ day: "2026-03-08", minute: 3 * 60 + 30 })
  })

  it("labels a span inside a month and across two", () => {
    expect(spanParts("2026-03-13", "2026-03-19")).toEqual({ days: "13 – 19 March", year: "2026" })
    expect(spanParts("2026-03-30", "2026-04-05")).toEqual({ days: "30 March – 5 April", year: "2026" })
    expect(spanParts("2026-03-13", "2026-03-13").days).toBe("Friday 13 March")
    expect(clock(24 * 60)).toBe("24:00")
  })
})

describe("a date-only value", () => {
  it.each([WEST, EAST, "UTC"])("stays on its own day in %s", (zone) => {
    const data = calendarFixture({ deadlines: [deadline({})] })
    expect(dayModel(data, "2026-03-06", zone, "2026-03-04").deadlines).toHaveLength(1)
    expect(dayModel(data, "2026-03-05", zone, "2026-03-04").deadlines).toHaveLength(0)
    expect(dayModel(data, "2026-03-07", zone, "2026-03-04").deadlines).toHaveLength(0)
  })

  it("is unlike a timed one, which falls where the reader's zone puts it", () => {
    const data = calendarFixture({ deadlines: [deadline({ dueAt: "2026-03-06T02:00:00.000Z", dateOnly: false })] })
    expect(dayModel(data, "2026-03-05", WEST, "2026-03-04").deadlines).toHaveLength(1)
    expect(dayModel(data, "2026-03-06", WEST, "2026-03-04").deadlines).toHaveLength(0)
  })

  it("keeps days off on the calendar's own days, west of its zone", () => {
    const busy = {
      id: "b", kind: "unavailable" as const, note: null, title: "Days off", start: "2026-03-06T00:00:00.000Z", end: "2026-03-07T00:00:00.000Z", allDay: true, repeat: null,
      bufferBeforeMin: null, bufferAfterMin: null, seriesStart: "2026-03-06T00:00:00.000Z", seriesEnd: "2026-03-07T00:00:00.000Z",
    }
    const data = calendarFixture({ timeZone: "UTC", busy: [busy] })
    expect(dayModel(data, "2026-03-06", WEST, "2026-03-04").timeOff).toHaveLength(1)
    expect(dayModel(data, "2026-03-05", WEST, "2026-03-04").timeOff).toHaveLength(0)
    expect(dayModel(data, "2026-03-06", WEST, "2026-03-04").closed).toEqual([[0, 1440]])
  })
})

describe("a day's items", () => {
  it("are clipped to the day they are drawn on", () => {
    const data = calendarFixture({ blocks: [block({ start: "2026-03-05T23:00:00.000Z", end: "2026-03-06T01:00:00.000Z" })] })
    expect(dayModel(data, "2026-03-05", "UTC", "2026-03-05").items.map((item) => [item.start, item.end])).toEqual([[1380, 1440]])
    expect(dayModel(data, "2026-03-06", "UTC", "2026-03-05").items.map((item) => [item.start, item.end])).toEqual([[0, 60]])
  })

  it("share the column when they overlap", () => {
    const lanes = layoutLanes([{ start: 0, end: 60 }, { start: 30, end: 90 }, { start: 90, end: 120 }])
    expect(lanes.map(({ lane, lanes: of }) => [lane, of])).toEqual([[0, 2], [1, 2], [0, 1]])
  })

  it("number a Todo's chunks, and leave an only block unnumbered", () => {
    const first = block({ id: "a" })
    const second = block({ id: "b", start: "2026-03-06T09:00:00.000Z", end: "2026-03-06T10:00:00.000Z" })
    expect(chunkOf([second, first], second)).toEqual({ index: 2, of: 2 })
    expect(chunkOf([first], first)).toBeNull()
  })
})

describe("the grid's hours and days", () => {
  const data = calendarFixture()

  it("open half an hour before the first of the working hours and the first item, and a third of the way down on today", () => {
    const early = calendarFixture({ blocks: [block({ start: "2026-03-05T06:30:00.000Z", end: "2026-03-05T08:30:00.000Z" })] })
    // Friday's working day starts at 09:00, so a day with nothing earlier opens at 08:30.
    expect(openingTop([dayModel(data, "2026-03-05", "UTC", "")], null)).toEqual({ minute: 510, third: false })
    expect(openingTop([dayModel(early, "2026-03-05", "UTC", "")], null)).toEqual({ minute: 360, third: false })
    // With today shown it is now that is put a third of the way down, whatever else the days hold.
    expect(openingTop([dayModel(early, "2026-03-05", "UTC", "2026-03-05")], 22 * 60)).toEqual({ minute: 1320, third: true })
    // Nothing known: half past seven.
    expect(openingTop([], null)).toEqual({ minute: 450, third: false })
  })

  it("name the hours outside the working day, and all of a day off", () => {
    const friday = dayModel(data, "2026-03-06", "UTC", "")
    expect(restHours(friday)).toEqual([[0, 540], [1050, 1440]])
    expect(restHours(dayModel(data, "2026-03-07", "UTC", ""))).toEqual([[0, 1440]])
    const off = dayModel(calendarFixture({ overrides: [{ date: "2026-03-06", kind: "off", ranges: [], reason: null }] }), "2026-03-06", "UTC", "")
    expect(restHours(off)).toEqual([[0, 1440]])
    // With no schedule known nothing is outside it.
    expect(restHours(dayModel(calendarFixture({ schedules: [] }), "2026-03-06", "UTC", ""))).toEqual([])
  })

  it("show every day of the week, a weekend and a day with nothing on it too", () => {
    const days = viewDays("week", "2026-03-06").map((day) => dayModel(data, day, "UTC", "2026-03-06"))
    expect(days.map((day) => day.day)).toEqual(["2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12"])
    expect(viewDays("week", "2026-03-06", 10)).toHaveLength(10)
    expect(viewDays("day", "2026-03-07", 10)).toEqual(["2026-03-07"])
  })

  it("have as many days as fit at about 132px, from 7 to 14, by the pane", () => {
    // The 52px of hour names come off first.
    expect([null, 500, 976, 1000, 1240, 1500, 1800, 1932, 3000].map(weekDayCount)).toEqual([7, 7, 7, 7, 9, 10, 13, 14, 14])
  })

  it("are the default schedule's: one that covers every day stretches no hours", () => {
    const all = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    const anyTime = { id: "any", name: "Any time", timeZone: null, weekly: Object.fromEntries(all.map((day) => [day, [["07:00", "22:00"]]])) }
    const both = calendarFixture({ schedules: [...data.schedules, anyTime] })
    const days = viewDays("week", "2026-03-06").map((day) => dayModel(both, day, "UTC", "2026-03-06", "work"))
    expect(days[0]!.work).toEqual([[540, 1050]])
    expect(days[1]!.work).toEqual([])
    // Not known yet, or gone: every schedule's hours, rather than none.
    expect(dayModel(both, "2026-03-06", "UTC", "2026-03-06", null).work).toEqual([[420, 1320]])
  })

  it("keep a view an earlier release stored: its 7 days open Week", () => {
    expect(["day", "week", "month", "7days", undefined, "nonsense"].map(parseView)).toEqual(["day", "week", "month", "week", "week", "week"])
  })

  it("make a month of whole weeks, Monday first, and read exactly those days", () => {
    // March 2026 starts on a Sunday and ends on a Tuesday: six weeks.
    const march = monthGrid("2026-03-15")
    expect([march.month, march.days[0], march.days.at(-1), march.days.length]).toEqual(["2026-03-01", "2026-02-23", "2026-04-05", 42])
    expect(monthBounds(march)).toEqual({ from: "2026-02-23", to: "2026-04-05" })
    expect(daysBetween("2026-02-23", "2026-04-05") + 1).toBeLessThanOrEqual(42)
    // February 2027 starts on a Monday and holds exactly four weeks.
    expect(monthGrid("2027-02-10").days).toHaveLength(28)
    // Five weeks is the usual.
    expect(monthGrid("2026-12-20").days).toHaveLength(35)
  })

  it("read the same window from a day whatever is shown, inside the gateway's 42 days", () => {
    const { from, to } = readBounds("2026-03-06")
    expect([from, to]).toEqual(["2026-02-27", "2026-04-07"])
    expect(daysBetween(from, to) + 1).toBeLessThanOrEqual(42)
  })

  it("close what an override does not keep open", () => {
    expect(closedBy({ date: "d", kind: "start_later", ranges: [["11:00", "24:00"]] })).toEqual([[0, 660]])
    expect(closedBy({ date: "d", kind: "block", ranges: [["00:00", "13:00"], ["15:00", "24:00"]] })).toEqual([[780, 900]])
    expect(closedBy({ date: "d", kind: "off", ranges: [] })).toEqual([[0, 1440]])
    expect(closedBy(undefined)).toEqual([])
  })
})

describe("a day as a phone lists it", () => {
  const FRIDAY = "2026-03-06"
  const on = (patch: Parameters<typeof calendarFixture>[0]) => dayModel(calendarFixture(patch), FRIDAY, "UTC", FRIDAY)
  const held = (patch: Partial<ExternalWire>): ExternalWire =>
    ({ id: "e", start: `${FRIDAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z", allDay: true, title: "Offsite", busy: true, ignored: false, ...patch })
  const shown = (day: ReturnType<typeof on>, now: number | null) =>
    agenda(day, now).map((row) => [row.kind, row.kind === "item" ? row.item.key : "", row.kind === "item" ? row.now : undefined])

  it("has no free time on a day an event holds the whole of, and has it when the event is free or ignored", () => {
    expect(freeStretches(on({ external: [held({})] }))).toEqual([])
    expect(freeStretches(on({ external: [held({ busy: false })] }))).toEqual([[540, 1050]])
    expect(freeStretches(on({ external: [held({ ignored: true })] }))).toEqual([[540, 1050]])
  })

  it("takes a time once from the free rows when an event and the Todo it became both hold it", () => {
    const [start, end] = [`${FRIDAY}T12:00:00.000Z`, `${FRIDAY}T13:00:00.000Z`]
    const todo = block({ start, end, source: "fixed" })
    const event = held({ start, end, allDay: false, todoId: "TSK-1" })
    const free = [[540, 720], [780, 1050]]
    expect(freeStretches(on({ blocks: [todo] }))).toEqual(free)
    expect(freeStretches(on({ blocks: [todo], external: [event] }))).toEqual(free)
  })

  it("puts the time across what is going on, and between things only when nothing is", () => {
    const day = on({ blocks: [
      block({ id: "a", start: `${FRIDAY}T09:00:00.000Z`, end: `${FRIDAY}T10:00:00.000Z` }),
      block({ id: "b", start: `${FRIDAY}T10:00:00.000Z`, end: `${FRIDAY}T12:00:00.000Z` }),
    ] })
    expect(shown(day, 11 * 60)).toEqual([["item", "a", undefined], ["item", "b", 660], ["free", "", undefined]])
    expect(shown(day, 13 * 60)).toEqual([["item", "a", undefined], ["item", "b", undefined], ["free", "", undefined], ["now", "", undefined]])
    expect(shown(day, 8 * 60)[0]).toEqual(["now", "", undefined])
    expect(shown(day, null)).toHaveLength(3)
  })
})

describe("the previews of a repeat the calendar gave times", () => {
  const preview = (start: string, end: string) => ({ seriesId: "ser_1", date: "2026-03-10", start, end, title: "Stretch", private: false, planned: true as const })

  it("are timed items of their day, one for each block of work, each with a key of its own, and are not in the day's any-time row", () => {
    const data = calendarFixture({ previews: [preview("2026-03-10T09:00:00.000Z", "2026-03-10T09:30:00.000Z"), preview("2026-03-10T14:00:00.000Z", "2026-03-10T14:30:00.000Z")] })
    const day = dayModel(data, "2026-03-10", "UTC", "2026-03-09")
    const previews = day.items.filter((item) => item.kind === "preview")
    expect(previews).toHaveLength(2)
    expect(new Set(previews.map((item) => item.key)).size).toBe(2)
    expect(day.anyTime).toEqual([])
  })
})
