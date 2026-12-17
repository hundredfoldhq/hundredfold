import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { CalendarWire } from "@/lib/calendar-api"
import { activePaneTabDrag, PANE_TAB_DND_MIME } from "@/routes/chat/layout/pane-tab-dnd"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { SidebarFrame } from "../sidebar-frame"
import SidebarDay from "../sidebar-day"
import { calendarFixture, SETTINGS } from "./fixtures"

/** The calendar's frame is there at once, and what is read fills it without moving it (rule 13). View all goes into the tabs. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn() }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: null }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const inApp = (view: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>

/** The rows over the hours come with the data: in a browser they push the hours down by their height. */
const ROWS_PX = 64
const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop")!

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T10:40:00.000Z`))
  resetCalendarUi()
  Object.defineProperty(HTMLElement.prototype, "offsetTop", { configurable: true, get() { return document.querySelector("[data-testid=strips]") ? 100 + ROWS_PX : 100 } })
})
afterEach(() => Object.defineProperty(HTMLElement.prototype, "offsetTop", offsetTop))

describe("before anything has been read", () => {
  it.each([["the sidebar's own code", <SidebarFrame key="f" />], ["its data", <SidebarDay key="d" />]])("the sidebar without %s has its date, its week, the hours and the time now, and no counts", (_what, view) => {
    calls.getCalendar.mockReturnValue(new Promise(() => {}))
    render(inApp(view))
    expect(screen.getByRole("heading", { name: "Calendar" })).toBeTruthy()
    expect(screen.getByText("Friday 6 March")).toBeTruthy()
    expect(screen.getByRole("group", { name: "Day" }).querySelectorAll("button")).toHaveLength(7)
    expect(screen.getByText("10:40")).toBeTruthy()
    expect(screen.getByText("12:00")).toBeTruthy()
    expect(screen.getByText("At risk")).toBeTruthy()
    expect(screen.queryByText(/loading/i)).toBeNull()
    expect(screen.queryByText("0")).toBeNull()
  })

  it("the tab has its days, its hours and the time now, and nothing can be made on them yet", () => {
    calls.getCalendar.mockReturnValue(new Promise(() => {}))
    render(inApp(<DesktopCalendar withLists={false} />))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("6 – 12 March 2026")
    expect(document.querySelectorAll("[data-cal-column]")).toHaveLength(7)
    expect(screen.getByTestId("now-line")).toBeTruthy()
    expect(screen.queryByTestId("slot-stop")).toBeNull()
    fireEvent.pointerDown(document.querySelector("[data-cal-column]")!, { button: 0, pointerType: "mouse" })
    fireEvent.pointerUp(window)
    expect(screen.queryByTestId("slot-mark")).toBeNull()
    expect(screen.queryByText(/loading/i)).toBeNull()
  })
})

describe("when the first read fails", () => {
  it.each([["the tab", <DesktopCalendar key="t" withLists={false} />], ["the sidebar", <SidebarDay key="s" />], ["the phone", <PhoneCalendar key="p" />]])("%s says so over its hours, and tries again when asked", async (_what, view) => {
    calls.getCalendar.mockRejectedValueOnce(new ApiError(503, "The calendar is being moved"))
    render(inApp(view))
    const said = await screen.findByRole("alert")
    expect(said.textContent).toContain("Couldn't load the calendar. The calendar is being moved")
    expect(screen.getByTestId("hours-frame")).toBeTruthy()
    calls.getCalendar.mockResolvedValue(calendarFixture())
    fireEvent.click(within(said).getByRole("button", { name: "Try again" }))
    await screen.findByTestId("hours-scroll")
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

describe("when it has been read", () => {
  it("fills the same hours, scrolled by as much as the rows over them pushed them down", async () => {
    let answer: (data: CalendarWire) => void = () => {}
    calls.getCalendar.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    render(inApp(<SidebarDay />))
    const hours = screen.getByTestId("hours-frame")
    const before = hours.scrollTop
    expect(before).toBeGreaterThan(0)
    answer(calendarFixture({ deadlines: [{ todoId: "TSK-1", title: "Send it", dueAt: `${TODAY}T00:00:00.000Z`, dateOnly: true, kind: "soft", state: null }] }))
    await screen.findByTestId("strips")
    expect(screen.getByTestId("hours-scroll")).toBe(hours)
    expect(hours.scrollTop).toBe(before + ROWS_PX)
  })
})

describe("View all", () => {
  it("is dragged as the calendar's tab, which comes from no strip, and stops being so when it is let go of", () => {
    render(inApp(<SidebarFrame />))
    const link = screen.getByRole("link", { name: "View all: open the Calendar tab" })
    const sent = new Map<string, string>()
    const dataTransfer = { setData: (type: string, value: string) => void sent.set(type, value), setDragImage: vi.fn(), effectAllowed: "" }
    fireEvent.dragStart(link, { dataTransfer })
    expect(JSON.parse(sent.get(PANE_TAB_DND_MIME)!)).toEqual({ groupId: "", tabId: "calendar:" })
    expect(link.hasAttribute("data-dragged")).toBe(true)
    fireEvent.dragEnd(link)
    expect(activePaneTabDrag()).toBeNull()
    expect(link.hasAttribute("data-dragged")).toBe(false)
  })
})
