import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { BusyWire, CalendarWire } from "@/lib/calendar-api"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

/** Blocked time on the grid: what each kind looks like, and how it is opened, selected and deleted (plan call C72, point 26). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), deleteBusy: vi.fn(), resetOverride: vi.fn(), notice: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  deleteBusy: calls.deleteBusy,
  resetOverride: calls.resetOverride,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/notices", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/notices")>()), raiseNotice: calls.notice }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/todos/use-todos", () => ({ useOrg: () => ({ data: { employees: [] } }) }))

const TODAY = "2026-03-06"
const NOTE = "Deep work on the quarterly report, and no meetings please, not even short ones"

const busy = (patch: Partial<BusyWire> = {}): BusyWire => ({
  id: "busy_1", kind: "block", note: NOTE, title: "Writing", start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false,
  repeat: null, bufferBeforeMin: 0, bufferAfterMin: 0, seriesStart: `${TODAY}T13:00:00.000Z`, seriesEnd: `${TODAY}T14:00:00.000Z`, ...patch,
})

function show(data: Partial<CalendarWire> = {}) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><DesktopCalendar withLists={false} /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const cardOf = async (name: RegExp) => within(await screen.findByTestId("hours-scroll")).findByRole("button", { name })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  calls.deleteBusy.mockResolvedValue({})
  calls.resetOverride.mockResolvedValue({})
})

describe("Block time", () => {
  it("is hatched, with its note inside in 11px text, wrapped and then cut, and the whole note in its name", async () => {
    show({ busy: [busy()] })
    const card = await cardOf(/^Writing/)
    expect(card.dataset.tone).toBe("block")
    expect(card.className).toContain("repeating-linear-gradient")
    const note = within(card).getByText(NOTE)
    expect(note.className).toContain("text-[11px]")
    expect(note.className).toContain("line-clamp-3")
    expect(note.className).not.toContain("truncate")
    expect(card.getAttribute("aria-label")).toBe(`Writing, Block time, ${NOTE}`)
  })

  it("is named for what it is when it has no title, and says nothing of a note its reader is not shown", async () => {
    show({ busy: [busy({ title: null, note: null })] })
    const card = await cardOf(/^Block time/)
    expect(card.getAttribute("aria-label")).toBe("Block time")
  })

  it("is one button: a click or Enter opens its editor, which has Delete", async () => {
    show({ busy: [busy()] })
    const card = await cardOf(/^Writing/)
    expect(within(card).queryAllByRole("button")).toHaveLength(0)
    await userEvent.click(card)
    expect(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Delete" })).toBeTruthy()
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    card.focus()
    await userEvent.keyboard("{Enter}")
    expect(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Delete" })).toBeTruthy()
  })

  it.each(["Delete", "Backspace"])("is deleted by %s on it, focused, and the way back is Undo in Recent changes", async (key) => {
    show({ busy: [busy()] })
    const card = await cardOf(/^Writing/)
    card.focus()
    fireEvent.keyDown(card, { key })
    await waitFor(() => expect(calls.deleteBusy).toHaveBeenCalledWith("busy_1"))
    await waitFor(() => expect(calls.notice).toHaveBeenCalledWith(expect.objectContaining({ title: "Deleted Writing", description: expect.stringContaining("Recent changes") })))
  })

  it("says why when it cannot be deleted, and is kept", async () => {
    calls.deleteBusy.mockRejectedValue(new ApiError(409, "That time is not yours to change"))
    show({ busy: [busy()] })
    const card = await cardOf(/^Writing/)
    fireEvent.keyDown(card, { key: "Delete" })
    expect(await screen.findByText("That time is not yours to change")).toBeTruthy()
    expect(calls.notice).not.toHaveBeenCalled()
  })
})

describe("the other kinds of blocked time", () => {
  it("are an outlined Fixed event and a flat grey Unavailable, which Delete does not touch", async () => {
    show({ busy: [
      busy({ id: "fixed", kind: "event", title: "Team meeting", note: null }),
      busy({ id: "away", kind: "unavailable", title: "School run", note: null, start: `${TODAY}T15:00:00.000Z`, end: `${TODAY}T16:00:00.000Z`, seriesStart: `${TODAY}T15:00:00.000Z`, seriesEnd: `${TODAY}T16:00:00.000Z` }),
    ] })
    const meeting = await cardOf(/^Team meeting/)
    const away = await cardOf(/^School run/)
    expect([meeting.dataset.tone, away.dataset.tone]).toEqual(["event", "busy"])
    expect(meeting.className).toContain("border-[var(--text-primary)]")
    expect(meeting.className).not.toContain("repeating-linear-gradient")
    expect(away.className).not.toContain("repeating-linear-gradient")
    fireEvent.keyDown(meeting, { key: "Delete" })
    fireEvent.keyDown(away, { key: "Backspace" })
    expect(calls.deleteBusy).not.toHaveBeenCalled()
  })
})

describe("hours an older day change closed", () => {
  it("are hatched and can be selected, and offer to reset that day", async () => {
    show({ overrides: [{ date: TODAY, kind: "start_later", ranges: [["11:00", "24:00"]], reason: null }] })
    const hatched = await within(await screen.findByTestId("hours-scroll")).findByRole("button", { name: /Hours closed on Friday 6 Mar/ })
    expect(hatched.className).toContain("repeating-linear-gradient")
    await userEvent.click(hatched)
    await userEvent.click(await screen.findByRole("button", { name: "Reset to normal hours" }))
    await waitFor(() => expect(calls.resetOverride).toHaveBeenCalledWith(undefined, TODAY))
  })

  it("are shaded and not hatched when the day is a day off, which is named above the day", async () => {
    show({ overrides: [{ date: TODAY, kind: "off", ranges: [], reason: null }] })
    const hours = await screen.findByTestId("hours-scroll")
    expect(within(hours).queryByRole("button", { name: /Hours closed/ })).toBeNull()
    const shaded = within(hours).getAllByTestId("rest-hours")
    expect(shaded.some((band) => band.style.height === "100%")).toBe(true)
    expect(shaded.every((band) => !band.className.includes("repeating-linear-gradient"))).toBe(true)
    expect(within(screen.getByTestId(`day-header-${TODAY}`)).getByText("Day off")).toBeTruthy()
  })
})
