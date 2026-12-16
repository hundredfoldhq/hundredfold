import { describe, expect, it } from "vitest"
import type { BlockWire, DeadlineWire, ExternalWire } from "@/lib/calendar-api"
import { chunkOf, closedBy, dayModel, foldDeadlines, gridWindow, layoutLanes, readBounds, splitByWindow, viewDays, weekColumns } from "../model"
import { firstOffer } from "../lists/unscheduled-list"
import { agenda, freeStretches } from "../phone/agenda"
import { clock, daysBetween, instantAt, spanLabel, zoned } from "../time"
import { calendarFixture } from "./fixtures"

const WEST = "America/Los_Angeles"
const EAST = "Pacific/Auckland"

const block = (patch: Partial<BlockWire>): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Write it", start: "2026-03-05T17:00:00.000Z", end: "2026-03-05T18:00:00.000Z",
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

const deadline = (patch: Partial<DeadlineWire>): DeadlineWire =>
  ({ todoId: "TSK-2", title: "Send the quote", dueAt: "2026-03-06T00:00:00.000Z", dateOnly: true, kind: "soft", state: null, ...patch })

describe("folding a day's deadlines", () => {
  const ids = (list: DeadlineWire[]) => list.map((one) => one.todoId)

  it("always shows the ones in trouble, then two of the others, hard ones first", () => {
    const { shown, folded } = foldDeadlines([
      deadline({ todoId: "A", state: "on_track" }),
      deadline({ todoId: "B", state: "at_risk" }),
      deadline({ todoId: "C", state: null }),
      deadline({ todoId: "D", state: "on_track", kind: "hard" }),
      deadline({ todoId: "E", state: "will_miss" }),
      deadline({ todoId: "F", state: "missed" }),
    ])
    expect(ids(shown)).toEqual(["B", "E", "F", "D", "A"])
    expect(ids(folded)).toEqual(["C"])
  })

  it("folds nothing when there are two others or fewer", () => {
    expect(foldDeadlines([deadline({ todoId: "A" }), deadline({ todoId: "B" })]).folded).toEqual([])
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
    expect(spanLabel("2026-03-13", "2026-03-19")).toBe("13 – 19 Mar")
    expect(spanLabel("2026-03-30", "2026-04-05")).toBe("30 Mar – 5 Apr")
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

  it("fall before, inside or after the working hours", () => {
    const at = (hour: number) => ({ kind: "block" as const, key: `${hour}`, block: block({}), start: hour * 60, end: hour * 60 + 60 })
    const split = splitByWindow([at(6), at(9), at(20)], { start: 480, end: 1140 })
    expect([split.early.length, split.inside.length, split.late.length]).toEqual([1, 1, 1])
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

  it("cover the working day and widen to an item running into it", () => {
    const early = calendarFixture({ blocks: [block({ start: "2026-03-05T06:30:00.000Z", end: "2026-03-05T08:30:00.000Z" })] })
    expect(gridWindow([dayModel(data, "2026-03-05", "UTC", "")])).toEqual({ start: 480, end: 1140 })
    expect(gridWindow([dayModel(early, "2026-03-05", "UTC", "")])).toEqual({ start: 360, end: 1140 })
  })

  it("leave an empty weekend out of the week, and keep today", () => {
    // 2026-03-06 is a Friday.
    const days = viewDays("week", "2026-03-06").map((day) => dayModel(data, day, "UTC", "2026-03-06"))
    expect(weekColumns(days).map((day) => day.day)).toEqual(["2026-03-06", "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12"])
    const saturday = viewDays("day", "2026-03-07").map((day) => dayModel(data, day, "UTC", "2026-03-07"))
    expect(weekColumns(saturday)).toHaveLength(1)
    expect(saturday[0]!.work).toEqual([])
  })

  it("are the default schedule's: one that covers every day keeps no weekend in the week and stretches no grid", () => {
    const all = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    const anyTime = { id: "any", name: "Any time", timeZone: null, weekly: Object.fromEntries(all.map((day) => [day, [["07:00", "22:00"]]])) }
    const both = calendarFixture({ schedules: [...data.schedules, anyTime] })
    const days = viewDays("week", "2026-03-06").map((day) => dayModel(both, day, "UTC", "2026-03-06", "work"))
    expect(weekColumns(days).map((day) => day.day)).toEqual(["2026-03-06", "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12"])
    expect(days[0]!.work).toEqual([[540, 1050]])
    expect(gridWindow(days)).toEqual({ start: 480, end: 1140 })
    // Not known yet, or gone: every schedule's hours, rather than none.
    expect(dayModel(both, "2026-03-06", "UTC", "2026-03-06", null).work).toEqual([[420, 1320]])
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
