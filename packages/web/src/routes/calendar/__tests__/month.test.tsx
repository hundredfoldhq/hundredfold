import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, BusyWire, CalendarWire, ExternalWire, PreviewWire, SeriesWire, StartWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi, useCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { monthGrid } from "../model"
import { MONTH_LINES, monthCells } from "../month/month-model"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** The Month view: its own read, its cells, and what a day's lines are (plan call C73). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: calls.getSeries,
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const work = (id: string, day: string, from: string, to: string, patch: Partial<BlockWire> = {}): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Todo ${id}`, start: `${day}T${from}:00.000Z`, end: `${day}T${to}:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})
const meeting = (id: string, day: string, from: string, patch: Partial<ExternalWire> = {}): ExternalWire =>
  ({ id, title: `Meeting ${id}`, start: `${day}T${from}:00.000Z`, end: `${day}T${from.slice(0, 2)}:45:00.000Z`, allDay: false, busy: true, ignored: false, ...patch })
const cell = (day: string) => screen.getByTestId(`month-cell-${day}`)
const linesOf = (day: string) => within(cell(day)).queryAllByRole("listitem").map((line) => line.getAttribute("aria-label"))

function show(data: Partial<CalendarWire> = {}, series: SeriesWire[] = [], view: React.ReactNode = <DesktopCalendar withLists={false} />) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}</MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  setCalendarUi({ mode: "month" })
})

describe("the month's grid", () => {
  it("reads its own range, which is its whole weeks and at most 42 days, and not the 40 days from the first day that Week reads", async () => {
    show()
    await screen.findByTestId("month-grid")
    // March 2026 starts on a Sunday and ends on a Tuesday: six weeks, Monday 23 February to Sunday 5 April.
    expect(calls.getCalendar).toHaveBeenCalledWith({ owner: undefined, from: "2026-02-23", to: "2026-04-05" })
    expect(within(screen.getByTestId("month-grid")).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
    expect(document.querySelectorAll("[data-testid^=month-cell-]")).toHaveLength(42)
    expect(cell("2026-02-23").dataset.inMonth).toBe("false")
    expect(cell("2026-03-01").dataset.inMonth).toBe("true")
  })

  it("steps a month with Previous and Next, and asks for each month's own weeks", async () => {
    show()
    await screen.findByTestId("month-grid")
    fireEvent.click(screen.getByRole("button", { name: "Next month" }))
    // April 2026: Wednesday 1 April to Thursday 30 April, in five weeks from Monday 30 March.
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalledWith({ owner: undefined, from: "2026-03-30", to: "2026-05-03" }))
    expect(screen.getByRole("heading", { level: 1 }).parentElement!.textContent).toContain("April 2026")
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }))
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }))
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalledWith({ owner: undefined, from: "2026-01-26", to: "2026-03-01" }))
  })

  it("opens a day from its date, and from its more", async () => {
    show({ blocks: ["a", "b", "c", "d", "e", "f"].map((id) => work(id, TODAY, "09:00", "10:00")) })
    await screen.findByTestId("month-grid")
    fireEvent.click(within(cell(TODAY)).getByRole("button", { name: /^Friday 6 Mar, today/ }))
    expect(useCalendarState().mode).toBe("day")
    expect(useCalendarState().anchor).toBe(TODAY)
  })
})

/** What the store holds now, read outside a component. */
function useCalendarState() {
  let seen: ReturnType<typeof useCalendarUi> | undefined
  const Probe = () => { seen = useCalendarUi(); return null }
  const { unmount } = render(<Probe />)
  unmount()
  return seen!
}

describe("a day's lines", () => {
  it("are deadlines first, the ones that will be missed before the others, then work and events in order, with a day off named beside the date", async () => {
    show({
      deadlines: [
        { todoId: "TSK-31", title: "Calm", dueAt: `${TODAY}T10:00:00.000Z`, dateOnly: false, kind: "soft", state: "on_track" },
        { todoId: "TSK-32", title: "Late one", dueAt: `${TODAY}T16:00:00.000Z`, dateOnly: false, kind: "soft", state: "will_miss" },
      ],
      overrides: [{ date: TODAY, kind: "off", ranges: [], reason: null }],
      blocks: [work("w2", TODAY, "14:00", "15:00"), work("w1", TODAY, "09:00", "10:00")],
      external: [meeting("m1", TODAY, "11:00")],
    })
    await screen.findByTestId("month-grid")
    // Five lines for a cell of four, and the one that does not fit is counted beside the date.
    expect(linesOf(TODAY)).toEqual(["Deadline: Late one, will be missed", "Deadline: Calm", "Todo w1", "Meeting m1, 11:00"])
    expect(within(cell(TODAY)).getAllByRole("listitem")).toHaveLength(MONTH_LINES)
    expect(within(cell(TODAY)).getByRole("button", { name: "1 more, Friday 6 Mar" })).toBeTruthy()
    expect(within(cell(TODAY)).getByText("No tasks")).toBeTruthy()
    // And all five, in their order, are what the day holds.
    const full = monthCells(calendarFixture({
      deadlines: [
        { todoId: "TSK-31", title: "Calm", dueAt: `${TODAY}T10:00:00.000Z`, dateOnly: false, kind: "soft", state: "on_track" },
        { todoId: "TSK-32", title: "Late one", dueAt: `${TODAY}T16:00:00.000Z`, dateOnly: false, kind: "soft", state: "will_miss" },
      ],
      overrides: [{ date: TODAY, kind: "off", ranges: [], reason: null }],
      blocks: [work("w2", TODAY, "14:00", "15:00"), work("w1", TODAY, "09:00", "10:00")],
      external: [meeting("m1", TODAY, "11:00")],
    }), monthGrid(TODAY), { zone: "UTC", today: TODAY, series: [] }).find((one) => one.day === TODAY)!
    expect(full.lines.map((line) => line.label)).toEqual(["Deadline: Late one, will be missed", "Deadline: Calm", "Todo w1", "Meeting m1, 11:00", "Todo w2"])
    expect(full.off).toBe("No tasks")
  })

  it("show a time only on an event, since work can move", async () => {
    show({ blocks: [work("w1", TODAY, "09:00", "10:00")], external: [meeting("m1", TODAY, "11:00")] })
    await screen.findByTestId("month-grid")
    const [work1, event] = within(cell(TODAY)).getAllByRole("listitem")
    expect(work1!.textContent).toBe("Todo w1")
    expect(event!.textContent).toContain("11:00")
    expect(event!.textContent).toContain("Meeting m1")
  })

  it("are one line a day for a Todo in several blocks, and carry no chunk count", async () => {
    show({ blocks: [work("a", TODAY, "09:00", "10:00", { todoId: "TSK-1", title: "Write it" }), work("b", TODAY, "14:00", "15:00", { todoId: "TSK-1", title: "Write it" })] })
    await screen.findByTestId("month-grid")
    expect(linesOf(TODAY)).toEqual(["Write it"])
    expect(cell(TODAY).textContent).not.toMatch(/\d of \d/)
    expect(screen.queryByText(/ of 2/)).toBeNull()
  })

  it("leave out what happens every day, and keep the rest", async () => {
    const daily = seriesFixture({ id: "ser_d", rule: { freq: "daily", interval: 1 }, occurrences: [
      { seriesId: "ser_d", periodStart: TODAY, todoId: "TSK-50", dueAt: `${TODAY}T23:00:00.000Z`, outcome: null, closedAt: null, status: "backlog" },
    ] })
    const weekly = seriesFixture({ id: "ser_w", occurrences: [
      { seriesId: "ser_w", periodStart: TODAY, todoId: "TSK-51", dueAt: `${TODAY}T23:00:00.000Z`, outcome: null, closedAt: null, status: "backlog" },
    ] })
    const preview = (seriesId: string, day: string, title: string): PreviewWire =>
      ({ seriesId, date: day, start: null, end: null, title, private: false })
    show({
      blocks: [work("walk", TODAY, "18:00", "18:30", { todoId: "TSK-50", title: "Evening walk" }), work("review", TODAY, "10:00", "11:00", { todoId: "TSK-51", title: "Weekly review" })],
      previews: [preview("ser_d", "2026-03-07", "Evening walk"), preview("ser_w", "2026-03-13", "Weekly review")],
    }, [daily, weekly])
    await screen.findByTestId("month-grid")
    await waitFor(() => expect(linesOf(TODAY)).toEqual(["Weekly review"]))
    expect(linesOf("2026-03-07")).toEqual([])
    expect(linesOf("2026-03-13")).toEqual(["Weekly review, repeating, any time"])
  })

  it("are 'N more' for what does not fit, and the same N is in its name", async () => {
    show({ blocks: ["a", "b", "c", "d", "e"].map((id, index) => work(id, TODAY, `0${index + 1}:00`, `0${index + 1}:30`)) })
    await screen.findByTestId("month-grid")
    expect(within(cell(TODAY)).getAllByRole("listitem")).toHaveLength(4)
    fireEvent.click(within(cell(TODAY)).getByRole("button", { name: "1 more, Friday 6 Mar" }))
    expect(useCalendarState().mode).toBe("day")
  })

  it("say Busy for a private item, in the line and in its name", async () => {
    show({ blocks: [work("p", TODAY, "09:00", "10:00", { todoId: undefined, title: undefined, private: true })], external: [meeting("m", TODAY, "11:00", { title: undefined })] })
    await screen.findByTestId("month-grid")
    expect(linesOf(TODAY)).toEqual(["Busy", "Busy, 11:00"])
    expect(cell(TODAY).textContent).not.toContain("Todo p")
  })

  it("name a day with a deadline that will be missed, in the date's own name", async () => {
    show({ deadlines: [{ todoId: "TSK-32", title: "Late one", dueAt: `${TODAY}T16:00:00.000Z`, dateOnly: false, kind: "soft", state: "missed" }] })
    await screen.findByTestId("month-grid")
    expect(within(cell(TODAY)).getByRole("button", { name: "Friday 6 Mar, today, something is due and will be missed, 1 item" })).toBeTruthy()
  })

  it("take a fixed event with its time, and leave blocked time out", async () => {
    const busy = (id: string, kind: BusyWire["kind"], title: string): BusyWire => ({
      id, kind, title, note: null, start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false, repeat: null,
      bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T13:00:00.000Z`, seriesEnd: `${TODAY}T14:00:00.000Z`,
    })
    show({ busy: [busy("a", "event", "Offsite"), busy("b", "block", "Writing"), busy("c", "unavailable", "School run")] })
    await screen.findByTestId("month-grid")
    expect(linesOf(TODAY)).toEqual(["Offsite, 13:00"])
  })
})

describe("the month's cells", () => {
  it("number a six-week month as 42 cells, and mark the days outside it", () => {
    const grid = monthGrid("2026-03-15")
    const cells = monthCells(calendarFixture(), grid, { zone: "UTC", today: TODAY, series: [] })
    expect(cells).toHaveLength(42)
    expect(cells.filter((one) => one.inMonth)).toHaveLength(31)
    expect(cells.find((one) => one.day === TODAY)!.isToday).toBe(true)
  })
})

describe("a repeat that starts its employee, in the month", () => {
  const start = (todoId: string, day: string, patch: Partial<StartWire> = {}): StartWire =>
    ({ todoId, title: "Water the plants", employee: "ada", at: `${day}T09:30:00.000Z`, dateOnly: false, ...patch })
  const grid = monthGrid("2026-03-15")
  const lines = (data: CalendarWire, day: string, series: SeriesWire[] = []) =>
    monthCells(data, grid, { zone: "UTC", today: TODAY, series, nameOf: (name) => name.toUpperCase() }).find((one) => one.day === day)!.lines

  it("is one line on its day, with no hour in it, that says whom it starts and when", () => {
    const [line] = lines(calendarFixture({ starts: [start("TSK-30", "2026-03-10")] }), "2026-03-10")
    expect(line).toMatchObject({ kind: "work", title: "Water the plants", tone: "work" })
    expect(line!.time).toBeUndefined()
    expect(line!.label).toBe("Water the plants, repeating, starts ADA at 09:30")
  })

  it("says a whole-day start comes as its day begins, on the day its calendar names, whatever zone it is read in", () => {
    const data = calendarFixture({ timeZone: "Asia/Tokyo", starts: [start("TSK-31", "2026-03-10", { dateOnly: true, at: "2026-03-09T15:00:00.000Z" })] })
    const read = (zone: string) => monthCells(data, grid, { zone, today: TODAY, series: [] }).filter((one) => one.lines.length > 0).map((one) => one.day)
    expect(read("UTC")).toEqual(["2026-03-10"])
    expect(read("America/Los_Angeles")).toEqual(["2026-03-10"])
    expect(lines(data, "2026-03-10")[0]!.label).toBe("Water the plants, repeating, starts ADA as the day begins")
  })

  it("says when a repeat to come will start, and leaves out what happens every day", () => {
    const preview = (seriesId: string): PreviewWire => ({ seriesId, date: "2026-03-10", start: null, end: null, startsAt: "2026-03-10T08:00:00.000Z", title: "Stretch", private: false })
    expect(lines(calendarFixture({ previews: [preview("ser_1")] }), "2026-03-10")[0]!.label).toBe("Stretch, repeating, starts at 08:00")
    const daily = seriesFixture({ id: "ser_d", rule: { freq: "daily", interval: 1 }, occurrences: [
      { seriesId: "ser_d", periodStart: TODAY, todoId: "TSK-40", dueAt: `${TODAY}T23:00:00.000Z`, outcome: null, closedAt: null, status: "backlog" },
    ] })
    expect(lines(calendarFixture({ starts: [start("TSK-40", "2026-03-10")], previews: [preview("ser_d")] }), "2026-03-10", [daily])).toEqual([])
  })
})

describe("the phone's month", () => {
  const choose = async (view: "Day" | "Week" | "Month") => {
    await userEvent.click(screen.getByRole("button", { name: /^View: / }))
    await userEvent.click(await screen.findByRole("menuitemradio", { name: view }))
  }

  it("is a small month with a mark on the days that hold something, and the picked day's list under it", async () => {
    show({ blocks: [work("a", TODAY, "09:00", "10:00")], external: [meeting("m", "2026-03-10", "11:00")] }, [], <PhoneCalendar />)
    await screen.findByTestId("hours-scroll")
    await choose("Month")
    const month = await screen.findByTestId("phone-month")
    expect(calls.getCalendar).toHaveBeenCalledWith({ owner: undefined, from: "2026-02-23", to: "2026-04-05" })
    const marked = within(month).getAllByRole("gridcell").filter((day) => day.dataset.marked === "true").map((day) => within(day).getByRole("button").getAttribute("aria-label"))
    expect(marked).toEqual(["Friday 6 Mar, today, has items", "Tuesday 10 Mar, has items"])
    // The day picked is today; its list is under the month.
    expect(screen.getByTestId(`agenda-${TODAY}`).textContent).toContain("Todo a")
    fireEvent.click(within(month).getByRole("button", { name: "Tuesday 10 Mar, has items" }))
    expect((await screen.findByTestId("agenda-2026-03-10")).textContent).toContain("Meeting m")
  })

  it("steps a month with a swipe across it", async () => {
    show({}, [], <PhoneCalendar />)
    await screen.findByTestId("hours-scroll")
    await choose("Month")
    const month = await screen.findByTestId("phone-month")
    fireEvent.touchStart(month, { touches: [{ clientX: 300, clientY: 200 }] })
    fireEvent.touchEnd(month, { changedTouches: [{ clientX: 120, clientY: 210 }] })
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalledWith({ owner: undefined, from: "2026-03-30", to: "2026-05-03" }))
  })
})
