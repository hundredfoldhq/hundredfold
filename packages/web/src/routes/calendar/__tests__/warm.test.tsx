import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { resetCalendarUi } from "../calendar-store"
import { CalendarSidebar } from "../calendar-sidebar"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { warmCalendar } from "../warm"
import { calendarFixture, SETTINGS } from "./fixtures"

/** The calendar's reads are made together and ahead of the views, and a view asks for none of them again. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getCalendarSettings: vi.fn(), getSeries: vi.fn() }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: null }) }))
vi.mock("@/hooks/use-time-zone", async () => ({ useTimeZone: (await import("@/lib/todo-dates")).browserTimeZone }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("../use-calendar-state", () => ({ useCalendarState: () => "on" }))

// The app's own defaults, which the warm reads have to hold under.
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000, refetchOnMount: false } } })
const inApp = (view: React.ReactNode, qc = client()) => render(<QueryClientProvider client={qc}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>)
const asked = () => [calls.getCalendar, calls.getCalendarSettings, calls.getSeries].map((call) => call.mock.calls.length)

beforeEach(() => {
  vi.clearAllMocks()
  resetCalendarUi()
  calls.getCalendar.mockImplementation(async () => calendarFixture())
  calls.getCalendarSettings.mockImplementation(async () => SETTINGS)
  calls.getSeries.mockImplementation(async () => ({ owner: "@operator", series: [] }))
})

describe("warming the calendar", () => {
  it("asks for all it opens on at once, waiting for none of it", () => {
    for (const call of Object.values(calls)) call.mockReturnValue(new Promise(() => {}))
    void warmCalendar(client())
    expect(asked()).toEqual([1, 1, 1])
  })

  it.each([
    ["the sidebar", () => <SidebarDay />],
    ["the tab", () => <DesktopCalendar withLists />],
    ["a phone", () => <PhoneCalendar />],
  ])("%s draws what was warmed in its first commit, and asks for nothing again", async (_where, view) => {
    const qc = client()
    await warmCalendar(qc)
    inApp(view(), qc)
    expect(screen.queryByTestId("time-frame")).toBeNull()
    expect(screen.getByTestId("time-grid")).toBeTruthy()
    expect(asked()).toEqual([1, 1, 1])
  })

  it("the section opens with no frame in between once its code and reads are here", async () => {
    const qc = client()
    await warmCalendar(qc)
    inApp(<CalendarSidebar />, qc)
    expect(screen.queryByTestId("sidebar-frame")).toBeNull()
    expect(screen.getByTestId("calendar-lists")).toBeTruthy()
  })
})

it("the sidebar asks for the repeating Todos its lists count while the calendar is still being read", async () => {
  calls.getCalendar.mockReturnValue(new Promise(() => {}))
  inApp(<SidebarDay />)
  await waitFor(() => expect(calls.getSeries).toHaveBeenCalledTimes(1))
})
