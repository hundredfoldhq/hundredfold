import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BusyWire, CalendarWire } from "@/lib/calendar-api"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { EntryEditor, EntryItems } from "../editors/entry-editor"
import { entriesOf, MENU_ENTRIES } from "../editors/menu-entries"
import { calendarFixture, SETTINGS } from "./fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), createBusy: vi.fn(), patchBusy: vi.fn(), deleteBusy: vi.fn(), createTimeOff: vi.fn(), putOverride: vi.fn(),
}))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  ...calls,
  getCalendarSettings: async () => SETTINGS,
  getOperatorAccount: async () => ({ accountId: null, lapsed: false, state: "never", keptFor: [], choices: [] }),
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn() }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/todos/use-todos", () => ({ useOrg: () => ({ data: { employees: [] } }), useTodoById: () => ({ data: null }) }))
vi.mock("@/routes/todos/new-todo-dialog-lazy", () => ({
  NEW_TODO_PRELOAD: {},
  LazyNewTodoDialog: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="New Todo"><button type="button" onClick={onClose}>Close the form</button></div>
  ),
}))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "ops" }] }))

const TODAY = "2026-03-06"

const stored = (patch: Partial<BusyWire> = {}): BusyWire => ({
  id: "busy_1", kind: "block", note: "deep work", title: null, start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false,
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

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  for (const call of [calls.createBusy, calls.patchBusy, calls.deleteBusy, calls.createTimeOff, calls.putOverride]) call.mockResolvedValue({})
})

describe("what can be made, from one list", () => {
  it("is Todo, Fixed event, Block time, Unavailable and Days off on a slot, and the Repeating Todo only in the +", () => {
    const plus = entriesOf("plus").map((entry) => entry.label)
    const slot = entriesOf("slot").map((entry) => entry.label)
    expect(plus).toEqual(["Todo", "Fixed event", "Block time", "Unavailable", "Days off", "Repeating Todo"])
    expect(slot).toEqual(["Todo", "Fixed event", "Block time", "Unavailable", "Days off"])
    // The slot's menu is the + with the repeating Todo taken out, in the same order, and nothing else differs.
    expect(slot).toEqual(plus.filter((label) => label !== "Repeating Todo"))
    expect(MENU_ENTRIES.filter((entry) => !entry.places.includes("slot")).map((entry) => entry.id)).toEqual(["repeat"])
    expect(new Set(MENU_ENTRIES.map((entry) => entry.id)).size).toBe(MENU_ENTRIES.length)
  })

  it("is what the + of the calendar offers, and what a menu drawn from the list for a slot offers", async () => {
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Add to the calendar" }))
    const menu = await screen.findByRole("menu")
    expect(within(menu).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label"))).toEqual(entriesOf("plus").map((entry) => entry.label))
  })

  it("names none of what it was called before", async () => {
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Add to the calendar" }))
    const text = (await screen.findByRole("menu")).textContent!
    for (const old of ["Busy block", "Time off", "Start early", "Start later", "Stop early"]) expect(text).not.toContain(old)
  })
})

describe("each choice of the +", () => {
  const choose = async (label: string) => {
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: label }))
  }

  it("makes a Block time of one day: a note, no repeat, no buffers", async () => {
    await choose("Block time")
    const dialog = await screen.findByRole("dialog", { name: "Block time" })
    expect(within(dialog).queryByLabelText("Repeat")).toBeNull()
    expect(within(dialog).queryByRole("group", { name: "Buffers" })).toBeNull()
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "deep work" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledTimes(1))
    expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({
      kind: "block", note: "deep work", repeat: null, bufferBeforeMin: null, bufferAfterMin: null, allDay: false,
      start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`,
    }))
  })

  it("makes an Unavailable with the repeat and the buffers it always had", async () => {
    await choose("Unavailable")
    const dialog = await screen.findByRole("dialog", { name: "Unavailable" })
    expect(within(dialog).getByLabelText("Repeat")).toBeTruthy()
    expect(within(dialog).getByRole("group", { name: "Buffers" })).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText("Title (optional)"), { target: { value: "School run" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({ kind: "unavailable", title: "School run" })))
  })

  it("makes a Fixed event, which needs a title and may repeat but takes the default buffers", async () => {
    await choose("Fixed event")
    const dialog = await screen.findByRole("dialog", { name: "Fixed event" })
    // Begun at its first field: on the panel itself, what is typed goes to the chat behind.
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText("Title")))
    expect(within(dialog).queryByRole("group", { name: "Buffers" })).toBeNull()
    expect(within(dialog).getByLabelText("Repeat")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    expect((await within(dialog).findByRole("alert")).textContent).toBe("A fixed event needs a title")
    expect(calls.createBusy).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Standup" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({ kind: "event", title: "Standup", bufferBeforeMin: null })))
  })

  it("makes repeating Days off as a repeating all-day row, which the days-off route cannot", async () => {
    await choose("Days off")
    const dialog = await screen.findByRole("dialog", { name: "Days off" })
    await userEvent.click(within(dialog).getByRole("combobox", { name: "Repeat" }))
    await userEvent.click(await screen.findByRole("option", { name: "Every week" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({
      allDay: true, repeat: { freq: "weekly", interval: 1 }, start: TODAY, end: TODAY,
    })))
    expect(calls.createTimeOff).not.toHaveBeenCalled()
  })

  it("makes Days off by their own route, with a note, whose last day cannot be before the first", async () => {
    await choose("Days off")
    const dialog = await screen.findByRole("dialog", { name: "Days off" })
    await userEvent.click(within(dialog).getByLabelText("To"))
    const month = await screen.findByRole("dialog", { name: "Choose a day: To" })
    expect((within(month).getByRole("button", { name: /^Thursday 5 March 2026/ }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(within(month).getByRole("button", { name: /^Sunday 8 March 2026/ }))
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "holiday" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createTimeOff).toHaveBeenCalledWith(undefined, TODAY, "2026-03-08", "holiday"))
    expect(calls.createBusy).not.toHaveBeenCalled()
  })

  it("opens the new-Todo form, and the repeating Todo's editor", async () => {
    await choose("Todo")
    expect(await screen.findByRole("dialog", { name: "New Todo" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Close the form" }))
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New Todo" })).toBeNull())
    await userEvent.click(screen.getByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Repeating Todo" }))
    expect(await screen.findByRole("dialog", { name: "New repeating Todo" })).toBeTruthy()
  })

  it("keeps the Todo form held over another entry, while the other entries give way to the next", async () => {
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Todo" }))
    expect(await screen.findByRole("dialog", { name: "New Todo" })).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Block time" }))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(screen.getByRole("dialog", { name: "New Todo" })).toBeTruthy()
    expect(screen.queryByRole("dialog", { name: "Block time" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Close the form" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await userEvent.click(screen.getByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Block time" }))
    expect(await screen.findByRole("dialog", { name: "Block time" })).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Add to the calendar" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Unavailable" }))
    expect(await screen.findByRole("dialog", { name: "Unavailable" })).toBeTruthy()
    expect(screen.queryByRole("dialog", { name: "Block time" })).toBeNull()
  })
})

describe("an entry opened on a slot", () => {
  it("has its day, start and end already filled in, whichever it is", async () => {
    const times = { day: "2026-03-09", start: "09:30", end: "10:15" }
    const view = (entry: "block" | "unavailable" | "event" | "days-off") => render(
      <QueryClientProvider client={new QueryClient()}>
        <EntryEditor entry={entry} prefill={times} owner={undefined} zone="UTC" sheet={false} onClose={() => undefined} />
      </QueryClientProvider>,
    )
    for (const entry of ["block", "unavailable", "event"] as const) {
      const { unmount } = view(entry)
      const dialog = await screen.findByRole("dialog")
      expect((within(dialog).getByLabelText("Day") as HTMLInputElement).value).toBe("2026-03-09")
      expect((within(dialog).getByLabelText("Start") as HTMLInputElement).value).toBe("09:30")
      expect((within(dialog).getByLabelText("End") as HTMLInputElement).value).toBe("10:15")
      unmount()
    }
    const { unmount } = view("days-off")
    expect(((await screen.findByLabelText("From")) as HTMLInputElement).value).toBe("2026-03-09")
    unmount()
  })

  it("is drawn from the same list for a slot's menu, which G6b opens: the items are the slot's entries, and each picks its own", async () => {
    const picked: string[] = []
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild><button type="button">slot</button></DropdownMenuTrigger>
        <DropdownMenuContent><EntryItems place="slot" day={TODAY} onPick={(entry) => picked.push(entry)} /></DropdownMenuContent>
      </DropdownMenu>,
    )
    const items = await screen.findAllByRole("menuitem")
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(entriesOf("slot").map((entry) => entry.label))
    expect(items.map((item) => item.getAttribute("aria-label"))).not.toContain("Repeating Todo")
    await userEvent.click(items[1]!)
    expect(picked).toEqual(["event"])
  })
})

describe("the note and the block, by keyboard", () => {
  const open = async (busy: BusyWire) => {
    show({ busy: [busy] })
    const card = (await screen.findAllByRole("button", { name: /Block time|Busy|Standup|Dentist|Fridays off|Days off/ }))[0]!
    card.focus()
    await userEvent.keyboard("{Enter}")
    return screen.findByRole("dialog")
  }

  it("changes a note by typing, and saves it with Enter", async () => {
    const dialog = await open(stored())
    const note = within(dialog).getByLabelText("Note (optional)") as HTMLInputElement
    expect(note.value).toBe("deep work")
    note.focus()
    await userEvent.keyboard(" and email{Enter}")
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalledWith("busy_1", expect.objectContaining({ note: "deep work and email" })))
  })

  it("clears it by emptying the field, and sends nothing of it when it was left alone", async () => {
    const dialog = await open(stored())
    const note = within(dialog).getByLabelText("Note (optional)") as HTMLInputElement
    note.focus()
    await userEvent.clear(note)
    await userEvent.keyboard("{Enter}")
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalledWith("busy_1", expect.objectContaining({ note: null })))
  })

  it("leaves the note out of what it sends when it was not touched", async () => {
    const dialog = await open(stored())
    fireEvent.change(within(dialog).getByLabelText("Start"), { target: { value: "14:00" } })
    fireEvent.change(within(dialog).getByLabelText("End"), { target: { value: "15:00" } })
    await userEvent.keyboard("{Enter}")
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalled())
    expect(calls.patchBusy.mock.calls[0]![1]).not.toHaveProperty("note")
  })

  it("deletes the block from its editor, reached by Tab", async () => {
    const dialog = await open(stored())
    const remove = within(dialog).getByRole("button", { name: "Delete" })
    remove.focus()
    await userEvent.keyboard("{Enter}")
    await waitFor(() => expect(calls.deleteBusy).toHaveBeenCalledWith("busy_1"))
  })

  it("keeps the repeat of days off when only their note is changed, and says that they repeat", async () => {
    const weekly = { freq: "weekly" as const, interval: 1 }
    const dialog = await open(stored({
      kind: "unavailable", note: null, title: "Fridays off", allDay: true, repeat: weekly, bufferBeforeMin: null, bufferAfterMin: null,
      start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z", seriesStart: `${TODAY}T00:00:00.000Z`, seriesEnd: "2026-03-07T00:00:00.000Z",
    }))
    expect(within(dialog).getByText("Edit days off")).toBeTruthy()
    expect(within(dialog).getByRole("combobox", { name: "Repeat" }).textContent).toBe("Every week")
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "gym" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalledWith("busy_1", expect.objectContaining({ note: "gym", allDay: true, repeat: weekly })))
  })

  it("saves a Block time that ends at midnight, and one left as it is across midnight", async () => {
    const dialog = await open(stored({
      start: `${TODAY}T22:00:00.000Z`, end: "2026-03-07T00:00:00.000Z", seriesStart: `${TODAY}T22:00:00.000Z`, seriesEnd: "2026-03-07T00:00:00.000Z",
    }))
    expect((within(dialog).getByLabelText("End") as HTMLInputElement).value).toBe("24:00")
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "late" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalledWith("busy_1", expect.objectContaining({
      note: "late", start: `${TODAY}T22:00:00.000Z`, end: "2026-03-07T00:00:00.000Z",
    })))
  })

  const acrossMidnight = () => stored({
    start: `${TODAY}T22:00:00.000Z`, end: "2026-03-07T02:00:00.000Z", seriesStart: `${TODAY}T22:00:00.000Z`, seriesEnd: "2026-03-07T02:00:00.000Z",
  })

  it("does not ask again for a Block time left across midnight, which a change of the calendar's zone may have caused", async () => {
    const dialog = await open(acrossMidnight())
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "late" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchBusy).toHaveBeenCalledWith("busy_1", expect.objectContaining({
      note: "late", start: `${TODAY}T22:00:00.000Z`, end: "2026-03-07T02:00:00.000Z",
    })))
  })

  it("asks again when the times of a Block time across midnight are changed", async () => {
    const dialog = await open(acrossMidnight())
    fireEvent.change(within(dialog).getByLabelText("End"), { target: { value: "03:00" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    expect((await within(dialog).findByRole("alert")).textContent).toContain("ends on the day it starts")
    expect(calls.patchBusy).not.toHaveBeenCalled()
  })

  it("opens a stored kind as what it is, and whole days as Days off", async () => {
    const dialog = await open(stored({ kind: "event", title: "Standup", note: null }))
    expect(within(dialog).getByText("Edit fixed event")).toBeTruthy()
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Standup")
  })
})
