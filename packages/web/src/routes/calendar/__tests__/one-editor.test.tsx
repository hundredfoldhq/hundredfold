import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BusyWire } from "@/lib/calendar-api"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture, SETTINGS } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** The calendar has one editor open at a time, and one that somebody has changed is the one that stays (plan call C98). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls, getCalendarSettings: async () => SETTINGS,
}))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "ops" }] }))

const TODAY = "2026-03-06"
const busy = (id: string, title: string, from: string, to: string): BusyWire => ({
  id, kind: "unavailable", title, note: null, start: `${TODAY}T${from}:00.000Z`, end: `${TODAY}T${to}:00.000Z`, allDay: false, repeat: null,
  bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T${from}:00.000Z`, seriesEnd: `${TODAY}T${to}:00.000Z`,
})

function show(view: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>,
  )
}

const editors = () => screen.queryAllByRole("dialog")
const card = (name: RegExp) => screen.findByRole("button", { name })
const note = () => screen.getByLabelText<HTMLInputElement>("Note (optional)")

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T12:00:00.000Z`))
  resetCalendarUi()
  calls.getCalendar.mockResolvedValue(calendarFixture({ busy: [busy("busy_1", "Dentist", "13:00", "14:00"), busy("busy_2", "School run", "15:00", "16:00")] }))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series: [seriesFixture()] })
})

describe("an editor somebody has changed", () => {
  it.each([["its own card", /^Dentist/], ["another card", /^School run/]])("stays the only one when %s is pressed, with what was typed and the focus, and Escape closes it", async (_what, name) => {
    show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await card(/^Dentist/))
    await userEvent.type(note(), "Bring the form")
    await userEvent.click(await card(name))
    expect(editors()).toHaveLength(1)
    expect(note().value).toBe("Bring the form")
    expect(editors()[0]!.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(editors()).toHaveLength(0))
  })

  it("stays the only one when something else is chosen from Add", async () => {
    show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await card(/^Dentist/))
    await userEvent.type(note(), "Bring the form")
    await userEvent.click(await card(/^Add to the calendar/))
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Fixed event/ }))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(screen.queryByRole("dialog", { name: "Fixed event" })).toBeNull()
    expect(note().value).toBe("Bring the form")
    await waitFor(() => expect(editors()[0]!.contains(document.activeElement)).toBe(true))
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(editors()).toHaveLength(0))
  })

  it("is the only one of the tab and the sidebar, which both show its day", async () => {
    show(<><div data-testid="side"><SidebarDay /></div><div data-testid="tab"><DesktopCalendar withLists={false} /></div></>)
    await userEvent.click(await within(screen.getByTestId("tab")).findByRole("button", { name: /^Dentist/ }))
    await userEvent.type(note(), "Bring the form")
    await userEvent.click(await within(screen.getByTestId("side")).findByRole("button", { name: /^Dentist/ }))
    expect(editors()).toHaveLength(1)
    expect(note().value).toBe("Bring the form")
  })

  it("leaves nothing open behind it when its calendar is closed", async () => {
    const { unmount } = show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await card(/^Dentist/))
    await userEvent.type(note(), "Bring the form")
    unmount()
    show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await card(/^School run/))
    expect(await screen.findByRole("dialog")).toBeTruthy()
  })

  it("is a repeat's too: one changed outlives a press outside it, and one that is not goes", async () => {
    show(<SidebarDay />)
    await userEvent.click(await screen.findByRole("button", { name: /^Repeating/ }))
    const edit = async () => {
      await userEvent.click(await card(/Weekly review, repeating/))
      return screen.findByRole("dialog", { name: "Edit repeating Todo" })
    }
    const pressOutside = () => userEvent.click(document.querySelector<HTMLElement>("[data-slot=dialog-overlay]")!)
    await userEvent.click(within(await edit()).getByRole("switch", { name: "Paused" }))
    await pressOutside()
    const form = screen.getByRole("dialog", { name: "Edit repeating Todo" })
    await userEvent.click(within(form).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await edit()
    await pressOutside()
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})

describe("an editor nobody has changed", () => {
  it("gives way to one opened in the sidebar", async () => {
    show(<><div data-testid="side"><SidebarDay /></div><DesktopCalendar withLists={false} /></>)
    const side = await within(screen.getByTestId("side")).findByRole("button", { name: /^School run/ })
    fireEvent.click((await screen.findAllByRole("button", { name: /^Dentist/ }))[1]!)
    expect(screen.getByDisplayValue("Dentist")).toBeTruthy()
    fireEvent.click(side)
    expect(editors()).toHaveLength(1)
    expect(screen.getByDisplayValue("School run")).toBeTruthy()
  })

  it("gives way to the next, which keeps the focus", async () => {
    show(<DesktopCalendar withLists={false} />)
    const [first, second] = [await card(/^Dentist/), await card(/^School run/)]
    await userEvent.click(first)
    expect(screen.getByDisplayValue("Dentist")).toBeTruthy()
    // As a keyboard or a screen reader presses it: with no pointer, so nothing has closed the first.
    fireEvent.click(second)
    await act(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(editors()).toHaveLength(1)
    expect(screen.getByDisplayValue("School run")).toBeTruthy()
    expect(editors()[0]!.contains(document.activeElement)).toBe(true)
  })
})
