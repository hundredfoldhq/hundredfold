import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { isValidElement } from "react"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, PreviewWire, SeriesWire, StartWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture } from "./fixtures"
import { laterTime } from "../series/series-form"
import { seriesFixture } from "./series-fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getSeries: vi.fn(), createSeries: vi.fn(), patchSeries: vi.fn(), deleteSeries: vi.fn(), skipOccurrence: vi.fn(),
}))

const moves = vi.hoisted(() => ({ confirming: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ todoId: "TSK-11", estimateMin: 60, estimateKind: "confirmed", progressMin: 0, remainingMin: 60, autoSchedule: true, scheduleId: null, noChunks: false, minChunkMin: null, deadlineKind: "soft", version: 3 }),
  patchTodoSchedule: vi.fn(),
  getCalendarSchedules: async () => [{ id: "sch_work", name: "Work hours" }, { id: "sch_evenings", name: "Evenings" }],
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/lib/private-board-move-confirm", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/private-board-move-confirm")>()), confirmingPrivateMove: moves.confirming }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
const who = vi.hoisted(() => ({ member: false }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => (who.member ? { user: "u", boards: [] } : null) }))
vi.mock("@/hooks/use-employees", () => ({
  useOrg: () => ({ data: { employees: [
    { name: "ada", displayName: "Ada", department: "ops", rank: "employee" }, { name: "bo", displayName: "Bo", department: "home", rank: "employee" },
    { name: "mia", displayName: "Mia", department: "mine", rank: "employee" },
  ] } }),
}))
vi.mock("../series/use-series-boards", () => ({
  useSeriesBoards: () => [{ value: "ops", label: "ops" }, { value: "home", label: "home" }, { value: "mine", label: "Personal", personal: true }],
}))

const TODAY = "2026-03-06"

const block = (patch: Partial<BlockWire>): BlockWire => ({
  id: "wb_1", todoId: "TSK-11", title: "Weekly review", start: `${TODAY}T18:00:00.000Z`, end: `${TODAY}T19:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "Earliest free time", ...patch,
})

let client: QueryClient

/** `series` is what the list holds, or the error reading it fails with, or a promise that never settles for one still loading.
 *  `app` is the app's own kind of router, which leaving the page can be held back in. */
function show(view: React.ReactNode, series: SeriesWire[] | Error | Promise<never>, data: Partial<CalendarWire> = {}, app = false) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  if (Array.isArray(series)) calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  else calls.getSeries.mockImplementation(() => (series instanceof Error ? Promise.reject(series) : series))
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      {app ? <RouterProvider router={createMemoryRouter([{ path: "/calendar", element: view }], { initialEntries: ["/calendar"] })} /> : <MemoryRouter>{view}</MemoryRouter>}
    </QueryClientProvider>,
  )
  if (isValidElement(view) && view.type === SidebarDay) void openLists()
}

/** The sidebar's lists are rows that open in place: every test here is about what is in them. */
async function openLists() {
  for (const name of [/^At risk/, /^Repeating/]) fireEvent.click(await screen.findByRole("button", { name, expanded: false }))
}

beforeEach(() => {
  vi.clearAllMocks()
  moves.confirming.mockImplementation((run: (confirm: boolean) => Promise<unknown>) => run(false))
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  who.member = false
})

describe("the repeating list, live", () => {
  it("lists the series in the sidebar with its stack and its warning in words", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: { kind: "stack_full", open: 5, limit: 5, waiting: 3 } })])
    const row = await screen.findByRole("button", { name: /Weekly review, repeating\./ })
    expect(within(row).getByText("Every Fri · 1h · Must-do · ×2 overdue")).toBeTruthy()
    expect(within(row).getByText("Stack full (5 of 5): 3 waiting")).toBeTruthy()
    expect(calls.getSeries).toHaveBeenCalledWith(undefined)
  })

  it("opens the repeat a Todo's page asked for, once", async () => {
    setCalendarUi({ focusSeries: "ser_1" })
    show(<DesktopCalendar withLists={false} />, [seriesFixture()])
    expect(await screen.findByRole("dialog", { name: "Edit repeating Todo" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    // Spent: opening the list of repeats afterwards opens none of them.
    fireEvent.click(screen.getByRole("button", { name: "At risk, unscheduled and repeating" }))
    expect(await screen.findAllByRole("button", { name: /Weekly review, repeating/ })).toHaveLength(1)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("puts a full stack on the at-risk list, opening the series (FR-044)", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: { kind: "stack_full", open: 5, limit: 5, waiting: 3 } })], { atRisk: [] })
    const risk = await screen.findByRole("region", { name: "At risk" })
    const row = within(risk).getByRole("button", { name: /Weekly review, repeating: stack full/ })
    expect(within(row).getByText("Stack full. 5 open, 3 waiting")).toBeTruthy()
    fireEvent.click(row)
    expect(await screen.findByRole("dialog", { name: "Edit repeating Todo" })).toBeTruthy()
  })

  it("shows one on a board its owner lost with no title, to move with a new one or delete", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ private: true, template: { title: "" }, occurrences: [], problem: { code: "board_unreadable", message: "x" } })])
    fireEvent.click(await screen.findByRole("button", { name: /Private repeating Todo, repeating/ }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    expect(within(dialog).queryByRole("button", { name: "Delete and close them" })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Mine" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_1", expect.objectContaining({ board: "ops", template: expect.objectContaining({ title: "Mine" }) })))
  })

  it("lists them on the phone's daily home too, and draws nothing with none", async () => {
    show(<PhoneCalendar />, [seriesFixture({ problem: { code: "board_unreadable", message: "x" } })])
    fireEvent.click(await screen.findByRole("button", { name: "Repeating 1" }))
    expect(await screen.findByText(/Its board is no longer readable/)).toBeTruthy()
  })

  it("is always there: with none it says what a repeating Todo is and offers to make the first", async () => {
    show(<SidebarDay />, [])
    const section = await screen.findByRole("region", { name: "Repeating" })
    await waitFor(() => expect(within(section).getByText(/makes itself again each day, week or month/)).toBeTruthy())
    // No count: nothing is listed.
    expect(within(section).queryByText("0")).toBeNull()
    fireEvent.click(within(section).getByRole("button", { name: "New repeating Todo" }))
    // The same editor as the + menu's, empty.
    const dialog = await screen.findByRole("dialog", { name: "New repeating Todo" })
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("")
  })

  it("does not say there are none while the list loads or cannot be read", async () => {
    show(<SidebarDay />, new Error("offline"))
    const section = await screen.findByRole("region", { name: "Repeating" })
    await waitFor(() => expect(within(section).getByText(/Couldn't load your repeating Todos/)).toBeTruthy())
    expect(within(section).queryByText(/makes itself again/)).toBeNull()
    expect(within(section).queryByRole("button", { name: "New repeating Todo" })).toBeNull()
    expect(within(section).queryByText("0")).toBeNull()
    // Trying again, while it loads, it still does not say there are none.
    calls.getSeries.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(within(section).getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(within(section).getByText(/Reading your repeating Todos/)).toBeTruthy())
    expect(within(section).queryByText(/makes itself again/)).toBeNull()
  })
})

describe("cards of a repeating Todo's occurrences", () => {
  it("counts the stack on the oldest open occurrence only", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], {
      blocks: [block({ id: "wb_1", todoId: "TSK-11" }), block({ id: "wb_2", todoId: "TSK-12", start: `${TODAY}T15:00:00.000Z`, end: `${TODAY}T16:00:00.000Z` })],
    })
    const labels = () => screen.getAllByRole("button", { name: /Weekly review(?!, repeating)/ }).map((card) => card.getAttribute("aria-label") ?? "")
    await waitFor(() => expect(labels().filter((label) => label.includes("×2 overdue"))).toHaveLength(1))
    expect(labels()).toHaveLength(2)
    expect(labels().find((label) => label.includes("TSK-11"))).toContain("×2 overdue")
  })

  it("shows a skipped occurrence faded, struck and named as skipped", async () => {
    const skipped = seriesFixture({
      occurrences: [{ seriesId: "ser_1", periodStart: "2026-03-06", todoId: "TSK-11", dueAt: `${TODAY}T23:00:00.000Z`, outcome: "skipped", closedAt: `${TODAY}T23:00:00.000Z`, status: "cancelled" }],
      openCount: 0, overdueCount: 0,
    })
    show(<DesktopCalendar withLists={false} />, [skipped], { blocks: [block({})] })
    const card = await screen.findByRole("button", { name: /Weekly review(?!, repeating)/ })
    await waitFor(() => expect(card.getAttribute("data-tone")).toBe("skipped"))
    expect(card.getAttribute("aria-label")).toContain("Skipped")
  })

  it("skips an open occurrence by hand from its block", async () => {
    calls.skipOccurrence.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { blocks: [block({})] })
    fireEvent.click(within(await screen.findByTestId("cal-item-wb_1")).getByRole("button", { name: /^Weekly review/ }))
    fireEvent.click(await screen.findByRole("button", { name: "Skip this one" }))
    await waitFor(() => expect(calls.skipOccurrence).toHaveBeenCalledWith("TSK-11"))
  })

  it("offers no skip on a Todo that is not an occurrence", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { blocks: [block({ todoId: "TSK-99", title: "Other" })] })
    fireEvent.click(await screen.findByRole("button", { name: /Other/ }))
    await screen.findByRole("button", { name: "Mark done" })
    expect(screen.queryByRole("button", { name: "Skip this one" })).toBeNull()
  })
})

/** Opens a row of the editor's rail. Its picker is over the row, in the dialog. */
const openRow = (dialog: HTMLElement, name: RegExp) => fireEvent.click(within(dialog).getByRole("button", { name }))
const fixAt = (dialog: HTMLElement, time: string) => {
  openRow(dialog, /^Fixed time/)
  fireEvent.change(within(dialog).getByTestId("series-fixed-time"), { target: { value: time } })
  fireEvent.click(within(dialog).getByTestId("series-fixed-save"))
}
const newEditor = async () => {
  fireEvent.click(await within(await screen.findByRole("region", { name: "Repeating" })).findByRole("button", { name: "New repeating Todo" }))
  return screen.findByRole("dialog", { name: "New repeating Todo" })
}

describe("the series editor", () => {
  it("makes a repeating Todo from the + menu, on the board chosen", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<DesktopCalendar withLists={false} />, [])
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole("button", { name: "Add to the calendar" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: /Repeating Todo/ }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Pay invoices" } })
    openRow(dialog, /^Repeats, Every week/)
    fireEvent.click(within(dialog).getByRole("button", { name: "Fri" }))
    // The row and the line under the title say it as it is chosen.
    expect(within(dialog).getByRole("button", { name: "Repeats, Every Fri" })).toBeTruthy()
    expect(within(dialog).getByTestId("series-summary").textContent).toBe("Repeats every Fri")
    // A press outside closes the picker: its Save is the next press.
    fireEvent.pointerDown(document.body)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries).toHaveBeenCalledWith(undefined, expect.objectContaining({
      board: "ops", kind: "must_do", template: { title: "Pay invoices", estimateMin: null },
      rule: { freq: "weekly", interval: 1, days: ["fri"] }, fixedTime: null,
    }))
    expect(calls.createSeries.mock.calls[0]![1]).not.toHaveProperty("stackLimit")
  })

  it("makes three times a day as three repeats: Add another time saves this one and starts the next with the same settings", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    let dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    fixAt(dialog, "08:00")
    fireEvent.click(within(dialog).getByRole("button", { name: "Add another time" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ fixedTime: "08:00", template: expect.objectContaining({ title: "Stretch" }) }))
    // A new editor, with the same settings and a later time to be set.
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "New repeating Todo" })).getByRole("button", { name: "Fixed time, 12:00" })).toBeTruthy())
    dialog = screen.getByRole("dialog", { name: "New repeating Todo" })
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Stretch")
    fireEvent.click(within(dialog).getByRole("button", { name: "Add another time" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(2))
    // It says which repeat it was made from: the one just saved.
    expect(calls.createSeries).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ fixedTime: "12:00" }), seriesFixture().id)
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "New repeating Todo" })).getByRole("button", { name: "Fixed time, 16:00" })).toBeTruthy())
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("makes one around a time, which takes the place of a fixed time and says so", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Walk the dog" } })
    fixAt(dialog, "07:00")
    // The picker says that saving one lets go of the other, before it is saved.
    openRow(dialog, /^Preferred time, None/)
    expect(within(dialog).getByText("Saving a preferred time clears the fixed time.")).toBeTruthy()
    fireEvent.change(within(dialog).getByTestId("schedule-preferred-time"), { target: { value: "12:30" } })
    fireEvent.click(within(dialog).getByTestId("schedule-preferred-save"))
    expect(within(dialog).getByRole("button", { name: "Fixed time, None" })).toBeTruthy()
    expect(within(dialog).getByRole("button", { name: "Preferred time, around 12:30, give or take 1 hour" })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries).toHaveBeenLastCalledWith(undefined, expect.objectContaining({
      fixedTime: null, template: expect.objectContaining({ title: "Walk the dog", preferredTime: "12:30", preferredFlexMin: 60 }),
    }))
  })

  it("makes one for any time that day with no time of day, and reads it back with no clock", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    openRow(dialog, /^Preferred time, None/)
    fireEvent.click(within(dialog).getByTestId("schedule-preferred-flex-1440"))
    expect(within(dialog).queryByTestId("schedule-preferred-time")).toBeNull()
    fireEvent.click(within(dialog).getByTestId("schedule-preferred-save"))
    expect(within(dialog).getByRole("button", { name: "Preferred time, Any time that day" })).toBeTruthy()
    expect(within(dialog).getByTestId("series-summary").textContent).not.toMatch(/around|00:00/)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries).toHaveBeenLastCalledWith(undefined, expect.objectContaining({
      fixedTime: null, template: expect.objectContaining({ title: "Stretch", preferredTime: "00:00", preferredFlexMin: 1440 }),
    }))
  })

  it("keeps a time emptied by hand as a clear when another flex is chosen, and closes the picker on it", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", preferredTime: "12:30", preferredFlexMin: 60 } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    openRow(dialog, /^Preferred time/)
    fireEvent.change(within(dialog).getByTestId("schedule-preferred-time"), { target: { value: "" } })
    fireEvent.click(within(dialog).getByTestId("schedule-preferred-flex-120"))
    fireEvent.pointerDown(document.body)
    expect(within(dialog).getByRole("button", { name: "Preferred time, None" })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template.preferredTime).toBeNull()
  })

  it("takes what was chosen as any time that day when its picker is left, with no time typed", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    openRow(dialog, /^Preferred time, None/)
    fireEvent.click(within(dialog).getByTestId("schedule-preferred-flex-1440"))
    openRow(dialog, /^Daily cap/)
    expect(within(dialog).getByRole("button", { name: "Preferred time, Any time that day" })).toBeTruthy()
  })

  it("puts the editor's own Save out of reach while a picker is open, and gives it back once the picker is closed", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    const save = () => within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement
    expect(save().disabled).toBe(false)
    expect(save().className).not.toContain("invisible")
    openRow(dialog, /^Preferred time, None/)
    expect(save().disabled).toBe(true)
    expect(save().className).toContain("invisible")
    fireEvent.click(save())
    expect(calls.createSeries).not.toHaveBeenCalled()
    // The picker's own actions are still there and work.
    expect(within(dialog).getByTestId("schedule-preferred-save")).toBeTruthy()
    fireEvent.keyDown(within(dialog).getByTestId("schedule-preferred-time"), { key: "Escape" })
    expect(within(dialog).queryByTestId("schedule-preferred-save")).toBeNull()
    expect(save().disabled).toBe(false)
    expect(save().className).not.toContain("invisible")
    fireEvent.click(save())
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
  })

  it("offers a time that is later and not the same, so a second press never saves a repeat twice", () => {
    expect([laterTime("08:00"), laterTime("18:00"), laterTime("19:55"), laterTime("22:00"), laterTime("23:00"), laterTime("23:50")]).toEqual(["12:00", "22:00", "23:55", "23:55", "23:55", "23:55"])
    expect(laterTime("23:55")).toBeUndefined()
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
      const later = laterTime(time)
      expect(later === undefined || later > time).toBe(true)
    }
  })

  it("goes on from 22:00 to a later time, and has no second press at the day's last one", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Wind down" } })
    fixAt(dialog, "22:00")
    fireEvent.click(within(dialog).getByRole("button", { name: "Add another time" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "New repeating Todo" })).getByRole("button", { name: "Fixed time, 23:55" })).toBeTruthy())
    // From the last time of the day there is nothing later to offer, so there is no button to press.
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Add another time" })).toBeNull()
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(2))
    expect(calls.createSeries.mock.calls.map((call) => (call[1] as { fixedTime: string }).fixedTime)).toEqual(["22:00", "23:55"])
  })

  it("offers no second time for a repeat with no set time, and keeps the editor open when saving fails", async () => {
    calls.createSeries.mockRejectedValue(new Error("no"))
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    expect(within(dialog).queryByRole("button", { name: "Add another time" })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    fixAt(dialog, "07:00")
    fireEvent.click(within(dialog).getByRole("button", { name: "Add another time" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(screen.getAllByRole("dialog")).toHaveLength(1)
    expect((within(screen.getByRole("dialog")).getByLabelText("Title") as HTMLInputElement).value).toBe("Stretch")
  })

  it("holds the editor Add another time opens as changed, while Cancel still closes it without saving", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [])
    const dialog = await newEditor()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Stretch" } })
    fixAt(dialog, "08:00")
    fireEvent.click(within(dialog).getByRole("button", { name: "Add another time" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(within(screen.getByRole("dialog", { name: "New repeating Todo" })).getByRole("button", { name: "Fixed time, 12:00" })).toBeTruthy())
    // The new editor is changed from the start: a press on the page behind leaves it open.
    fireEvent.pointerDown(screen.getByTestId("time-grid-head"), { button: 0, pointerType: "mouse" })
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole("dialog", { name: "New repeating Todo" })).toBeTruthy()
    // Cancel still closes it and asks nothing more.
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(calls.createSeries).toHaveBeenCalledTimes(1)
  })

  it("says what is wrong instead of sending", async () => {
    show(<DesktopCalendar withLists={false} />, [])
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole("button", { name: "Add to the calendar" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: /Repeating Todo/ }))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Save" }))
    expect((await screen.findByRole("alert")).textContent).toBe("Give it a title")
    expect(calls.createSeries).not.toHaveBeenCalled()
  })

  it("edits a series from the list, pauses it, and asks before it deletes", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture({ paused: true }) })
    calls.deleteSeries.mockResolvedValue({ deleted: true, closed: 2, left: 0 })
    show(<SidebarDay />, [seriesFixture()])
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating/ }))
    const dialog = await screen.findByRole("dialog")
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Weekly review")
    fireEvent.click(within(dialog).getByRole("switch", { name: "Paused" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_1", expect.objectContaining({ paused: true })))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating/ }))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }))
    expect(calls.deleteSeries).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole("button", { name: "Delete and close them" }))
    await waitFor(() => expect(calls.deleteSeries).toHaveBeenCalledWith("ser_1", true))
  })

  const FULL = { kind: "stack_full" as const, open: 5, limit: 5, waiting: 3 }
  const openEditor = async (name: RegExp) => {
    // The one before has closed: the list behind it can be pressed while it is still there.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    fireEvent.click(await screen.findByRole("button", { name }))
    return screen.findByRole("dialog")
  }
  /** What another tab's change, or time passing, does: the series are read again. */
  const refetched = async (series: SeriesWire[]) => {
    calls.getSeries.mockResolvedValue({ owner: "@operator", series })
    await act(() => client.invalidateQueries())
  }

  it("keeps the editor opened from At risk, and what is typed in it, when the stack finds room", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: FULL })], { atRisk: [] })
    const dialog = await openEditor(/stack full/)
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Half typed" } })
    await refetched([seriesFixture()])
    await waitFor(() => expect(screen.getByText("Nothing is at risk.")).toBeTruthy())
    expect((within(screen.getByRole("dialog")).getByLabelText("Title") as HTMLInputElement).value).toBe("Half typed")
  })

  it.each([
    ["the Repeating list", /Weekly review, repeating\./, seriesFixture()],
    ["At risk", /stack full/, seriesFixture({ atRisk: FULL })],
  ])("says how many Todos a delete left open, though the series is gone from %s", async (_, name, series) => {
    calls.deleteSeries.mockImplementation(async () => {
      calls.getSeries.mockResolvedValue({ owner: "@operator", series: [] })
      return { deleted: true, closed: 0, left: 2 }
    })
    show(<SidebarDay />, [series], { atRisk: [] })
    const dialog = await openEditor(name)
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete and close them" }))
    expect((await screen.findByText(/2 of its Todos are still open/))).toBeTruthy()
    // Gone from the list, which says what a repeating Todo is now that there are none, and from At risk.
    await waitFor(() => expect(screen.queryByRole("button", { name: /Weekly review, repeating/ })).toBeNull())
    expect(screen.getByText("Nothing is at risk.")).toBeTruthy()
    expect(screen.getByRole("dialog", { name: "Repeating Todo deleted" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it.each([
    [0, "It stops making Todos.", ["Delete it"]],
    [1, "It stops making Todos. 1 open one is left as it is, unless you close it too.", ["Delete, keep the open one", "Delete and close it"]],
    [3, "It stops making Todos. 3 open ones are left as they are, unless you close them too.", ["Delete, keep open ones", "Delete and close them"]],
  ])("says what a delete does with %i open", async (openCount, note, choices) => {
    show(<SidebarDay />, [seriesFixture({ openCount, overdueCount: 0 })])
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating\./ }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    const asked = within(dialog).getByRole("group", { name: "Delete this repeating Todo" })
    expect(within(asked).getByText(note)).toBeTruthy()
    expect(within(asked).getAllByRole("button").map((one) => one.textContent)).toEqual([...choices, "Keep it"])
  })

  it("asks what becomes of a missed one with both answers in full, and counts its unit", async () => {
    calls.patchSeries.mockResolvedValue({})
    show(<SidebarDay />, [seriesFixture()])
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating\./ }))
    const dialog = await screen.findByRole("dialog")
    openRow(dialog, /^Repeats/)
    expect(within(dialog).getByRole("menuitem", { name: "week" })).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText("Repeat every"), { target: { value: "2" } })
    expect(within(dialog).getByRole("menuitem", { name: "weeks" })).toBeTruthy()
    expect(within(dialog).queryByRole("menuitem", { name: "week" })).toBeNull()
    openRow(dialog, /^If one is missed, Must-do/)
    expect(within(dialog).getByText("A missed one stays open and stacks with the next")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("menuitem", { name: /^Skippable\s*A missed one is skipped when the next is due/ }))
    // A stack is a must-do's.
    expect(within(dialog).queryByLabelText("Stack limit")).toBeNull()
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_1", expect.objectContaining({ kind: "skippable" })))
  })

  it("closes without a word when the open Todos were to be kept", async () => {
    calls.deleteSeries.mockResolvedValue({ deleted: true, closed: 0, left: 2 })
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete, keep open ones" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("stays open with no error when the private-board question is answered no, and says a real failure", async () => {
    moves.confirming.mockRejectedValue(new BoardMoveCancelled())
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement
    fireEvent.click(save)
    await waitFor(() => expect(moves.confirming).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(save.disabled).toBe(false))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("dialog")).toBeTruthy()
    moves.confirming.mockRejectedValue(new Error("no"))
    fireEvent.click(save)
    expect(await screen.findByRole("alert")).toBeTruthy()
  })

  it("hands a stuck series' Todos to nobody, and leaves the assignee out of any other save", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    const stuck = seriesFixture({ template: { title: "Weekly review", assignee: "ops-worker" }, problem: { code: "assignee_refused", message: "x" } })
    show(<SidebarDay />, [stuck])
    expect(await screen.findByText(/Whoever its Todos go to can no longer take them/)).toBeTruthy()
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template).not.toHaveProperty("assignee")
    const again = await openEditor(/Weekly review, repeating\./)
    expect(within(again).getByRole("button", { name: "Agent, ops-worker" })).toBeTruthy()
    fireEvent.click(within(again).getByRole("button", { name: "Remove agent" }))
    expect(within(again).getByRole("button", { name: "Agent, No agent" })).toBeTruthy()
    fireEvent.click(within(again).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(2))
    expect(calls.patchSeries.mock.calls[1]![1].template).toMatchObject({ assignee: null })
  })

  it("starts an agent on each one: the switch names whom, says what a change does, and sends what was changed", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", assignee: "ada" } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    const start = within(dialog).getByRole("switch", { name: "Start them on each one" })
    expect((start as HTMLInputElement).checked).toBe(false)
    fireEvent.click(start)
    expect(within(dialog).getByText(/A change starts nobody at that moment\. A Must-do starts every one it missed while the gateway was off, up to its stack limit; a Skippable one starts only the current one\./)).toBeTruthy()
    expect(within(dialog).getByRole("button", { name: "Agent, Ada" })).toBeTruthy()
    expect(within(dialog).getByTestId("series-no-time").textContent).toContain("takes no time on your calendar")
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template).toEqual({ title: "Weekly review", estimateMin: null, autoStart: true })
  })

  it("will not start nobody, and says what to choose", async () => {
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("switch", { name: "Start them on each one" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    expect(await within(dialog).findByText("Choose the agent to start")).toBeTruthy()
    expect(calls.patchSeries).not.toHaveBeenCalled()
  })

  it("turns the switch off with its own word, and a save that leaves it alone says nothing of it", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", assignee: "ada", autoStart: true } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template).toEqual({ title: "Weekly review", estimateMin: null })
    const again = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(again).getByRole("switch", { name: "Start them on each one" }))
    fireEvent.click(within(again).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(2))
    expect(calls.patchSeries.mock.calls[1]![1].template).toMatchObject({ autoStart: false })
    expect(calls.patchSeries.mock.calls[1]![1].template).not.toHaveProperty("assignee")
  })

  it("offers a board member the switch only to turn it off, and no choice of whom, on a board that is not their personal one", async () => {
    who.member = true
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review" } })])
    expect(within(await openEditor(/Weekly review, repeating\./)).queryByRole("switch", { name: "Start them on each one" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await refetched([seriesFixture({ template: { title: "Weekly review", assignee: "ada", autoStart: true } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    expect((within(dialog).getByRole("switch", { name: "Start them on each one" }) as HTMLInputElement).checked).toBe(true)
    // Who it is, and no way to choose another.
    expect(within(dialog).getByTestId("series-agent").textContent).toContain("Ada")
    expect(within(dialog).queryByRole("button", { name: /^Agent/ })).toBeNull()
  })

  it("offers a board member the switch on their personal board, with their own agents and nobody else's", async () => {
    who.member = true
    show(<SidebarDay />, [seriesFixture({ board: "mine", template: { title: "Weekly review" } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("switch", { name: "Start them on each one" }))
    openRow(dialog, /^Agent/)
    expect(within(dialog).getAllByTestId(/^assignee-option-/).map((option) => option.getAttribute("data-testid")!.replace("assignee-option-", ""))).toEqual(["mia"])
    fireEvent.click(within(dialog).getByTestId("assignee-option-mia"))
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template).toMatchObject({ assignee: "mia", autoStart: true })
  })

  it("stops starting anyone when the agent it starts is taken off", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", assignee: "ada", autoStart: true } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove agent" }))
    expect((within(dialog).getByRole("switch", { name: "Start them on each one" }) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template).toMatchObject({ assignee: null, autoStart: false })
  })

  it("sets the chunk, the cap, the hours and the rest of a Todo's scheduling, in the Todo rail's words, and reads them back", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    const rows = within(within(dialog).getByTestId("series-schedule"))
    // Once the calendar's schedules are read there are hours to choose from.
    await rows.findByRole("button", { name: "Hours, Default" })
    expect(rows.getAllByRole("button").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Estimate, 1h", "Min chunk, Default", "Daily cap, No cap", "Hours, Default", "Deadline type, Soft", "Fixed time, None", "Preferred time, None",
    ])
    const choose = (row: RegExp, choice: string) => {
      openRow(dialog, row)
      fireEvent.click(within(dialog).getByTestId(choice))
      // Chosen, its picker closes and the row has the focus again.
      expect(within(dialog).queryByTestId(choice)).toBeNull()
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(row)
    }
    choose(/^Min chunk/, "schedule-chunk-whole")
    choose(/^Daily cap/, "schedule-cap-120")
    choose(/^Hours/, "schedule-schedule-sch_evenings")
    choose(/^Deadline type/, "schedule-deadline-hard")
    choose(/^Priority/, "priority-option-3")
    expect(rows.getAllByRole("button").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Estimate, 1h", "Min chunk, Don't split", "Daily cap, 2h a day", "Hours, Evenings", "Deadline type, Hard", "Fixed time, None", "Preferred time, None",
    ])
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    const { template } = calls.patchSeries.mock.calls[0]![1]
    expect(template).toEqual({ title: "Weekly review", estimateMin: 60, priority: 3, noChunks: true, dailyCapMin: 120, scheduleId: "sch_evenings", deadlineKind: "hard" })

    await refetched([seriesFixture({ template })])
    const again = await openEditor(/Weekly review, repeating\./)
    for (const name of ["Priority, High", "Min chunk, Don't split", "Daily cap, 2h a day", "Hours, Evenings", "Deadline type, Hard"]) {
      expect(await within(again).findByRole("button", { name })).toBeTruthy()
    }
  })

  it("takes a length typed by hand, within what the gateway keeps a repeat to", async () => {
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    openRow(dialog, /^Min chunk/)
    const typed = within(dialog).getByTestId("schedule-duration")
    for (const [text, taken] of [["3m", false], ["9h", false], ["45m", true]] as const) {
      fireEvent.change(typed, { target: { value: text } })
      expect(within(dialog).queryByTestId("schedule-duration-set") !== null).toBe(taken)
    }
    fireEvent.keyDown(typed, { key: "Enter" })
    expect(within(dialog).getByRole("button", { name: "Min chunk, 45m" })).toBeTruthy()
  })

  /** A picker's field typed into, with nothing in the picker pressed. */
  const typeIn = (dialog: HTMLElement, row: RegExp, field: string, text: string) => {
    openRow(dialog, row)
    fireEvent.change(within(dialog).getByTestId(field), { target: { value: text } })
  }
  const TYPED = [
    { what: "a fixed time", row: /^Fixed time/, field: "series-fixed-time", text: "08:00", sent: { fixedTime: "08:00" }, wrong: "8x", problem: "Fixed time: Choose a time, in steps of 5 minutes." },
    { what: "a preferred time", row: /^Preferred time/, field: "schedule-preferred-time", text: "08:00", sent: { template: expect.objectContaining({ preferredTime: "08:00", preferredFlexMin: 60 }) }, wrong: "noon", problem: "Preferred time: Choose a time, in steps of 5 minutes." },
    { what: "a min chunk", row: /^Min chunk/, field: "schedule-duration", text: "45m", sent: { template: expect.objectContaining({ minChunkMin: 45, noChunks: false }) }, wrong: "9h", problem: "Min chunk: Write a length like 45m or 1h 30m, from 5m to 8h." },
  ]

  it.each(TYPED)("saves $what still being typed in its picker", async ({ row, field, text, sent }) => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", noChunks: true } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    typeIn(dialog, row, field, text)
    expect(within(dialog).getByTestId(field)).toBeTruthy()
    // The editor's Save is out of reach while the picker is open; the press that closes it takes what was typed, and the next is Save's.
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    expect(calls.patchSeries).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    expect(within(dialog).queryByTestId(field)).toBeNull()
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_1", expect.objectContaining(sent)))
  })

  it.each(TYPED)("stops Save for $what it cannot use, says which, and takes the right one after it", async ({ row, field, text, sent, wrong, problem }) => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", noChunks: true } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    typeIn(dialog, row, field, wrong)
    // As a press does: it closes the picker before it is Save's.
    const save = within(dialog).getByRole("button", { name: "Save" })
    fireEvent.pointerDown(save)
    expect(within(dialog).queryByTestId(field)).toBeNull()
    expect(within(dialog).getByRole("button", { name: row }).getAttribute("aria-label")).toContain(`Can't use “${wrong}”`)
    fireEvent.click(save)
    expect((await within(dialog).findByRole("alert")).textContent).toBe(problem)
    expect(calls.patchSeries).not.toHaveBeenCalled()
    typeIn(dialog, row, field, text)
    fireEvent.pointerDown(save)
    fireEvent.click(save)
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_1", expect.objectContaining(sent)))
  })

  it("takes what was typed when its picker is left for another row, and lets it go on Escape", async () => {
    show(<SidebarDay />, [seriesFixture()])
    const dialog = await openEditor(/Weekly review, repeating\./)
    typeIn(dialog, /^Min chunk/, "schedule-duration", "45m")
    openRow(dialog, /^Daily cap/)
    expect(within(dialog).getByRole("button", { name: "Min chunk, 45m" })).toBeTruthy()
    fireEvent.change(within(dialog).getByTestId("schedule-duration"), { target: { value: "3h" } })
    fireEvent.keyDown(within(dialog).getByTestId("schedule-duration"), { key: "Escape" })
    expect(within(dialog).queryByTestId("schedule-duration")).toBeNull()
    expect(within(dialog).getByRole("button", { name: "Daily cap, No cap" })).toBeTruthy()
  })

  it("holds the description as it is typed: Save has it before it is left, and the editor counts as changed", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    // A table is edited as its own markdown, in a plain field that a test can type in.
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |"
    setCalendarUi({ focusSeries: "ser_1" })
    show(<DesktopCalendar withLists={false} />, [seriesFixture({ template: { title: "Weekly review", body: table } })], {}, true)
    const dialog = await screen.findByRole("dialog", { name: "Edit repeating Todo" })
    const closing = () => { const event = new Event("beforeunload", { cancelable: true }); act(() => { window.dispatchEvent(event) }); return event.defaultPrevented }
    expect(closing()).toBe(false)
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit description" }))
    const field = await within(dialog).findByTestId("task-body-raw-edit", {}, { timeout: 15_000 })
    fireEvent.change(field, { target: { value: `${table}\n\nAnd a line` } })
    expect(closing()).toBe(true)
    // It is still being typed in: following the form has not swapped the field out.
    expect(within(dialog).getByTestId("task-body-raw-edit")).toBe(field)
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1].template.body).toBe(`${table}\n\nAnd a line`)
  }, 20_000)

  it("is laid out as a Todo's page is: the title and description beside a rail in the Todo rail's groups", async () => {
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review", body: "What went well" } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    expect(within(dialog).getByTestId("series-grid").className).toContain("grid-cols-[minmax(0,1fr)_260px]")
    expect(within(within(dialog).getByRole("main")).getByRole("button", { name: "Edit description" }).textContent).toContain("What went well")
    const text = within(dialog).getByTestId("series-rail").textContent ?? ""
    const at = ["Properties", "Repeat", "Dispatch", "Schedule", "Details"].map((group) => text.indexOf(group))
    expect(at.every((place) => place >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it("offers a repeat on a personal board that board's own agents and nobody else's", async () => {
    show(<SidebarDay />, [seriesFixture({ board: "mine", template: { title: "Weekly review" } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    openRow(dialog, /^Agent/)
    expect(within(dialog).getAllByTestId(/^assignee-option-/).map((option) => option.getAttribute("data-testid")!.replace("assignee-option-", ""))).toEqual(["mia"])
  })

  it("offers a repeat on an ordinary board any agent, Bo as well as Ada", async () => {
    show(<SidebarDay />, [seriesFixture({ template: { title: "Weekly review" } })])
    const dialog = await openEditor(/Weekly review, repeating\./)
    openRow(dialog, /^Agent/)
    expect(within(dialog).getAllByTestId(/^assignee-option-/).map((option) => option.getAttribute("data-testid")!.replace("assignee-option-", ""))).toEqual(["ada", "bo", "mia"])
  })

  it("says what a change gives up while periods are waiting, and not otherwise", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: FULL })], { atRisk: [] })
    expect(within(await openEditor(/stack full/)).getByText(/3 periods are waiting for room in its stack/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await refetched([seriesFixture()])
    await waitFor(() => expect(screen.getByText("Nothing is at risk.")).toBeTruthy())
    expect(within(await openEditor(/Weekly review, repeating\./)).queryByText(/waiting for room/)).toBeNull()
  })
})

describe("a repeat's days to come, before there is a Todo", () => {
  const FRIDAY = TODAY
  const SATURDAY = "2026-03-07"
  const preview = (patch: Partial<PreviewWire> = {}): PreviewWire =>
    ({ seriesId: "ser_1", date: SATURDAY, start: `${SATURDAY}T09:30:00.000Z`, end: `${SATURDAY}T10:30:00.000Z`, title: "Stretch", private: false, ...patch })
  const cards = () => screen.getAllByRole("button", { name: /Stretch, Repeating, not a Todo yet/ })

  it("draws a fixed time as a dashed card that says what it is, which opens its repeat and cannot be dragged", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { previews: [preview()] })
    await waitFor(() => expect(cards()).toHaveLength(1))
    const [card] = cards()
    expect(card!.getAttribute("data-tone")).toBe("preview")
    expect(card!.getAttribute("aria-label")).toBe("Stretch, Repeating, not a Todo yet, 09:30–10:30")
    // Not a Todo: no number, and nothing of a block's to drag, resize or open as a Todo.
    expect(card!.closest("[data-testid^='cal-item-']")?.querySelector("[data-testid^='resize-']")).toBeNull()
    // It opens once the repeats are read, since that is what it opens.
    await waitFor(() => expect((card as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(card!)
    const dialog = await screen.findByRole("dialog", { name: "Edit repeating Todo" })
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Weekly review")
  })

  it("puts one with no set time in a row of its own called Any time, never under Due, with no hour", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { previews: [preview({ start: null, end: null })] })
    const line = await screen.findByRole("button", { name: "Stretch, Repeating, not a Todo yet, any time" })
    expect(line.getAttribute("data-testid")).toBe("any-time-line")
    expect(line.className).toBe("cal-any")
    expect(screen.getByText("Any time")).toBeTruthy()
    // It is no deadline: nothing is due, so there is no Due row.
    expect(screen.queryByText("Due")).toBeNull()
    expect(line.textContent).not.toMatch(/\d:\d\d/)
  })

  it("keeps a day with only a repeat to come in the week, as every other day", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { previews: [preview({ start: null, end: null })] })
    await screen.findByRole("button", { name: /^Stretch/ })
    expect(screen.getByRole("button", { name: "Saturday 7 Mar. Open the day" })).toBeTruthy()
  })

  it("says nothing of a title it was not given, and is still a repeat", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture({ private: true, template: { title: "" } })], { previews: [preview({ title: "", private: true })] })
    expect(await screen.findByRole("button", { name: /^Repeating Todo, Repeating, not a Todo yet, 09:30–10:30/ })).toBeTruthy()
  })

  it("is in the sidebar's day and the phone's day too, as lines and not Todos", async () => {
    show(<SidebarDay />, [seriesFixture()], { previews: [preview({ date: FRIDAY, start: null, end: null })] })
    // The row has room for one: the repeat's Todo of today, which is there from the start. The day to come is in the count after it.
    fireEvent.click(await screen.findByRole("button", { name: /^1 more for any time/ }))
    expect(screen.getByRole("button", { name: "Stretch, Repeating, not a Todo yet, any time" })).toBeTruthy()
    show(<PhoneCalendar />, [seriesFixture()], { previews: [preview({ date: FRIDAY, start: null, end: null }), preview({ date: FRIDAY, start: `${FRIDAY}T14:00:00.000Z`, end: `${FRIDAY}T14:30:00.000Z`, title: "Call" })] })
    // The phone's day is the grid: the repeat with no hour is in its Any time row, and the other is on the hours.
    expect((await screen.findAllByRole("button", { name: "Stretch, Repeating, not a Todo yet, any time" })).length).toBeGreaterThan(0)
    expect((await screen.findAllByRole("button", { name: /Call, Repeating, not a Todo yet/ })).length).toBeGreaterThan(0)
  })
})

describe("a repeat that starts its agent: a line on its day, never a block", () => {
  const SATURDAY = "2026-03-07"
  const start = (patch: Partial<StartWire> = {}): StartWire =>
    ({ todoId: "TSK-30", title: "Water the plants", employee: "ada", at: `${SATURDAY}T09:30:00.000Z`, dateOnly: false, ...patch })
  /** A repeat with no Todo open, so nothing else is on its days. */
  const none = seriesFixture({ occurrences: [], openCount: 0, overdueCount: 0 })
  const preview = (patch: Partial<PreviewWire> = {}): PreviewWire =>
    ({ seriesId: "ser_1", date: SATURDAY, start: null, end: null, startsAt: `${SATURDAY}T09:30:00.000Z`, title: "Stretch", private: false, ...patch })

  it("says whom it starts and when, in a row called Starts, with no block and no hour in the line", async () => {
    show(<DesktopCalendar withLists={false} />, [none], { starts: [start()] })
    const line = await screen.findByRole("button", { name: "Water the plants, TSK-30, repeating, starts Ada at 09:30" })
    expect(line.getAttribute("data-testid")).toBe("any-time-line")
    expect(line.className).toBe("cal-any")
    expect(line.textContent).not.toMatch(/\d:\d\d/)
    expect(screen.getByText("Starts")).toBeTruthy()
    expect(screen.queryByText("Any time")).toBeNull()
    // No deadline, and no block among the hours.
    expect(screen.queryByText("Due")).toBeNull()
    expect(document.querySelector("[data-testid^='cal-item-']")).toBeNull()
  })

  it("says it starts as the day begins when it has no hour", async () => {
    show(<DesktopCalendar withLists={false} />, [none], { starts: [start({ dateOnly: true, at: `${SATURDAY}T00:00:00.000Z` })] })
    expect(await screen.findByRole("button", { name: "Water the plants, TSK-30, repeating, starts Ada as the day begins" })).toBeTruthy()
  })

  it("is one line for a Todo that holds no hour already, not that and a second for the same Todo", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { starts: [start({ todoId: "TSK-12", at: `${TODAY}T09:30:00.000Z` })] })
    await screen.findByRole("button", { name: /TSK-12, repeating, starts Ada at 09:30/ })
    expect(screen.queryByRole("button", { name: /TSK-12, repeating, any time/ })).toBeNull()
  })

  const closed = (outcome: "done" | "skipped_by_person") =>
    seriesFixture({ occurrences: [{ ...seriesFixture().occurrences[0]!, periodStart: TODAY, closedAt: `${TODAY}T08:00:00.000Z`, outcome }] })

  it("stays on its day once it is done, said and drawn as done", async () => {
    show(<DesktopCalendar withLists={false} />, [closed("done")])
    const line = await screen.findByRole("button", { name: /TSK-10, repeating, done$/ })
    expect(line.hasAttribute("data-done")).toBe(true)
  })

  it("is not listed once it is skipped", async () => {
    show(<DesktopCalendar withLists={false} />, [closed("skipped_by_person"), seriesFixture({ id: "ser_2" })], { previews: [preview()] })
    await screen.findByRole("button", { name: /^Stretch, Repeating, not a Todo yet/ })
    expect(screen.queryByRole("button", { name: /TSK-10/ })).toBeNull()
  })

  it("is said by a repeat to come too: when it starts, though its Todo is not made yet", async () => {
    show(<DesktopCalendar withLists={false} />, [none], { previews: [preview()] })
    expect(await screen.findByRole("button", { name: "Stretch, Repeating, not a Todo yet, starts at 09:30" })).toBeTruthy()
    expect(screen.getByText("Starts")).toBeTruthy()
  })

  it("says a repeat to come that starts as its day begins, and is only called Starts while all of its row does", async () => {
    show(<DesktopCalendar withLists={false} />, [none], { previews: [preview({ startsAt: null }), preview({ seriesId: "ser_2", title: "Sort mail", startsAt: undefined, date: TODAY })] })
    expect(await screen.findByRole("button", { name: "Stretch, Repeating, not a Todo yet, starts as the day begins" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Sort mail, Repeating, not a Todo yet, any time" })).toBeTruthy()
    // One row holds both days, and not all of it starts something, so it is not called Starts.
    expect(screen.getByText("Any time")).toBeTruthy()
    expect(screen.queryByText("Starts")).toBeNull()
  })

  it("is in the sidebar's day and the phone's, said the same", async () => {
    show(<SidebarDay />, [none], { starts: [start({ at: `${TODAY}T09:30:00.000Z` })] })
    expect(await screen.findByRole("button", { name: "Water the plants, TSK-30, repeating, starts Ada at 09:30" })).toBeTruthy()
    show(<PhoneCalendar />, [none], { starts: [start({ at: `${TODAY}T09:30:00.000Z` })] })
    expect((await screen.findAllByRole("button", { name: "Water the plants, TSK-30, repeating, starts Ada at 09:30" })).length).toBeGreaterThan(0)
  })
})
