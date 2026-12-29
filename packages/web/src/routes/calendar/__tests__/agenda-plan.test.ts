import { describe, expect, it } from "vitest"
import type { BlockWire, BusyWire, CalendarWire, DeadlineWire, ExternalWire, SeriesWire } from "@/lib/calendar-api"
import { joinPages } from "../agenda/join-pages"
import { AGENDA_DAYS, pageBounds, pageCount, pagesFor } from "../agenda/pages"
import { agendaPlan, indexOfDay, overdueRows, type AgendaDay, type AgendaEntry, type AgendaInput } from "../agenda/plan"
import { calendarFixture } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** The Agenda's list as data: what is in it, and in what order, before anything is drawn. Today is Friday 6 March 2026, 10:40 UTC. */

const TODAY = "2026-03-06"
const NOW = Date.parse(`${TODAY}T10:40:00.000Z`)
const at = (day: string, time: string) => `${day}T${time}:00.000Z`

const block = (id: string, day: string, from: string, to: string, patch: Partial<BlockWire> = {}): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Todo ${id}`, start: at(day, from), end: at(day, to), source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})
const meeting = (id: string, day: string, from: string, to: string, patch: Partial<ExternalWire> = {}): ExternalWire =>
  ({ id, title: `Meeting ${id}`, start: at(day, from), end: at(day, to), allDay: false, busy: true, ignored: false, ...patch })
const due = (todoId: string, dueAt: string, patch: Partial<DeadlineWire> = {}): DeadlineWire =>
  ({ todoId, title: `Todo ${todoId}`, dueAt, dateOnly: false, kind: "soft", state: null, employee: null, nextBlock: null, ...patch })
const unavailable = (id: string, from: string, to: string, repeating: boolean): BusyWire => ({
  id, kind: "unavailable", title: "Lunch", note: null, start: at("2026-03-02", from), end: at("2026-03-02", to), allDay: false,
  repeat: repeating ? { freq: "weekly", interval: 1 } : null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: at("2026-03-02", from), seriesEnd: at("2026-03-02", to),
} as BusyWire)

function plan(data: Partial<CalendarWire> = {}, series: SeriesWire[] = [], over: Partial<AgendaInput> = {}) {
  const joined = calendarFixture(data)
  return agendaPlan({ data: joined, series, today: TODAY, zone: "UTC", now: NOW, last: "2026-03-31", nameOf: (name) => name, ...over })
}
const days = (entries: AgendaEntry[]) => entries.filter((entry): entry is AgendaDay => entry.kind === "day")
const day = (entries: AgendaEntry[], date: string) => days(entries).find((entry) => entry.day === date)!
const shape = (entries: AgendaEntry[]) => entries.map((entry) => (entry.kind === "quiet" ? `quiet ${entry.first}${entry.last === entry.first ? "" : `..${entry.last}`}${entry.off ? ` (${entry.off})` : ""}` : entry.kind === "day" ? entry.day : entry.kind))

describe("what is overdue", () => {
  const late = (id: string, patch: Partial<DeadlineWire> = {}) => due(id, at("2026-03-01", "17:00"), { state: "missed", ...patch })

  it("lists every Todo the read says is overdue, oldest first, at the top of the list, and not under Due again", () => {
    const entries = plan({
      overdue: [late("TSK-1", { dueAt: at("2026-02-20", "09:00") }), late("TSK-2", { dueAt: at("2026-03-06", "09:00") })],
      deadlines: [due("TSK-2", at(TODAY, "09:00"), { state: "missed" }), due("TSK-3", at(TODAY, "17:00"))],
    }).entries
    expect(entries[0]).toMatchObject({ kind: "overdue", rows: [{ deadline: { todoId: "TSK-1" } }, { deadline: { todoId: "TSK-2" } }] })
    expect(day(entries, TODAY).due.map((one) => one.todoId)).toEqual(["TSK-3"])
  })

  it("has no section when nothing is overdue", () => {
    expect(plan().entries.some((entry) => entry.kind === "overdue")).toBe(false)
  })

  it("is one row for a must-do repeat with overdue occurrences, in the place of its Todos, and none for one that can be skipped", () => {
    const occurrence = (todoId: string, periodStart: string) => ({ seriesId: "ser_1", periodStart, todoId, dueAt: at(periodStart, "23:59"), outcome: null, closedAt: null, status: "backlog" })
    const mine = { ...seriesFixture(), id: "ser_1", kind: "must_do" as const, overdueCount: 2, occurrences: [occurrence("TSK-10", "2026-03-02"), occurrence("TSK-11", "2026-03-03")] }
    const quiet = { ...seriesFixture(), id: "ser_2", kind: "skippable" as const, overdueCount: 3, occurrences: [occurrence("TSK-12", "2026-03-02")] }
    const { rows, listed } = overdueRows({ overdue: [late("TSK-10"), late("TSK-11"), late("TSK-12")] }, [mine, quiet], NOW)
    expect(rows.map((row) => [row.kind, row.kind === "todo" ? row.deadline.todoId : row.series.id])).toEqual([["todo", "TSK-12"], ["repeat", "ser_1"]])
    expect(rows[1]).toMatchObject({ count: 2, head: { todoId: "TSK-10" } })
    expect([...listed].sort()).toEqual(["TSK-10", "TSK-11", "TSK-12"])
  })
})

describe("a day", () => {
  it("lists all-day events, then Due, then what has no hour, then what has one in order", () => {
    const entries = plan({
      external: [meeting("m", "2026-03-09", "10:00", "11:00"), meeting("a", "2026-03-09", "00:00", "23:59", { allDay: true, start: at("2026-03-09", "00:00"), end: at("2026-03-10", "00:00") })],
      blocks: [block("b", "2026-03-09", "09:00", "10:00")],
      deadlines: [due("TSK-9", at("2026-03-09", "12:00"), { nextBlock: at("2026-03-09", "09:00") })],
    }).entries
    const monday = day(entries, "2026-03-09")
    expect(monday.events.map((entry) => entry.key)).toEqual(["a"])
    expect(monday.due.map((one) => one.todoId)).toEqual(["TSK-9"])
    expect(monday.items.map((item) => item.key)).toEqual(["b", "m"])
  })

  it("is in full today, with what has ended in one line that counts it, and from what is going on now", () => {
    const entries = plan({
      blocks: [block("done", TODAY, "08:00", "09:00", { doneMin: 60 }), block("now", TODAY, "10:00", "12:00"), block("later", TODAY, "14:00", "15:00")],
      external: [meeting("m", TODAY, "09:00", "09:45")],
    }, [{ ...seriesFixture(), occurrences: [{ seriesId: "s", periodStart: TODAY, todoId: "TSK-skip", dueAt: at(TODAY, "23:59"), outcome: "skipped", closedAt: at(TODAY, "08:00"), status: "done" }] }]).entries
    const today = day(entries, TODAY)
    expect(today.earlier?.said).toBe("1 done, 1 event")
    expect(today.earlier?.items.map((item) => item.key)).toEqual(["done", "m"])
    expect(today.items.map((item) => item.key)).toEqual(["now", "later"])
    expect([...today.folded]).toEqual([["done", `earlier-${TODAY}`]])
  })

  it("counts a skipped repeat as skipped, struck through when opened", () => {
    const skipped = block("skip", TODAY, "08:00", "08:30", { todoId: "TSK-skip" })
    const repeat = { ...seriesFixture(), occurrences: [{ seriesId: "s", periodStart: TODAY, todoId: "TSK-skip", dueAt: at(TODAY, "23:59"), outcome: "skipped" as const, closedAt: at(TODAY, "08:00"), status: "done" }] }
    expect(day(plan({ blocks: [skipped] }, [repeat]).entries, TODAY).earlier?.said).toBe("1 skipped")
  })

  it("says what happens every day in one line on later days, by Month's rule, and in full today", () => {
    const daily = { ...seriesFixture(), id: "ser_walk", rule: { freq: "daily" as const, interval: 1 }, occurrences: [{ seriesId: "ser_walk", periodStart: TODAY, todoId: "TSK-walk", dueAt: at(TODAY, "23:59"), outcome: null, closedAt: null, status: "backlog" }] }
    const standups = ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"].map((date) => meeting(`s${date}`, date, "09:00", "09:15", { title: "Stand-up" }))
    const entries = plan({
      blocks: [block("walk", TODAY, "17:00", "17:30", { todoId: "TSK-walk", title: "Walk" }), block("walk2", "2026-03-09", "07:30", "08:00", { todoId: "TSK-walk", title: "Walk" }), block("other", "2026-03-09", "10:00", "11:00")],
      external: standups,
    }, [daily]).entries
    const today = day(entries, TODAY)
    expect(today.everyday).toBeUndefined()
    expect(today.items.map((item) => item.key)).toEqual(["walk"])
    const monday = day(entries, "2026-03-09")
    expect(monday.everyday?.said).toBe("Every day: 07:30 Walk, 09:00 Stand-up")
    expect(monday.items.map((item) => item.key)).toEqual(["other"])
    expect(monday.everyday?.items).toHaveLength(2)
  })

  it("counts repeating Unavailable time as an everyday thing too, and an Unavailable that does not repeat as not", () => {
    const week = ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"]
    const busy = (repeating: boolean) => week.map((date) => ({ ...unavailable(`lunch-${date}-${repeating}`, "12:30", "13:15", repeating), start: at(date, "12:30"), end: at(date, "13:15") }))
    expect(day(plan({ busy: busy(true) }).entries, "2026-03-10").everyday?.said).toBe("Every day: 12:30 Lunch")
    expect(days(plan({ busy: busy(false) }).entries).some((entry) => entry.everyday)).toBe(false)
  })

  it("lists the blocks of both its lines by id, so a block asked for can open the line that holds it", () => {
    const entries = plan({ blocks: [block("a", TODAY, "08:00", "09:00", { doneMin: 60 })] }).entries
    expect(day(entries, TODAY).folded.get("a")).toBe(`earlier-${TODAY}`)
  })
})

describe("days with nothing on them", () => {
  it("are one line each for one or two in a row, and one line with the range for three or more", () => {
    const entries = plan({ blocks: [block("a", "2026-03-06", "15:00", "16:00"), block("b", "2026-03-09", "09:00", "10:00"), block("c", "2026-03-13", "09:00", "10:00")] }, [], { last: "2026-03-14" }).entries
    // Saturday and Sunday are two lines; Tuesday to Thursday are one; the plan ends after the 13th.
    expect(shape(entries)).toEqual(["2026-03-06", "quiet 2026-03-07", "quiet 2026-03-08", "2026-03-09", "quiet 2026-03-10..2026-03-12", "2026-03-13", "plan-end", "quiet 2026-03-14"])
  })

  it("name a day off on its own line, and a day off breaks a run of empty days", () => {
    const off = { date: "2026-03-10", kind: "off" as const, ranges: [], reason: null }
    const busy = { ...unavailable("holiday", "00:00", "23:59", false), title: "Bank holiday", allDay: true, start: at("2026-03-11", "00:00"), end: at("2026-03-12", "00:00") }
    const entries = plan({ overrides: [off], busy: [busy], blocks: [block("a", "2026-03-06", "15:00", "16:00"), block("z", "2026-03-14", "09:00", "10:00")] }, [], { last: "2026-03-14" }).entries
    expect(shape(entries)).toEqual(["2026-03-06", "quiet 2026-03-07..2026-03-09", "quiet 2026-03-10 (No tasks)", "quiet 2026-03-11 (Bank holiday)", "quiet 2026-03-12", "quiet 2026-03-13", "2026-03-14"])
  })

  it("keeps a day off that holds something as a day, with its head saying so", () => {
    const busy = { ...unavailable("holiday", "00:00", "23:59", false), title: "Offsite", allDay: true, start: at("2026-03-11", "00:00"), end: at("2026-03-12", "00:00") }
    const entries = plan({ busy: [busy], blocks: [block("a", "2026-03-11", "10:00", "11:00")] }).entries
    expect(day(entries, "2026-03-11").model.timeOff).toHaveLength(1)
  })
})

describe("the end of the plan", () => {
  it("is said once after the last day work is planned for, and not for time somebody fixed", () => {
    const entries = plan({ blocks: [block("a", "2026-03-10", "09:00", "10:00"), block("fixed", "2026-03-20", "09:00", "10:00", { source: "fixed" })] }, [], { last: "2026-03-22" }).entries
    const at = entries.findIndex((entry) => entry.kind === "plan-end")
    expect(entries[at]).toMatchObject({ day: "2026-03-10" })
    expect(entries[at - 1]).toMatchObject({ kind: "day", day: "2026-03-10" })
    expect(entries.filter((entry) => entry.kind === "plan-end")).toHaveLength(1)
  })

  it("is not said when nothing is planned", () => {
    expect(plan({ blocks: [block("fixed", "2026-03-20", "09:00", "10:00", { source: "fixed" })] }).entries.some((entry) => entry.kind === "plan-end")).toBe(false)
  })
})

describe("where a day is", () => {
  it("is the first entry that reaches it, a range of empty days included", () => {
    const entries = plan({ blocks: [block("a", "2026-03-06", "15:00", "16:00"), block("b", "2026-03-12", "09:00", "10:00")], overdue: [due("TSK-1", at("2026-03-01", "09:00"), { state: "missed" })] }, [], { last: "2026-03-13" }).entries
    expect(indexOfDay(entries, "2026-03-06", TODAY)).toBe(1)
    expect(entries[indexOfDay(entries, "2026-03-10", TODAY)]).toMatchObject({ kind: "quiet", first: "2026-03-07", last: "2026-03-11" })
    expect(entries[indexOfDay(entries, "2026-03-12", TODAY)]).toMatchObject({ kind: "day", day: "2026-03-12" })
  })
})

describe("the pages the list reads", () => {
  it("begin with Day's and Week's read, follow on from it in pages of 40 days, and stop six months ahead", () => {
    expect(pageBounds(TODAY, 0)).toEqual({ from: "2026-02-27", to: "2026-04-07" })
    expect(pageBounds(TODAY, 1)).toEqual({ from: "2026-04-08", to: "2026-05-17" })
    const last = pageBounds(TODAY, pageCount(TODAY) - 1)!
    expect(last.to).toBe("2026-09-05")
    expect(pageBounds(TODAY, pageCount(TODAY))).toBeUndefined()
    // Every page is within what one read may cover.
    for (let index = 0; index < pageCount(TODAY); index += 1) {
      const { from, to } = pageBounds(TODAY, index)!
      expect((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1).toBeLessThanOrEqual(42)
    }
    expect(AGENDA_DAYS).toBe(183)
  })

  it("say how many pages hold a day", () => {
    expect([pagesFor(TODAY, "2026-04-07"), pagesFor(TODAY, "2026-04-08"), pagesFor(TODAY, "2030-01-01")]).toEqual([1, 2, pageCount(TODAY)])
  })

  it("are joined into one reply, an item that spans two pages once, and the first page's own lists", () => {
    const spanning = block("span", "2026-04-07", "23:00", "23:59", { end: at("2026-04-08", "02:00") })
    const first = calendarFixture({ blocks: [spanning], deadlines: [due("TSK-1", at("2026-04-01", "09:00"))], unscheduled: [{ todoId: "TSK-u", title: "U", dueAt: null, estimateKind: null, remainingMin: 30, reason: null }], to: at("2026-04-08", "00:00") })
    const second = calendarFixture({ blocks: [spanning, block("later", "2026-04-09", "09:00", "10:00")], deadlines: [due("TSK-2", at("2026-04-10", "09:00"))], to: at("2026-05-18", "00:00") })
    const joined = joinPages([first, second])
    expect(joined.blocks.map((one) => one.id)).toEqual(["span", "later"])
    expect(joined.deadlines.map((one) => one.todoId)).toEqual(["TSK-1", "TSK-2"])
    expect(joined.unscheduled).toBe(first.unscheduled)
    expect(joined.to).toBe(second.to)
    expect(joinPages([first])).toBe(first)
  })
})
