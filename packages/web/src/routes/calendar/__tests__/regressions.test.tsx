import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { BlockWire, BusyWire, CalendarWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { busyForm, busyInput, onDay } from "../editors/busy-form"
import { startDrag, targetIn, type DragSpec, type DropTarget } from "../grid/drag"
import { writeDrop } from "../grid/use-drop"
import { fixLabel, riskLine } from "../labels"
import { UnscheduledList } from "../lists/unscheduled-list"
import { dayModel } from "../model"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture } from "./fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), patchBlock: vi.fn(), createBlock: vi.fn(), putOverride: vi.fn(), patchBusy: vi.fn(),
}))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  patchBlock: calls.patchBlock,
  createBlock: calls.createBlock,
  putOverride: calls.putOverride,
  patchBusy: calls.patchBusy,
}))
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ todoId: "TSK-1", estimateMin: 120, estimateKind: "confirmed", progressMin: 0, remainingMin: 120, autoSchedule: true, scheduleId: null, noChunks: false, minChunkMin: null, deadlineKind: "soft", version: 3 }),
  patchTodoSchedule: vi.fn(),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"

const block = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Write the plan", start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

function show(view: React.ReactNode, data: Partial<CalendarWire> = {}, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  return render(<QueryClientProvider client={client}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
})
afterEach(() => vi.useRealTimers())

const busy = (start: string, end: string): BusyWire => ({
  id: "b1", kind: "unavailable", note: null, title: "Away", start, end, allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: start, seriesEnd: end,
})

describe("a timed busy block longer than a night", () => {
  // Friday 09:00 to Sunday 17:00.
  const long = busy("2026-03-06T09:00:00.000Z", "2026-03-08T17:00:00.000Z")

  it("is saved as it was when nothing is changed, and keeps its length on another day", () => {
    const form = busyForm(long, "", "UTC")
    expect(busyInput(form, long, "UTC")).toMatchObject({ start: long.start, end: long.end })
    expect(busyInput(onDay(form, "2026-03-13"), long, "UTC")).toMatchObject({ start: "2026-03-13T09:00:00.000Z", end: "2026-03-15T17:00:00.000Z" })
  })

  it("leaves a block over one night to its times alone", () => {
    const night = busy("2026-03-06T23:00:00.000Z", "2026-03-07T01:00:00.000Z")
    expect(busyForm(night, "", "UTC").endsOn).toBeNull()
  })

  it("is not saved, or cut to a day, while its end is no time", async () => {
    show(<DesktopCalendar withLists={false} />, { busy: [long] })
    fireEvent.click((await screen.findAllByRole("button", { name: /Away/ }))[0]!)
    fireEvent.change(await screen.findByLabelText("End"), { target: { value: "" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(screen.getByRole("alert").textContent).toBe("Give a day, a start and an end")
    expect(screen.getByLabelText("Ends on")).toBeTruthy()
    expect(calls.patchBusy).not.toHaveBeenCalled()
  })

  it("keeps its length when its first day is emptied and typed again", () => {
    const retyped = onDay(onDay(busyForm(long, "", "UTC"), ""), "2026-03-13")
    expect(busyInput(retyped, long, "UTC")).toMatchObject({ start: "2026-03-13T09:00:00.000Z", end: "2026-03-15T17:00:00.000Z" })
  })

  it("can end at the time it starts, days later", () => {
    const whole = busy("2026-03-06T09:00:00.000Z", "2026-03-07T09:00:00.000Z")
    expect(busyInput(busyForm(whole, "", "UTC"), whole, "UTC")).toMatchObject({ start: whole.start, end: whole.end })
  })

  it("shows the day it ends on", async () => {
    show(<DesktopCalendar withLists={false} />, { busy: [long] })
    fireEvent.click((await screen.findAllByRole("button", { name: /Away/ }))[0]!)
    expect((screen.getByLabelText("Ends on") as HTMLInputElement).value).toBe("2026-03-08")
  })
})

// A column from 00:00 to 24:00, a pixel a minute.
const column = { day: TODAY, top: 0, height: 1440, from: 0, to: 1440 }
const spec = (patch: Partial<DragSpec>): DragSpec => ({ kind: "move", id: "wb_1", todoId: "TSK-1", title: "Write it", length: 60, grab: 0, ...patch })

describe("dragging", () => {
  // Long enough on both sides of midnight to be drawn on the hours, not listed under them.
  const overnight = block({ start: `${TODAY}T18:00:00.000Z`, end: "2026-03-07T09:00:00.000Z" })

  it("moves a block over midnight by its first day only, and resizes it by its last", async () => {
    show(<DesktopCalendar withLists={false} />, { blocks: [overnight] })
    const [first, second] = await screen.findAllByTestId("cal-item-wb_1")
    expect(within(first!).getByRole("button").className).toContain("cursor-grab")
    expect(within(first!).queryByTestId("resize-wb_1")).toBeNull()
    expect(within(second!).getByRole("button").className).not.toContain("cursor-grab")
    expect(within(second!).getByTestId("resize-wb_1")).toBeTruthy()
  })

  it("starts a block that runs over midnight a quarter hour later, not earlier", () => {
    const dragged = spec({ length: 120, was: { day: TODAY, minute: 1380, length: 120 } })
    expect(targetIn(dragged, column, 1395).minute).toBe(1395)
  })

  it.each([600, 545])("writes nothing for a nudge that leaves a block at minute %i", async (start) => {
    const dragged = spec({ grab: 30, was: { day: TODAY, minute: start, length: 60 } })
    const target = targetIn(dragged, column, start + 30 + 7)
    expect(target).toEqual(dragged.was)
    await writeDrop(undefined, "UTC", dragged, target)
    expect(calls.patchBlock).not.toHaveBeenCalled()
  })

  it("keeps a resize in its own day when the pointer drifts into the next", () => {
    const columns = [TODAY, "2026-03-07"].map((day) => {
      const element = document.createElement("div")
      Object.assign(element.dataset, { calColumn: day, calFrom: "0", calTo: "1440" })
      element.getBoundingClientRect = () => ({ top: 0, height: 1440 }) as DOMRect
      document.body.append(element)
      return element
    })
    const handle = columns[0]!.appendChild(document.createElement("div"))
    document.elementFromPoint = () => columns[1]!
    const drop = vi.fn<(target: DropTarget) => void>()
    // A drag swallows the click that ends it, by the clock; keep that clear of the later tests' time.
    vi.setSystemTime(new Date(`${TODAY}T07:00:00.000Z`))
    startDrag({ button: 0, pointerType: "mouse", clientX: 0, clientY: 660, currentTarget: handle } as unknown as React.PointerEvent,
      spec({ kind: "resize", grab: 600, was: { day: TODAY, minute: 600, length: 60 } }), drop)
    fireEvent(window, new MouseEvent("pointermove", { clientX: 200, clientY: 720 }))
    fireEvent(window, new MouseEvent("pointerup"))
    expect(drop).toHaveBeenCalledWith({ day: TODAY, minute: 600, length: 120 })
    columns.forEach((element) => element.remove())
  })
})

describe("placing what is left of a Todo", () => {
  it("rounds up to the 5-minute step a block must be on", async () => {
    calls.createBlock.mockResolvedValue({})
    show(<UnscheduledList owner={undefined} sheet={false} items={[{ todoId: "TSK-1", title: "Plan", dueAt: null, estimateKind: "confirmed", remainingMin: 47, reason: null }]} />)
    fireEvent.click(screen.getByRole("button", { name: "Place Plan" }))
    fireEvent.click(within(await screen.findByTestId("move-fields")).getByRole("button", { name: "Place" }))
    await waitFor(() => expect(calls.createBlock).toHaveBeenCalledWith(undefined, "TSK-1", `${TODAY}T09:00:00.000Z`, `${TODAY}T09:50:00.000Z`))
  })
})

describe("a refused write", () => {
  it("leaves Move open and says why", async () => {
    calls.patchBlock.mockRejectedValue(new ApiError(409, "That time is taken"))
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    fireEvent.click(await screen.findByRole("button", { name: /Move…/ }))
    fireEvent.click(within(screen.getByTestId("move-fields")).getByRole("button", { name: "Move" }))
    expect((await within(screen.getByTestId("block-detail")).findByRole("alert")).textContent).toBe("That time is taken")
  })

  it("says why a day could not be changed", async () => {
    calls.putOverride.mockRejectedValue(new ApiError(409, "That day has passed"))
    show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await screen.findByRole("button", { name: "Change Friday 6 Mar" }))
    await userEvent.click(screen.getByRole("menuitem", { name: /No tasks/ }))
    const dialog = await screen.findByRole("dialog", { name: "Couldn't change Friday 6 Mar" })
    expect(within(dialog).getByRole("alert").textContent).toBe("That day has passed")
  })
})

describe("coming back to the calendar", () => {
  it("reads it again, though the app does not refetch on mount", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnMount: false } } })
    const first = show(<DesktopCalendar withLists={false} />, {}, client)
    await screen.findByTestId("time-grid")
    first.unmount()
    vi.setSystemTime(new Date(`${TODAY}T08:01:00.000Z`))
    show(<DesktopCalendar withLists={false} />, {}, client)
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalledTimes(2))
  })
})

describe("\"Open in calendar\" on a phone", () => {
  it("opens the block's sheet and is then spent", async () => {
    setCalendarUi({ anchor: TODAY, focusBlock: "wb_1" })
    show(<PhoneCalendar />, { blocks: [block()] })
    expect(await screen.findByTestId("block-detail")).toBeTruthy()
  })
})

describe("a calendar kept in another zone than the reader's", () => {
  const weekdays = Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((day) => [day, [["09:00", "17:30"]]]))
  const london = calendarFixture({
    timeZone: "Europe/London",
    schedules: [{ id: "work", name: "Work hours", timeZone: null, weekly: weekdays }],
    overrides: [{ date: TODAY, kind: "start_later", ranges: [["11:00", "24:00"]] }],
  })
  const read = (day: string) => dayModel(london, day, "America/New_York", TODAY)

  it("closes the hours its change closes, when the reader has them", () => {
    expect(read(TODAY).closed).toEqual([[0, 360]])
    expect(read("2026-03-05").closed).toEqual([[1140, 1440]])
  })

  it("draws its working hours when the reader has them", () => {
    expect(read("2026-03-05").work).toEqual([[240, 750]])
  })

  it.each([
    ["a day with no tasks", { overrides: [{ date: TODAY, kind: "off" as const, ranges: [] }] }],
    ["time off", { busy: [{ ...busy(`${TODAY}T00:00:00.000Z`, "2026-03-07T00:00:00.000Z"), allDay: true }] }],
  ])("shuts the hours of %s that fall on the reader's next day", (_what, shut) => {
    const next = dayModel({ ...london, overrides: [], ...shut }, "2026-03-07", "Asia/Tokyo", TODAY)
    expect(next.work).toEqual([])
    expect(next.closed).toEqual([[0, 540]])
  })

  it("names a whole-day deadline at risk by the day it was set for", () => {
    const item = { kind: "deadline" as const, todoId: "TSK-1", title: "Plan", state: "will_miss" as const, shortfallMin: 0, dueAt: "2026-03-07T00:00:00.000Z" }
    expect(riskLine(item, "America/New_York", "Europe/London").detail).toBe("due Fri 6")
  })

  it("names the month of a deadline a fix would move to", () => {
    expect(fixLabel({ kind: "move_deadline", dueAt: "2026-04-02T00:00:00.000Z", dateOnly: true, state: "on_track", shortfallMin: 0 }, "UTC")).toBe("Move deadline to Thu 2 Apr")
  })

  it("says which day a fix frees of a repeating block, and only the name of one that is removed", () => {
    const freeing = { kind: "free_block" as const, busyId: "busy_1", title: "Lunch", state: "on_track" as const, shortfallMin: 0 }
    expect(fixLabel({ ...freeing, date: "2026-04-02" }, "UTC")).toBe("Free “Lunch” on Thu 2 Apr only")
    expect(fixLabel(freeing, "UTC")).toBe("Free “Lunch”")
  })
})
