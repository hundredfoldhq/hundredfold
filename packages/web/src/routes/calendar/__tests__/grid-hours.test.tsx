import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { coveredOf } from "../grid/day-column"
import { calendarFixture, SETTINGS } from "./fixtures"

/** The grid runs the whole day, opens where the day starts, and shows as many days as the pane holds (plan call C72). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const block = (id: string, from: string, to: string, patch: Partial<BlockWire> = {}): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Item ${id}`, start: `${TODAY}T${from}:00.000Z`, end: `${TODAY}T${to}:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

/** What the browser would measure: jsdom has no layout. */
const size = { width: 1000, height: 600 }
const original = { width: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth"), height: Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight") }

function show(data: Partial<CalendarWire> = {}) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><DesktopCalendar withLists={false} /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const columns = () => document.querySelectorAll("[data-cal-column]")

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  size.width = 1000
  size.height = 600
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => size.width })
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => size.height })
})

afterEach(() => {
  if (original.width) Object.defineProperty(Element.prototype, "clientWidth", original.width)
  if (original.height) Object.defineProperty(Element.prototype, "clientHeight", original.height)
})

describe("all 24 hours", () => {
  it("draws an item at 06:00 and one at 22:00 on the grid itself, with no Early or Late row", async () => {
    show({ blocks: [block("a", "06:00", "07:00"), block("b", "22:00", "23:00")] })
    const hours = await screen.findByTestId("hours-scroll")
    expect(within(hours).getByTestId("cal-item-a")).toBeTruthy()
    expect(within(hours).getByTestId("cal-item-b")).toBeTruthy()
    expect(screen.queryByText("Early")).toBeNull()
    expect(screen.queryByText("Late")).toBeNull()
    const column = hours.querySelector<HTMLElement>(`[data-cal-column="${TODAY}"]`)!
    expect([column.dataset.calFrom, column.dataset.calTo, column.style.height]).toEqual(["0", "1440", `${24 * 56}px`])
    // The first hour has no label above its line; the last is 23:00.
    expect(within(hours).getByText("23:00")).toBeTruthy()
    expect(within(hours).queryByText("00:00")).toBeNull()
  })

  it("keeps the day names, Due and Any time above the hours, which scroll in an area of their own", async () => {
    show({ deadlines: [{ todoId: "TSK-9", title: "Send it", dueAt: `${TODAY}T00:00:00.000Z`, dateOnly: true, kind: "soft", state: null }] })
    const hours = await screen.findByTestId("hours-scroll")
    const head = screen.getByTestId("time-grid-head")
    expect(head.contains(screen.getByTestId(`day-header-${TODAY}`))).toBe(true)
    expect(head.contains(screen.getByText("Due"))).toBe(true)
    expect(hours.contains(head)).toBe(false)
    expect(hours.className).toContain("cal-scroll")
  })

  it("shades the hours outside the working day and never hatches them", async () => {
    show()
    await screen.findByTestId("hours-scroll")
    const rest = screen.getAllByTestId("rest-hours")
    expect(rest.length).toBeGreaterThan(0)
    expect(rest.every((band) => band.className === "cal-shut")).toBe(true)
    // Friday's working day is 09:00 to 17:30: 09:00 is 37.5% down the day.
    const column = document.querySelector(`[data-cal-column="${TODAY}"]`)!
    expect(within(column as HTMLElement).getAllByTestId("rest-hours")[0]!.style.height).toBe(`${(540 / 1440) * 100}%`)
  })
})

describe("what lies over what", () => {
  it("puts blocked time under the day's cards, and no other thing: work over a meeting can be read", async () => {
    const busy = (id: string, kind: "block" | "unavailable") => ({
      id, kind, note: null, title: kind === "block" ? null : "Dentist", start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z`, allDay: false, repeat: null,
      bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T10:00:00.000Z`, seriesEnd: `${TODAY}T11:00:00.000Z`,
    })
    show({ blocks: [block("a", "10:30", "11:30")], busy: [busy("b", "block"), busy("c", "unavailable")] })
    await screen.findByTestId("cal-item-a")
    const slots = [...document.querySelectorAll<HTMLElement>(".cal-slot")]
    expect(slots.filter((slot) => slot.hasAttribute("data-ground")).map((slot) => slot.dataset.testid)).toEqual([expect.stringContaining("b")])
    expect(slots).toHaveLength(3)
  })
})

describe("where the hours open", () => {
  it("puts now a third of the way down when today is shown", async () => {
    show()
    const hours = await screen.findByTestId("hours-scroll")
    // 20:00 is 1120px down at 56px an hour, and a third of 600px is 200.
    expect(hours.scrollTop).toBe(920)
  })

  it("opens half an hour before the first of the working hours and the first item when today is not shown", async () => {
    setCalendarUi({ anchor: "2026-03-09" })
    const { unmount } = show()
    expect((await screen.findByTestId("hours-scroll")).scrollTop).toBe(((9 * 60 - 30) / 60) * 56)
    unmount()
    resetCalendarUi()
    setCalendarUi({ anchor: "2026-03-09" })
    show({ blocks: [block("a", "06:30", "07:30", { start: "2026-03-09T06:30:00.000Z", end: "2026-03-09T07:30:00.000Z" })] })
    expect((await screen.findByTestId("hours-scroll")).scrollTop).toBe(6 * 56)
  })

  it("is not moved afterwards: not by new data, and not by stepping a week", async () => {
    show()
    const hours = await screen.findByTestId("hours-scroll")
    hours.scrollTop = 123
    calls.getCalendar.mockResolvedValue(calendarFixture({ blocks: [block("a", "03:00", "04:00", { start: "2026-03-13T03:00:00.000Z", end: "2026-03-13T04:00:00.000Z" })] }))
    fireEvent.click(screen.getByRole("button", { name: "Next week" }))
    // The new week's data has arrived and is drawn, in the same hours area, where it was left.
    expect(await screen.findByTestId("cal-item-a")).toBeTruthy()
    expect(screen.getByTestId("hours-scroll")).toBe(hours)
    expect(hours.scrollTop).toBe(123)
  })
})

describe("how many days Week shows", () => {
  it.each([[1000, 7], [1400, 10], [1900, 14], [4000, 14], [700, 7]])("shows %ipx wide as %i days, whatever the window", async (width, days) => {
    size.width = width
    show()
    await screen.findByTestId("hours-scroll")
    await waitFor(() => expect(columns()).toHaveLength(days))
    // Every one of them, a weekend as much as a weekday, since a day you cannot see is one you cannot put anything on.
    expect([...columns()].map((column) => (column as HTMLElement).dataset.calColumn)).toContain("2026-03-07")
  })

  it("starts today, and Previous and Next step 7 days whatever it shows", async () => {
    size.width = 1400
    show()
    await waitFor(() => expect(columns()).toHaveLength(10))
    expect((columns()[0] as HTMLElement).dataset.calColumn).toBe(TODAY)
    fireEvent.click(screen.getByRole("button", { name: "Next week" }))
    await waitFor(() => expect((columns()[0] as HTMLElement).dataset.calColumn).toBe("2026-03-13"))
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }))
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }))
    await waitFor(() => expect((columns()[0] as HTMLElement).dataset.calColumn).toBe("2026-02-27"))
  })

  it("has Day, Week, Month and Agenda, and a stored 7 days opens Week", async () => {
    setCalendarUi({ mode: "7days" as never })
    show()
    await screen.findByTestId("hours-scroll")
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).labels?.[0]?.textContent)).toEqual(["Day", "Week", "Month", "Agenda"])
    expect((screen.getByRole("radio", { name: "Week" }) as HTMLInputElement).checked).toBe(true)
    expect(columns().length).toBeGreaterThanOrEqual(7)
  })
})

describe("the note of blocked time", () => {
  it("goes in the longest stretch no card lies over", () => {
    expect(coveredOf(840, 930, [], 1)).toEqual({ above: 0, below: 0 })
    expect(coveredOf(840, 930, [{ start: 810, end: 870 }, { start: 840, end: 885 }], 1)).toEqual({ above: 45, below: 0 })
    expect(coveredOf(840, 960, [{ start: 900, end: 915 }], 1)).toEqual({ above: 0, below: 60 })
  })

  it("stays where it was under cards that hide all of it", () => {
    expect(coveredOf(840, 930, [{ start: 800, end: 1000 }], 1)).toBeUndefined()
  })
})
