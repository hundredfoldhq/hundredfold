import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getSeries: vi.fn(), createSeries: vi.fn(), patchSeries: vi.fn(), deleteSeries: vi.fn(), skipOccurrence: vi.fn(),
}))

const moves = vi.hoisted(() => ({ confirming: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ todoId: "TSK-11", estimateMin: 60, estimateKind: "confirmed", progressMin: 0, remainingMin: 60, autoSchedule: true, scheduleId: null, noChunks: false, minChunkMin: null, deadlineKind: "soft", version: 3 }),
  patchTodoSchedule: vi.fn(),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/lib/private-board-move-confirm", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/private-board-move-confirm")>()), confirmingPrivateMove: moves.confirming }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "ops" }, { value: "home", label: "home" }] }))

const TODAY = "2026-03-06"

const block = (patch: Partial<BlockWire>): BlockWire => ({
  id: "wb_1", todoId: "TSK-11", title: "Weekly review", start: `${TODAY}T18:00:00.000Z`, end: `${TODAY}T19:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "Earliest free time", ...patch,
})

let client: QueryClient

function show(view: React.ReactNode, series: SeriesWire[], data: Partial<CalendarWire> = {}) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{view}</MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  moves.confirming.mockImplementation((run: (confirm: boolean) => Promise<unknown>) => run(false))
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
})

describe("the repeating list, live", () => {
  it("lists the series in the sidebar with its stack and its warning in words", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: { kind: "stack_full", open: 5, limit: 5, waiting: 3 } })])
    const row = await screen.findByRole("button", { name: /Weekly review, repeating\./ })
    expect(within(row).getByText("Must-do")).toBeTruthy()
    expect(within(row).getByText("×2 overdue")).toBeTruthy()
    expect(within(row).getByText("Every Fri · 1h")).toBeTruthy()
    expect(within(row).getByText("Stack full (5 of 5): 3 waiting")).toBeTruthy()
    expect(calls.getSeries).toHaveBeenCalledWith(undefined)
  })

  it("puts a full stack on the at-risk list, opening the series (FR-044)", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: { kind: "stack_full", open: 5, limit: 5, waiting: 3 } })], { atRisk: [] })
    const risk = await screen.findByRole("region", { name: "At risk" })
    const row = within(risk).getByRole("button", { name: /Weekly review, repeating: stack full/ })
    expect(within(row).getByText(/5 open, 3 waiting/)).toBeTruthy()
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
    expect(await screen.findByText(/Its board is no longer readable/)).toBeTruthy()
    expect(screen.getByText("Repeating")).toBeTruthy()
  })

  it("draws no Repeating section while there are no series", async () => {
    show(<SidebarDay />, [])
    await waitFor(() => expect(calls.getSeries).toHaveBeenCalled())
    await screen.findByText("Today")
    expect(screen.queryByText("Repeating")).toBeNull()
  })
})

describe("cards of a repeating Todo's occurrences", () => {
  it("counts the stack on the oldest open occurrence only", async () => {
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], {
      blocks: [block({ id: "wb_1", todoId: "TSK-11" }), block({ id: "wb_2", todoId: "TSK-12", start: `${TODAY}T15:00:00.000Z`, end: `${TODAY}T16:00:00.000Z` })],
    })
    const labels = () => screen.getAllByRole("button", { name: /Weekly review/ }).map((card) => card.getAttribute("aria-label") ?? "")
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
    const card = await screen.findByRole("button", { name: /Weekly review/ })
    await waitFor(() => expect(card.getAttribute("data-tone")).toBe("skipped"))
    expect(card.getAttribute("aria-label")).toContain("Skipped")
  })

  it("skips an open occurrence by hand from its block", async () => {
    calls.skipOccurrence.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />, [seriesFixture()], { blocks: [block({})] })
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review/ }))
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

describe("the series editor", () => {
  it("makes a repeating Todo from the + menu, on the board chosen", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    show(<DesktopCalendar withLists={false} />, [])
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole("button", { name: "Add to the calendar" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: /Repeating Todo/ }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Pay invoices" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Fri" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries).toHaveBeenCalledWith(undefined, expect.objectContaining({
      board: "ops", kind: "must_do", template: { title: "Pay invoices", estimateMin: null },
      rule: { freq: "weekly", interval: 1, days: ["fri"] }, fixedTime: null,
    }))
    expect(calls.createSeries.mock.calls[0]![1]).not.toHaveProperty("stackLimit")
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

    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating/ }))
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }))
    expect(calls.deleteSeries).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole("button", { name: "Delete and close them" }))
    await waitFor(() => expect(calls.deleteSeries).toHaveBeenCalledWith("ser_1", true))
  })

  const FULL = { kind: "stack_full" as const, open: 5, limit: 5, waiting: 3 }
  const openEditor = async (name: RegExp) => {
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
    await waitFor(() => expect(screen.queryByText("At risk")).toBeNull())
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
    await waitFor(() => expect(screen.queryByText("Repeating")).toBeNull())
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
    expect(within(dialog).getByText("A missed one stays open and stacks with the next")).toBeTruthy()
    const skippable = within(dialog).getByRole("radio", { name: "Skippable", description: "A missed one is skipped when the next is due" })
    expect(within(dialog).getAllByText("week").length).toBeGreaterThan(0)
    fireEvent.change(within(dialog).getByLabelText("Repeat every"), { target: { value: "2" } })
    await waitFor(() => expect(within(dialog).getAllByText("weeks").length).toBeGreaterThan(0))
    expect(within(dialog).queryByText("week")).toBeNull()
    fireEvent.click(skippable)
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
    expect(within(again).getByText("Its Todos go to ops-worker")).toBeTruthy()
    fireEvent.click(within(again).getByRole("button", { name: "Hand them to nobody" }))
    fireEvent.click(within(again).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(2))
    expect(calls.patchSeries.mock.calls[1]![1].template).toMatchObject({ assignee: null })
  })

  it("says what a change gives up while periods are waiting, and not otherwise", async () => {
    show(<SidebarDay />, [seriesFixture({ atRisk: FULL })], { atRisk: [] })
    expect(within(await openEditor(/stack full/)).getByText(/3 periods are waiting for room in its stack/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await refetched([seriesFixture()])
    await waitFor(() => expect(screen.queryByText("At risk")).toBeNull())
    expect(within(await openEditor(/Weekly review, repeating\./)).queryByText(/waiting for room/)).toBeNull()
  })
})
