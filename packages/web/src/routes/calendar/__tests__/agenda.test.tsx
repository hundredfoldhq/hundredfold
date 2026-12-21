import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, DeadlineWire, ExternalWire, SeriesWire } from "@/lib/calendar-api"
import { installVirtualLayout, type VirtualLayout } from "@/test/virtual-layout"
import { calendarUiNow, resetCalendarUi, setCalendarUi, useCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture, SETTINGS } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** The Agenda: one list from today on, on the desktop and the phone. Today is Friday 6 March 2026, 08:00 UTC. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: calls.getSeries,
  getOperatorAccount: async () => ({ accountId: null, lapsed: false, state: "unset", keptFor: [], choices: [], choice: "never", chosenBy: null, chosenAt: null, confirmed: false, confirmedAt: null, events: [], secondOwnerBlocked: true }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: async () => ({}), patchTodoSchedule: vi.fn() }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const at = (day: string, time: string) => `${day}T${time}:00.000Z`
const work = (id: string, day: string, from: string, to: string, patch: Partial<BlockWire> = {}): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Todo ${id}`, start: at(day, from), end: at(day, to), source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})
const meeting = (id: string, day: string, from: string, to: string, patch: Partial<ExternalWire> = {}): ExternalWire =>
  ({ id, title: `Meeting ${id}`, start: at(day, from), end: at(day, to), allDay: false, busy: true, ignored: false, ...patch })
const due = (todoId: string, dueAt: string, patch: Partial<DeadlineWire> = {}): DeadlineWire =>
  ({ todoId, title: `Todo ${todoId}`, dueAt, dateOnly: false, kind: "soft", state: null, employee: null, nextBlock: null, ...patch })

const addDays = (day: string, count: number) => new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10)

let layout: VirtualLayout
/** One read of the calendar for each page asked, from what `pages` answers for the days it asks. */
function show(pages: (from: string, to: string) => Partial<CalendarWire>, view: React.ReactNode = <DesktopCalendar withLists={false} />, series: SeriesWire[] = []) {
  calls.getCalendar.mockImplementation(async ({ from, to }: { from: string; to: string }) => calendarFixture({ ...pages(from, to), from: at(from, "00:00"), to: at(addDays(to, 1), "00:00") }))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}</MemoryRouter>
    </QueryClientProvider>,
  )
}
const showAgenda = (pages: Parameters<typeof show>[0], view?: React.ReactNode, series?: SeriesWire[]) => {
  setCalendarUi({ mode: "agenda" })
  return show(pages, view, series)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(at(TODAY, "08:00")))
  resetCalendarUi()
  layout = installVirtualLayout(150, 600, { scroller: ".cal-ag", row: "[data-index]", rowId: "data-key" }, () => 0, { eagerBinding: true })
})
afterEach(() => {
  cleanup()
  layout.release()
})

const list = () => screen.findByTestId("agenda-list")
const reads = () => calls.getCalendar.mock.calls.map(([query]) => [query.from, query.to])

/** A Todo with a block on each of the next days: enough days that the end of the first page is a long way down. */
const busyDays = (from: string, to: string): Partial<CalendarWire> => {
  const blocks: BlockWire[] = []
  for (let day = from < TODAY ? TODAY : from; day <= to; day = addDays(day, 1)) blocks.push(work(`d${day}`, day, "09:00", "10:00", { title: `Work ${day}` }))
  return { blocks }
}

describe("the views", () => {
  it("are Day, Week, Month and Agenda on a desktop, and Day, Agenda and Month on a phone, which has no Week", async () => {
    showAgenda(() => ({}))
    await list()
    expect(within(screen.getByRole("radiogroup", { name: "Calendar view" })).getAllByRole("radio").map((radio) => radio.parentElement!.textContent)).toEqual(["Day", "Week", "Month", "Agenda"])
    cleanup()
    resetCalendarUi()
    show(() => ({}), <PhoneCalendar />)
    await screen.findByTestId("time-grid")
    await userEvent.setup().click(screen.getByRole("button", { name: "View: Day" }))
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Day", "Agenda", "Month"])
  })

  it("open on Day on a phone, and Agenda in the place of Week", async () => {
    show(() => busyDays(TODAY, TODAY), <PhoneCalendar />)
    await screen.findByTestId("time-grid")
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: "View: Day" }))
    await user.click(screen.getByRole("menuitemradio", { name: "Agenda" }))
    expect(await list()).toBeTruthy()
    expect(screen.queryByRole("region", { name: "Week" })).toBeNull()
    expect(screen.getByRole("button", { name: "View: Agenda" })).toBeTruthy()
  })
})

describe("the first page", () => {
  it("is Day's and Week's own read, so the three share it", async () => {
    showAgenda(() => ({}))
    await list()
    expect(reads()).toEqual([["2026-02-27", "2026-04-07"]])
  })

  it("opens at today when another view was left on a day before it, and leaves that day as it was", async () => {
    setCalendarUi({ anchor: "2026-03-02" })
    showAgenda((from, to) => busyDays(from, to))
    await list()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(layout.scrollTop()).toBe(0)
    expect(calendarUiNow().mode).toBe("agenda")
    expect(calendarUiNow().anchor).toBe("2026-03-02")
    // Next goes from today, and not from the day the other view was left on.
    fireEvent.click(screen.getByRole("button", { name: "Next week" }))
    await waitFor(() => expect(calendarUiNow().anchor).toBe("2026-03-13"))
  })

  it("opens at a later day another view was left on", async () => {
    setCalendarUi({ anchor: "2026-03-20" })
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId("agenda-day-2026-03-20")
    await waitFor(() => expect(layout.scrollTop()).toBeGreaterThan(0))
    expect(calendarUiNow().mode).toBe("agenda")
  })

  it("holds a day at a time, and draws only the days near the screen", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await list()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(layout.mountedRowIds().length).toBeLessThan(15)
    expect(screen.queryByTestId("agenda-day-2026-04-01")).toBeNull()
  })
})

describe("more pages", () => {
  it("are read as the end of what is read comes near, from the day after the last, and joined", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await list()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(reads()).toHaveLength(1)
    act(() => layout.scrollToBottom())
    await waitFor(() => expect(reads()).toEqual([["2026-02-27", "2026-04-07"], ["2026-04-08", "2026-05-17"]]))
    await waitFor(() => expect(screen.queryByTestId("agenda-day-2026-04-09") ?? screen.queryByTestId("agenda-day-2026-04-08")).toBeTruthy())
  })

  it("count a Todo's blocks over every page loaded, and say a block that spans two once", async () => {
    const spanning = work("span", "2026-04-07", "20:00", "22:00", { todoId: "TSK-span", title: "Spanning" })
    showAgenda((from, to) => ({
      ...busyDays(from, to),
      blocks: [...busyDays(from, to).blocks!, ...(from <= "2026-04-07" && to >= "2026-04-07" ? [spanning] : []), ...(from >= "2026-04-08" ? [work("after", "2026-04-09", "09:00", "10:00", { todoId: "TSK-span", title: "Spanning" })] : [])],
    }))
    await list()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    act(() => layout.scrollToBottom())
    await waitFor(() => expect(reads()).toHaveLength(2))
    // Both pages hold the block of the 7th, and the list has it once; the Todo has two blocks in all, so it is "1 of 2".
    const mine = await waitFor(() => {
      const found = [...document.querySelectorAll("[data-block-id]")].filter((row) => row.getAttribute("data-block-id") === "span")
      expect(found).toHaveLength(1)
      return found[0]!
    })
    expect(mine.textContent).toContain("1 of 2")
  })

  it("stop six months ahead, and say so", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await list()
    for (let times = 0; times < 8 && reads().length < 5; times += 1) {
      act(() => layout.scrollToBottom())
      await waitFor(() => expect(reads().length).toBeGreaterThan(times))
    }
    await waitFor(() => expect(reads()).toHaveLength(5))
    expect(reads().at(-1)).toEqual(["2026-08-06", "2026-09-05"])
    act(() => layout.scrollToBottom())
    expect((await screen.findByTestId("agenda-end")).textContent).toContain("about six months ahead")
    expect(reads()).toHaveLength(5)
  })
})

describe("overdue", () => {
  const late = (id: string, day: string) => due(id, at(day, "17:00"), { state: "missed", title: `Late ${id}` })

  it("says the year of a Todo that fell due in another year, and not of one from this year", async () => {
    showAgenda(() => ({ overdue: [late("TSK-old", "2025-10-02"), late("TSK-new", "2026-02-10")] }))
    const section = within(await screen.findByRole("region", { name: "Overdue" }))
    const [old, recent] = section.getAllByTestId("overdue-row")
    expect(old!.textContent).toContain("2 Oct 2025")
    expect(recent!.textContent).toContain("10 Feb")
    expect(recent!.textContent).not.toContain("2026")
    // The time column is wider for the whole section, so its titles line up; a section with no year keeps the usual one.
    expect(screen.getByTestId("agenda-overdue").hasAttribute("data-year")).toBe(true)
  })

  it("keeps the usual time column when no date in Overdue has a year", async () => {
    showAgenda(() => ({ overdue: [late("TSK-new", "2026-02-10")] }))
    await screen.findByRole("region", { name: "Overdue" })
    expect(screen.getByTestId("agenda-overdue").hasAttribute("data-year")).toBe(false)
  })

  it("comes first, in red, and shows five rows and then how many more, which open in place", async () => {
    const overdue = ["01", "02", "03", "04", "05", "06", "07"].map((day) => late(`TSK-${day}`, `2026-02-${day}`))
    showAgenda(() => ({ overdue }))
    const section = within(await screen.findByRole("region", { name: "Overdue" }))
    expect(section.getAllByTestId("overdue-row")).toHaveLength(5)
    expect(section.getByText("7 Todos")).toBeTruthy()
    const more = section.getByRole("button", { name: "2 more" })
    expect(more.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(more)
    expect(section.getAllByTestId("overdue-row")).toHaveLength(7)
    expect(section.getByRole("button", { name: "Show fewer" }).getAttribute("aria-expanded")).toBe("true")
  })

  it("says when each Todo is next planned, or has Place, or who has it, and is not under Due as well", async () => {
    showAgenda(() => ({
      overdue: [
        due("TSK-1", at("2026-03-02", "09:00"), { title: "Planned one", nextBlock: at("2026-03-10", "16:15") }),
        due("TSK-2", at("2026-03-03", "09:00"), { title: "Unplanned one" }),
        due("TSK-3", at("2026-03-04", "09:00"), { title: "Held one", employee: "ada" }),
      ],
      deadlines: [due("TSK-2", at(TODAY, "07:00"), { title: "Unplanned one" })],
    }))
    const section = within(await screen.findByRole("region", { name: "Overdue" }))
    expect(section.getByRole("button", { name: /Planned one.*Planned Tue 16:15/ })).toBeTruthy()
    expect(section.getAllByRole("button", { name: /^Place / }).map((button) => button.getAttribute("aria-label"))).toEqual(["Place Unplanned one"])
    expect(section.getByRole("button", { name: /Held one.*With Ada/ })).toBeTruthy()
    expect(screen.queryByTestId("agenda-day-2026-03-06")).toBeNull()
  })

  it("has one row for a must-do repeat with Todos overdue, and none of its Todos beside it", async () => {
    const repeat = seriesFixture({ id: "ser_r", occurrences: [
      { seriesId: "ser_r", periodStart: "2026-03-01", todoId: "TSK-20", dueAt: at("2026-03-02", "00:00"), outcome: null, closedAt: null, status: "backlog" },
      { seriesId: "ser_r", periodStart: "2026-03-02", todoId: "TSK-21", dueAt: at("2026-03-03", "00:00"), outcome: null, closedAt: null, status: "backlog" },
    ] })
    showAgenda(() => ({ overdue: [due("TSK-20", at("2026-03-02", "00:00"), { title: "Weekly review", dateOnly: true })], boards: [{ slug: "ops", displayName: "Personal", hue: 1 }] }), undefined, [repeat])
    const section = within(await screen.findByRole("region", { name: "Overdue" }))
    await waitFor(() => expect(section.getAllByTestId("overdue-row")).toHaveLength(1))
    expect(section.getByRole("button", { name: /Overdue: Weekly review.*Personal · Repeating, ×2 overdue/ })).toBeTruthy()
    // Its Todo holds no time on the page, and the server does not list it as needing any: it is planned somewhere (the other calendar, a later page), so no Place.
    expect(section.queryByRole("button", { name: /^Place / })).toBeNull()
  })

  it("offers Place on a must-do repeat only when the server lists its Todo as needing time", async () => {
    const repeat = seriesFixture({ id: "ser_r", occurrences: [
      { seriesId: "ser_r", periodStart: "2026-03-01", todoId: "TSK-20", dueAt: at("2026-03-02", "00:00"), outcome: null, closedAt: null, status: "backlog" },
      { seriesId: "ser_r", periodStart: "2026-03-02", todoId: "TSK-21", dueAt: at("2026-03-03", "00:00"), outcome: null, closedAt: null, status: "backlog" },
    ] })
    showAgenda(() => ({
      overdue: [due("TSK-20", at("2026-03-02", "00:00"), { title: "Weekly review", dateOnly: true })],
      unscheduled: [{ todoId: "TSK-20", title: "Weekly review", dueAt: null, estimateKind: null, remainingMin: 30, reason: null }],
    }), undefined, [repeat])
    const section = within(await screen.findByRole("region", { name: "Overdue" }))
    expect((await section.findByRole("button", { name: /^Place / })).getAttribute("aria-label")).toBe("Place Weekly review")
  })
})

describe("a day", () => {
  it("has its time, its title, its board and how long it takes, and on what is going on how long is left", async () => {
    vi.setSystemTime(new Date(at(TODAY, "10:40")))
    showAgenda(() => ({ blocks: [work("now", TODAY, "10:30", "12:15", { title: "Write it" }), work("next", TODAY, "14:00", "15:30", { title: "Call them" })] }))
    const today = within(await screen.findByTestId(`agenda-day-${TODAY}`))
    expect(today.getByRole("button", { name: /Write it/ }).textContent).toContain("10:40")
    expect(today.getByRole("button", { name: /Write it/ }).textContent).toContain("1h 35m left")
    expect(today.getByRole("button", { name: /Call them/ }).textContent).toMatch(/14:00.*1h 30m/)
  })

  it("puts all-day events first, then Due, then any-time items, then the hours", async () => {
    const day = addDays(TODAY, 1)
    showAgenda(() => ({
      external: [meeting("a", day, "00:00", "23:59", { allDay: true, start: at(day, "00:00"), end: at(addDays(day, 1), "00:00"), title: "Holiday" }), meeting("m", day, "10:00", "11:00", { title: "Standup" })],
      deadlines: [due("TSK-9", at(day, "17:00"), { title: "Send it", nextBlock: at(day, "09:00") })],
      blocks: [work("w", day, "09:00", "10:00", { title: "Draft it" })],
    }))
    const tomorrow = within(await screen.findByTestId(`agenda-day-${day}`))
    const names = tomorrow.getAllByRole("button").map((button) => button.textContent)
    expect(names.findIndex((text) => text!.includes("Holiday"))).toBeLessThan(names.findIndex((text) => text!.includes("Send it")))
    expect(names.findIndex((text) => text!.includes("Send it"))).toBeLessThan(names.findIndex((text) => text!.includes("Draft it")))
    expect(names.findIndex((text) => text!.includes("Draft it"))).toBeLessThan(names.findIndex((text) => text!.includes("Standup")))
  })

  it("says Due with no time as 'No time planned' and Place, or Add estimate where the Unscheduled list would, or who has it", async () => {
    const day = addDays(TODAY, 1)
    showAgenda(() => ({
      deadlines: [
        due("TSK-1", at(day, "17:00"), { title: "Plain" }), due("TSK-2", at(day, "17:00"), { title: "Sizeless" }), due("TSK-3", at(day, "17:00"), { title: "Held", employee: "ada" }), due("TSK-4", at(day, "17:00"), { title: "Booked", nextBlock: at(day, "09:00") }),
      ],
      unscheduled: [{ todoId: "TSK-2", title: "Sizeless", dueAt: null, estimateKind: null, remainingMin: null, reason: null }],
    }))
    const tomorrow = within(await screen.findByTestId(`agenda-day-${day}`))
    expect(tomorrow.getByRole("button", { name: /Plain.*No time planned/ })).toBeTruthy()
    expect(tomorrow.getByRole("button", { name: "Place Plain" })).toBeTruthy()
    expect(tomorrow.getAllByRole("button", { name: "Add estimate" })).toHaveLength(1)
    expect(tomorrow.getByRole("button", { name: /Held.*With Ada/ })).toBeTruthy()
    expect(tomorrow.queryByRole("button", { name: "Place Held" })).toBeNull()
    expect(tomorrow.queryByRole("button", { name: "Place Booked" })).toBeNull()
    expect(tomorrow.getByRole("button", { name: /Booked/ }).textContent).not.toContain("No time planned")
  })

  it("folds what has ended today into one line that counts it and opens in place", async () => {
    vi.setSystemTime(new Date(at(TODAY, "10:40")))
    showAgenda(() => ({ blocks: [work("a", TODAY, "08:00", "09:00", { doneMin: 60, title: "Finished" }), work("b", TODAY, "11:00", "12:00", { title: "Coming" })], external: [meeting("m", TODAY, "09:00", "09:30", { title: "Call" })] }))
    const today = within(await screen.findByTestId(`agenda-day-${TODAY}`))
    const fold = today.getByRole("button", { name: /Earlier today/ })
    expect(fold.textContent).toContain("1 done, 1 event")
    expect(today.queryByRole("button", { name: /Finished/ })).toBeNull()
    fireEvent.click(fold)
    expect(today.getByRole("button", { name: /Finished/ })).toBeTruthy()
    expect(today.getByRole("button", { name: /Call/ })).toBeTruthy()
  })

  it("says what happens every day in one line on later days, which opens in place, and in full today", async () => {
    const daily = seriesFixture({ id: "ser_d", rule: { freq: "daily", interval: 1 }, kind: "skippable", overdueCount: 0, occurrences: [
      { seriesId: "ser_d", periodStart: TODAY, todoId: "TSK-walk", dueAt: at(TODAY, "23:00"), outcome: null, closedAt: null, status: "backlog" },
    ] })
    const day = addDays(TODAY, 1)
    showAgenda(() => ({ blocks: [work("t", TODAY, "18:00", "18:30", { todoId: "TSK-walk", title: "Walk" }), work("l", day, "07:30", "08:00", { todoId: "TSK-walk", title: "Walk" }), work("o", day, "10:00", "11:00", { title: "Other" })] }), undefined, [daily])
    expect(within(await screen.findByTestId(`agenda-day-${TODAY}`)).getByRole("button", { name: /Walk/ })).toBeTruthy()
    const tomorrow = within(await screen.findByTestId(`agenda-day-${day}`))
    const line = await tomorrow.findByRole("button", { name: /Every day: 07:30 Walk/ })
    expect(tomorrow.queryByRole("button", { name: /^Walk/ })).toBeNull()
    expect(line.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(line)
    expect(tomorrow.getByRole("button", { name: /^Walk/ })).toBeTruthy()
  })

  it("opens its day in Day by its name", async () => {
    const day = addDays(TODAY, 2)
    showAgenda(() => ({ blocks: [work("a", day, "10:00", "11:00")] }))
    function Probe() {
      const { mode, anchor } = useCalendarUi()
      return <p data-testid="probe">{mode} {anchor}</p>
    }
    render(<Probe />)
    fireEvent.click(await screen.findByRole("button", { name: "Sunday 8 March. Open the day" }))
    await waitFor(() => expect(screen.getByTestId("probe").textContent).toBe(`day ${day}`))
  })
})

describe("days with nothing on them", () => {
  it("are a line each, three or more in a row one line with the range, and a day off is its own line with its name", async () => {
    const off = { id: "off", kind: "unavailable" as const, title: "Bank holiday", note: null, start: at("2026-03-10", "00:00"), end: at("2026-03-11", "00:00"), allDay: true, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: at("2026-03-10", "00:00"), seriesEnd: at("2026-03-11", "00:00") }
    showAgenda(() => ({ busy: [off], blocks: [work("a", TODAY, "15:00", "16:00"), work("z", "2026-03-13", "09:00", "10:00")] }))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(screen.getByTestId("agenda-quiet-2026-03-07").textContent).toContain("Sat 7 Mar – Mon 9 Mar")
    expect(screen.getByTestId("agenda-quiet-2026-03-10").textContent).toContain("Bank holiday")
    expect(screen.getByTestId("agenda-quiet-2026-03-11").textContent).toContain("Nothing planned")
  })
})

describe("moving around", () => {
  const titleOf = () => screen.getByRole("heading", { level: 1 }).textContent

  it("goes to the day asked for, and the title is the month of the day at the top", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(titleOf()).toBe("March 2026")
    act(() => setCalendarUi({ anchor: "2026-04-03" }))
    await screen.findByTestId("agenda-day-2026-04-03")
    await waitFor(() => expect(titleOf()).toBe("April 2026"))
  })

  it("steps seven days with Next and Previous, and Previous stops at today", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    const previous = screen.getByRole("button", { name: "Previous week" })
    expect(previous.hasAttribute("disabled")).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Next week" }))
    await waitFor(() => expect(calendarUiNow().anchor).toBe("2026-03-13"))
    await waitFor(() => expect(screen.getByRole("button", { name: "Previous week" }).hasAttribute("disabled")).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }))
    await waitFor(() => expect(calendarUiNow().anchor).toBe(TODAY))
  })

  describe("over ten weeks with nothing on them, more than two pages long", () => {
    // Work to 10 March, and then from 25 May: the first page ends on 7 April and the second on 17 May.
    const gap = (from: string, to: string) => ({ blocks: busyDays(from, to).blocks!.filter(({ start }) => start < "2026-03-11" || start >= "2026-05-25") })
    const press = {
      tab: (name: string) => fireEvent.click(screen.getByRole("button", { name: `${name} week` })),
      sidebar: (name: string) => fireEvent.click(screen.getByRole("button", { name: `${name} week` })),
      phone: async (name: string) => {
        const user = userEvent.setup()
        await user.click(screen.getByRole("button", { name: "View: Agenda" }))
        await user.click(await screen.findByRole("menuitem", { name: `${name} week` }))
      },
    }
    const shown = { tab: <DesktopCalendar withLists={false} />, sidebar: <SidebarDay />, phone: <PhoneCalendar /> }
    it.each(["tab", "sidebar", "phone"] as const)("Next leaves the line of empty days it is on, and Previous comes back, in the %s", async (where) => {
      localStorage.setItem("hundredfold-calendar-sidebar-view", "agenda")
      showAgenda(gap, shown[where])
      if (where === "phone") {
        await userEvent.setup().click(await screen.findByRole("button", { name: "View: Day" }))
        await userEvent.setup().click(await screen.findByRole("menuitemradio", { name: "Agenda" }))
      }
      await screen.findByTestId(`agenda-day-${TODAY}`)
      // Five days of work at 150px each, the line of the gap, and 25 May after it. The next page is read by itself as the end comes near.
      await waitFor(() => expect(reads().length).toBeGreaterThan(2))
      for (const [name, top] of [["Next", 750], ["Next", 900], ["Previous", 750], ["Previous", 0]] as const) {
        await press[where](name)
        await waitFor(() => expect(layout.scrollTop()).toBe(top))
        if (top === 900) expect(screen.getByTestId("agenda-day-2026-05-25")).toBeTruthy()
      }
      localStorage.clear()
    })
  })

  it("stays in a line of empty days when a day in it was asked for", async () => {
    showAgenda(() => ({ blocks: [work("a", TODAY, "10:00", "11:00"), work("z", "2026-04-02", "10:00", "11:00")] }))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    act(() => setCalendarUi({ anchor: "2026-03-20" }))
    await waitFor(() => expect(calendarUiNow().listTop).toBe("2026-03-07"))
  })

  it("returns to the top with Today", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    act(() => layout.scrollTo(1200))
    expect(layout.scrollTop()).toBe(1200)
    fireEvent.click(screen.getByRole("button", { name: "Today" }))
    await waitFor(() => expect(layout.scrollTop()).toBe(0))
  })

  it("reads as far as a day beyond what has been read, and goes to it", async () => {
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId(`agenda-day-${TODAY}`)
    act(() => setCalendarUi({ anchor: "2026-04-20" }))
    await waitFor(() => expect(reads().at(-1)).toEqual(["2026-04-08", "2026-05-17"]))
    await screen.findByTestId("agenda-day-2026-04-20")
  })
})

describe("Show in calendar", () => {
  const probe = () => {
    function Probe() {
      return <p data-testid="focus">{useCalendarUi().focusBlock ?? "spent"}</p>
    }
    return <Probe />
  }

  it("brings the block into view and opens it, when Agenda was the last view open", async () => {
    setCalendarUi({ anchor: "2026-03-25", focusBlock: "far" })
    showAgenda((from, to) => ({ ...busyDays(from, to), blocks: [...busyDays(from, to).blocks!, work("far", "2026-03-25", "13:00", "14:00", { title: "Far away" })] }), <><DesktopCalendar withLists={false} />{probe()}</>)
    expect(await screen.findByTestId("block-detail", undefined, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByTestId("focus").textContent).toBe("spent")
  })

  it("opens the line a block is in", async () => {
    vi.setSystemTime(new Date(at(TODAY, "10:40")))
    setCalendarUi({ anchor: TODAY, focusBlock: "gone" })
    showAgenda(() => ({ blocks: [work("gone", TODAY, "08:00", "09:00", { title: "Finished", doneMin: 60 })] }))
    expect(await screen.findByTestId("block-detail", undefined, { timeout: 4000 })).toBeTruthy()
  })

  it("opens a block of a past day in Day, and shows it there", async () => {
    setCalendarUi({ anchor: "2026-03-02", focusBlock: "old" })
    showAgenda(() => ({ blocks: [work("old", "2026-03-02", "09:00", "10:00", { title: "Last week" })] }), <><DesktopCalendar withLists={false} />{probe()}</>)
    await waitFor(() => expect(calendarUiNow().mode).toBe("day"))
    expect(calendarUiNow().anchor).toBe("2026-03-02")
    expect(await screen.findByTestId("block-detail", undefined, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByTestId("focus").textContent).toBe("spent")
  })

  it("reads a page that has not come, to show a block on it, and stays in the Agenda", async () => {
    setCalendarUi({ anchor: "2026-05-20", focusBlock: "late" })
    showAgenda((from, to) => ({ ...busyDays(from, to), blocks: [...busyDays(from, to).blocks!, ...(from <= "2026-05-20" && to >= "2026-05-20" ? [work("late", "2026-05-20", "13:00", "14:00", { title: "Months away" })] : [])] }), <><DesktopCalendar withLists={false} />{probe()}</>)
    expect(await screen.findByTestId("block-detail", undefined, { timeout: 4000 })).toBeTruthy()
    expect(calendarUiNow().mode).toBe("agenda")
    expect(reads().some(([from, to]) => from! <= "2026-05-20" && to! >= "2026-05-20")).toBe(true)
    expect(screen.getByTestId("focus").textContent).toBe("spent")
  })

  it("opens a block past the end of the list in Day", async () => {
    setCalendarUi({ anchor: "2026-12-01", focusBlock: "beyond" })
    showAgenda(() => ({ blocks: [work("beyond", "2026-12-01", "09:00", "10:00")] }))
    await waitFor(() => expect(calendarUiNow().mode).toBe("day"))
    expect(calendarUiNow().anchor).toBe("2026-12-01")
  })

  it("goes to the end of the list for a day alone that is past it", async () => {
    setCalendarUi({ anchor: "2026-12-01" })
    showAgenda((from, to) => busyDays(from, to))
    await screen.findByTestId("agenda-day-2026-09-04", undefined, { timeout: 4000 })
    expect(calendarUiNow().mode).toBe("agenda")
  })
})
