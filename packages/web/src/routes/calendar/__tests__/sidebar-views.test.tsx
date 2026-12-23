import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { installVirtualLayout, type VirtualLayout } from "@/test/virtual-layout"
import { calendarUiNow, resetCalendarUi, setCalendarUi } from "../calendar-store"
import SidebarDay from "../sidebar-day"
import { SidebarFrame } from "../sidebar-frame"
import { calendarFixture, SETTINGS } from "./fixtures"

/** The sidebar's Day, Agenda and Month, and that where it looks is its own and not the tab's. Today is Friday 6 March 2026, 08:00 UTC. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn() }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: null }) }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: async () => ({}), patchTodoSchedule: vi.fn() }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const KEY = "hundredfold-calendar-sidebar-view"
const addDays = (day: string, count: number) => new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10)
const work = (day: string): BlockWire => ({
  id: `b${day}`, todoId: `TSK-${day}`, title: `Work ${day}`, start: `${day}T09:00:00.000Z`, end: `${day}T10:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "",
})
/** A block on every day read, from today on. */
const everyDay = ({ from, to }: { from: string; to: string }): CalendarWire => {
  const blocks: BlockWire[] = []
  for (let day = from < TODAY ? TODAY : from; day <= to; day = addDays(day, 1)) blocks.push(work(day))
  return calendarFixture({ blocks, from: `${from}T00:00:00.000Z`, to: `${addDays(to, 1)}T00:00:00.000Z` })
}
const inApp = (view: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>
const show = () => render(inApp(<SidebarDay />))
const name = () => screen.getByRole("button", { name: /Choose a day$/ }).getAttribute("aria-label")
async function choose(view: string) {
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: /^View: / }))
  await user.click(await screen.findByRole("menuitemradio", { name: view }))
}

let layout: VirtualLayout
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  calls.getCalendar.mockImplementation(async (query: { from: string; to: string }) => everyDay(query))
  layout = installVirtualLayout(150, 600, { scroller: ".cal-ag", row: "[data-index]", rowId: "data-key" }, () => 0, { eagerBinding: true })
})
afterEach(() => {
  cleanup()
  layout.release()
  localStorage.clear()
})

describe("the sidebar's views", () => {
  it("are Day, Agenda and Month, and Day until another is picked", async () => {
    show()
    expect(await screen.findByTestId("hours-scroll")).toBeTruthy()
    await userEvent.setup().click(screen.getByRole("button", { name: "View: Day" }))
    expect((await screen.findAllByRole("menuitemradio")).map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([["Day", "true"], ["Agenda", "false"], ["Month", "false"]])
  })

  it("change what is over the lists, which stay, and leave the tab's view and day alone", async () => {
    setCalendarUi({ mode: "week", anchor: "2026-03-20" })
    show()
    await screen.findByTestId("hours-scroll")
    await choose("Agenda")
    expect(await screen.findByTestId("agenda-list")).toBeTruthy()
    expect(screen.queryByRole("group", { name: "Day" })).toBeNull()
    expect(screen.queryByTestId("hours-scroll")).toBeNull()
    expect(within(screen.getByTestId("calendar-lists")).getByText("Unscheduled")).toBeTruthy()
    expect(name()).toBe("March 2026. Choose a day")
    await choose("Month")
    expect(await screen.findByTestId("small-month")).toBeTruthy()
    expect(screen.getByTestId("calendar-lists")).toBeTruthy()
    const { mode, anchor, listTop } = calendarUiNow()
    expect({ mode, anchor, listTop }).toEqual({ mode: "week", anchor: "2026-03-20", listTop: undefined })
  })

  it("open on the one picked last, its frame too, and on Day for a stored view that is not one of them", async () => {
    const first = show()
    await choose("Agenda")
    expect(localStorage.getItem(KEY)).toBe("agenda")
    first.unmount()
    const frame = render(inApp(<SidebarFrame />))
    expect(screen.getByRole("button", { name: "Agenda" })).toBeTruthy()
    expect(screen.queryByRole("group", { name: "Day" })).toBeNull()
    frame.unmount()
    const again = show()
    expect(await screen.findByTestId("agenda-list")).toBeTruthy()
    again.unmount()
    localStorage.setItem(KEY, "week")
    show()
    expect(await screen.findByRole("button", { name: "View: Day" })).toBeTruthy()
  })
})

describe("the sidebar's Agenda", () => {
  beforeEach(() => localStorage.setItem(KEY, "agenda"))

  it("begins today on the week's own read, and does not follow the tab", async () => {
    show()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    expect(calls.getCalendar.mock.calls.map(([query]) => [query.from, query.to])).toEqual([["2026-02-27", "2026-04-07"]])
    act(() => setCalendarUi({ anchor: "2026-03-20" }))
    act(() => setCalendarUi({ anchor: "2026-03-02", focusBlock: `b${TODAY}` }))
    expect(layout.scrollTop()).toBe(0)
    // Show in calendar is the tab's to answer.
    expect(calendarUiNow().focusBlock).toBe(`b${TODAY}`)
    expect(screen.getByRole("button", { name: "View: Agenda" })).toBeTruthy()
  })

  it("steps a week from the day at its top, and not before today", async () => {
    show()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    const previous = () => screen.getByRole<HTMLButtonElement>("button", { name: "Previous week" })
    expect(previous().disabled).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Next week" }))
    await screen.findByTestId("agenda-day-2026-03-13")
    await waitFor(() => expect(previous().disabled).toBe(false))
    fireEvent.click(previous())
    await waitFor(() => expect(layout.scrollTop()).toBe(0))
    await waitFor(() => expect(previous().disabled).toBe(true))
    expect(calendarUiNow().anchor).toBeUndefined()
  })

  it("goes to a day picked from the month, which has none before today", async () => {
    show()
    await screen.findByTestId(`agenda-day-${TODAY}`)
    fireEvent.click(screen.getByRole("button", { name: /Choose a day$/ }))
    const picker = within(await screen.findByRole("dialog", { name: "Choose a day" }))
    expect(picker.getByRole<HTMLButtonElement>("button", { name: /^Thursday 5 March 2026/ }).disabled).toBe(true)
    fireEvent.click(picker.getByRole("button", { name: /^Friday 20 March 2026/ }))
    await screen.findByTestId("agenda-day-2026-03-20")
    await waitFor(() => expect(layout.scrollTop()).toBeGreaterThan(0))
  })

  it("opens a day in the sidebar's own Day by its name", async () => {
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Sunday 8 March. Open the day" }))
    expect(await screen.findByTestId("hours-scroll")).toBeTruthy()
    expect(name()).toBe("Sunday 8 March. Choose a day")
    expect(localStorage.getItem(KEY)).toBe("day")
    expect(calendarUiNow().mode).toBe("week")
  })
})

describe("the sidebar's Month", () => {
  it("lists the day picked in it, steps a month, and keeps the day for Day", async () => {
    localStorage.setItem(KEY, "month")
    show()
    fireEvent.click(within(await screen.findByTestId("small-month")).getByRole("button", { name: /^Thursday 12 Mar/ }))
    expect(within(await screen.findByRole("region", { name: "Thursday 12 March" })).getByText("Work 2026-03-12")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Next month" }))
    expect(name()).toBe("April 2026. Choose a day")
    await choose("Day")
    expect(name()).toBe("Wednesday 1 April. Choose a day")
    expect(calendarUiNow().anchor).toBeUndefined()
  })
})
