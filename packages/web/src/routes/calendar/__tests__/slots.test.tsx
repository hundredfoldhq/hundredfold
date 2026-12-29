import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

/** Click or drag on an empty stretch of the grid, and what the menu there makes (plan call C72). */

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), createBusy: vi.fn(), createTimeOff: vi.fn(), createBlock: vi.fn(), getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), patchBlock: vi.fn(),
  zone: "UTC",
}))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  createBusy: calls.createBusy,
  createTimeOff: calls.createTimeOff,
  createBlock: calls.createBlock,
  patchBlock: calls.patchBlock,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: calls.getTodoSchedule, patchTodoSchedule: calls.patchTodoSchedule }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => calls.zone }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/todos/use-todos", () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock("@/routes/todos/new-todo-dialog-lazy", () => ({
  NEW_TODO_PRELOAD: {},
  // Makes two Todos, as "create another" does: the slot is for the first.
  LazyNewTodoDialog: ({ onClose, onCreated, onTodoMade }: { onClose: () => void; onCreated: () => void; onTodoMade?: (id: string) => void }) => (
    <div role="dialog" aria-label="New Todo">
      <button type="button" onClick={() => { onTodoMade?.("TSK-7"); onTodoMade?.("TSK-8"); onCreated() }}>Make it</button>
      <button type="button" onClick={onClose}>Close the form</button>
    </div>
  ),
}))

const TODAY = "2026-03-06"
const PX = 0.8 // the column is measured as 1152px tall in these tests: 0.8px a minute.

const card = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Write the plan", start: `${TODAY}T14:00:00.000Z`, end: `${TODAY}T15:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})

function show(data: Partial<CalendarWire> = {}, view: React.ReactNode = <DesktopCalendar withLists={false} />) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}</MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The column of a day, measured as a browser would. */
async function column(day = TODAY): Promise<HTMLElement> {
  const found = (await screen.findByTestId("hours-scroll")).querySelector<HTMLElement>(`[data-cal-column="${day}"]`)!
  found.getBoundingClientRect = () => ({ top: 0, left: 0, right: 100, bottom: 1152, width: 100, height: 1152, x: 0, y: 0, toJSON: () => ({}) })
  return found
}

const y = (minute: number) => minute * PX + 0.1
const press = (element: HTMLElement, minute: number, init: PointerEventInit = {}) =>
  fireEvent.pointerDown(element, { clientX: 10, clientY: y(minute), button: 0, pointerType: "mouse", ...init })
const release = (minute: number) => fireEvent.pointerUp(window, { clientX: 10, clientY: y(minute) })
const click = (element: HTMLElement, minute: number) => { press(element, minute); release(minute) }

const mark = () => screen.queryByTestId("slot-mark")
/** Where the drawn slot is, as minutes of its day. */
function slotAt(): [number, number] | null {
  const drawn = mark()
  if (!drawn) return null
  const top = parseFloat(drawn.style.top)
  const height = parseFloat(drawn.style.height)
  return [Math.round((top / 100) * 1440), Math.round(((top + height) / 100) * 1440)]
}
const menuItems = async () => within(await screen.findByRole("menu")).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label"))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  calls.zone = "UTC"
  calls.createBusy.mockResolvedValue({})
  calls.createTimeOff.mockResolvedValue({})
  calls.createBlock.mockResolvedValue({})
  calls.getTodoSchedule.mockResolvedValue({ todoId: "TSK-7", estimateMin: null, version: 3 })
  calls.patchTodoSchedule.mockResolvedValue({})
})

describe("a click on an empty slot", () => {
  it("is thirty minutes from the quarter hour under the pointer, drawn, with the menu beside it headed with the day and times", async () => {
    show()
    click(await column(), 9 * 60 + 40)
    expect(await screen.findByRole("menu")).toBeTruthy()
    expect(slotAt()).toEqual([570, 600])
    expect(within(screen.getByRole("menu")).getByText("Friday 6 Mar, 09:30–10:00")).toBeTruthy()
    // The + minus the repeating Todo, in the same order.
    expect(await menuItems()).toEqual(["Todo", "Fixed event", "Block time", "Unavailable", "Days off"])
  })

  it("is 23:30 to 24:00 at the last quarter hour", async () => {
    show()
    click(await column(), 24 * 60 - 5)
    await screen.findByRole("menu")
    expect(slotAt()).toEqual([1410, 1440])
    expect(within(screen.getByRole("menu")).getByText("Friday 6 Mar, 23:30–24:00")).toBeTruthy()
  })

  it("makes nothing on Escape, and drops the slot", async () => {
    show()
    click(await column(), 600)
    await screen.findByRole("menu")
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(mark()).toBeNull())
    expect(screen.queryByRole("menu")).toBeNull()
    expect(calls.createBusy).not.toHaveBeenCalled()
    expect(calls.createBlock).not.toHaveBeenCalled()
  })

  it("has a Close button, which makes nothing and drops the slot, for a click and for a drag", async () => {
    show()
    const day = await column()
    for (const make of [() => click(day, 600), () => { press(day, 600); fireEvent.pointerMove(window, { clientX: 10, clientY: y(700) }); release(700) }]) {
      make()
      await screen.findByRole("menu")
      expect(mark()).toBeTruthy()
      await userEvent.click(within(screen.getByTestId("slot-menu")).getByRole("button", { name: "Close" }))
      await waitFor(() => expect(mark()).toBeNull())
      expect(screen.queryByRole("menu")).toBeNull()
    }
    expect(calls.createBusy).not.toHaveBeenCalled()
  })

  it("makes nothing on a click outside, and drops the slot", async () => {
    show()
    click(await column(), 600)
    await screen.findByRole("menu")
    await userEvent.click(document.body)
    await waitFor(() => expect(mark()).toBeNull())
    expect(screen.queryByRole("menu")).toBeNull()
    expect(calls.createBusy).not.toHaveBeenCalled()
  })

  it("is not started by pressing on a card", async () => {
    show({ blocks: [card()] })
    const day = await column()
    const item = within(day).getByRole("button", { name: /Write the plan/ })
    press(item, 14 * 60 + 10)
    release(14 * 60 + 10)
    expect(mark()).toBeNull()
    expect(screen.queryByRole("menu")).toBeNull()
  })

  it("is not started by a press in a popover opened from a card, which React sends up through the card's column", async () => {
    show({ blocks: [card()] })
    const day = await column()
    fireEvent.click(within(day).getByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    press(detail, 100)
    release(100)
    fireEvent.click(detail)
    expect(mark()).toBeNull()
  })

  it("opens what a choice makes at that time: Block time is made there, in the calendar's zone", async () => {
    show()
    click(await column(), 9 * 60 + 40)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Block time" }))
    const dialog = await screen.findByRole("dialog")
    expect((within(dialog).getByLabelText("Start") as HTMLInputElement).value).toBe("09:30")
    expect((within(dialog).getByLabelText("End") as HTMLInputElement).value).toBe("10:00")
    expect((within(dialog).getByLabelText("Day") as HTMLInputElement).value).toBe(TODAY)
    // The slot stays drawn while its editor is open.
    expect(mark()).toBeTruthy()
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({ kind: "block", start: `${TODAY}T09:30:00.000Z`, end: `${TODAY}T10:00:00.000Z` })))
    await waitFor(() => expect(mark()).toBeNull())
  })

  it("reads the grid in the reader's zone and the editor in the calendar's", async () => {
    // London reads 14:00; New York, where the calendar is, reads 09:00 on the same instant.
    calls.zone = "Europe/London"
    show({ timeZone: "America/New_York" })
    click(await column(), 14 * 60)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Unavailable" }))
    const dialog = await screen.findByRole("dialog")
    expect((within(dialog).getByLabelText("Start") as HTMLInputElement).value).toBe("09:00")
    expect((within(dialog).getByLabelText("End") as HTMLInputElement).value).toBe("09:30")
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({ start: `${TODAY}T14:00:00.000Z`, end: `${TODAY}T14:30:00.000Z` })))
  })

  it("takes the day clicked for Days off", async () => {
    show()
    click(await column("2026-03-08"), 600)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Days off" }))
    const dialog = await screen.findByRole("dialog")
    expect((within(dialog).getByLabelText("From") as HTMLInputElement).value).toBe("2026-03-08")
    expect((within(dialog).getByLabelText("To") as HTMLInputElement).value).toBe("2026-03-08")
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createTimeOff).toHaveBeenCalledWith(undefined, "2026-03-08", "2026-03-08", undefined))
  })
})

describe("a drag on empty hours", () => {
  it.each([["down", 600, 700], ["up", 700, 600]])("is its own length in quarter hours, %s", async (_way, from, to) => {
    show()
    const day = await column()
    press(day, from)
    fireEvent.pointerMove(window, { clientX: 10, clientY: y(to) })
    expect(slotAt()).toEqual([600, 705])
    release(to)
    await screen.findByRole("menu")
    expect(within(screen.getByRole("menu")).getByText("Friday 6 Mar, 10:00–11:45")).toBeTruthy()
  })

  it("stays in its day, however far sideways the pointer goes", async () => {
    show()
    const day = await column()
    press(day, 600)
    fireEvent.pointerMove(window, { clientX: 900, clientY: y(660) })
    release(660)
    await screen.findByRole("menu")
    expect(within(screen.getByRole("menu")).getByText(/^Friday 6 Mar/)).toBeTruthy()
    expect(within(day).getByTestId("slot-mark")).toBeTruthy()
  })

  it("is cut short by Escape, and makes nothing", async () => {
    show()
    press(await column(), 600)
    fireEvent.pointerMove(window, { clientX: 10, clientY: y(700) })
    expect(slotAt()).not.toBeNull()
    fireEvent.keyDown(window, { key: "Escape" })
    expect(mark()).toBeNull()
    release(700)
    expect(screen.queryByRole("menu")).toBeNull()
  })
})

describe("a drag held at the edge of the hours", () => {
  /** Frames are run by hand: each is one step of the scroll. */
  const frames: FrameRequestCallback[] = []
  const tick = () => act(() => frames.splice(0).forEach((frame) => frame(0)))
  afterEach(() => vi.unstubAllGlobals())

  it("scrolls them, takes the slot along, and stops when the pointer comes away or lets go", async () => {
    show()
    const day = await column()
    const hours = screen.getByTestId("hours-scroll")
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0))
    hours.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 }) as DOMRect
    hours.scrollTop = 0
    // The day moves up under the pointer as the hours scroll.
    day.getBoundingClientRect = () => ({ top: -hours.scrollTop, height: 1152 }) as DOMRect
    press(day, 6 * 60)
    fireEvent.pointerMove(window, { clientX: 10, clientY: 399 })
    const before = slotAt()!
    for (let step = 0; step < 20; step++) tick()
    expect(hours.scrollTop).toBeGreaterThan(200)
    expect(slotAt()![0]).toBe(before[0])
    expect(slotAt()![1]).toBeGreaterThan(before[1] + 200)
    fireEvent.pointerMove(window, { clientX: 10, clientY: 200 })
    tick()
    const rested = hours.scrollTop
    tick()
    expect(hours.scrollTop).toBe(rested)
    fireEvent.pointerMove(window, { clientX: 10, clientY: 399 })
    fireEvent.pointerUp(window, { clientX: 10, clientY: 399 })
    expect(frames).toHaveLength(0)
  })

  it("scrolls them while a block is dragged, and drops it on the hour that came under the pointer", async () => {
    calls.patchBlock.mockResolvedValue({})
    show({ blocks: [card({ start: `${TODAY}T06:00:00.000Z`, end: `${TODAY}T07:00:00.000Z` })] })
    const day = await column()
    const hours = screen.getByTestId("hours-scroll")
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0))
    hours.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 }) as DOMRect
    hours.scrollTop = 0
    day.getBoundingClientRect = () => ({ top: -hours.scrollTop, height: 1152 }) as DOMRect
    const block = within(day).getByRole("button", { name: /^Write the plan/ })
    block.getBoundingClientRect = () => ({ top: 288, height: 48 }) as DOMRect
    document.elementFromPoint = () => day
    press(block, 6 * 60)
    fireEvent.pointerMove(window, { clientX: 10, clientY: 399 })
    for (let step = 0; step < 20; step++) tick()
    expect(hours.scrollTop).toBeGreaterThan(200)
    fireEvent.pointerUp(window, { clientX: 10, clientY: 399 })
    expect(frames).toHaveLength(0)
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledOnce())
    const [, { start }] = calls.patchBlock.mock.calls[0]!
    // 399px down the window is past 08:15 unscrolled; what scrolled under it is hours later.
    expect(Number(start.slice(11, 13))).toBeGreaterThanOrEqual(12)
  })
})

describe("a Todo made on a slot", () => {
  it("is given a pinned block there by the path a drop uses, with the slot's length as a suggested estimate", async () => {
    show()
    click(await column(), 9 * 60 + 40)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Todo" }))
    await userEvent.click(await screen.findByRole("button", { name: "Make it" }))
    await waitFor(() => expect(calls.createBlock).toHaveBeenCalledWith(undefined, "TSK-7", `${TODAY}T09:30:00.000Z`, `${TODAY}T10:00:00.000Z`))
    // The form makes two ("create another"): the slot is for the first.
    expect(calls.createBlock).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-7", { estimateMin: 30, estimateKind: "suggested", expectedVersion: 3 }))
  })

  it("is given the slot a drag chose, in the reader's zone", async () => {
    calls.zone = "Europe/London"
    show({ timeZone: "America/New_York" })
    const day = await column()
    press(day, 15 * 60)
    fireEvent.pointerMove(window, { clientX: 10, clientY: y(16 * 60 + 5) })
    release(16 * 60 + 5)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Todo" }))
    await userEvent.click(await screen.findByRole("button", { name: "Make it" }))
    await waitFor(() => expect(calls.createBlock).toHaveBeenCalledWith(undefined, "TSK-7", `${TODAY}T15:00:00.000Z`, `${TODAY}T16:15:00.000Z`))
  })

  it("stays when its block is refused, and the calendar says why", async () => {
    calls.createBlock.mockRejectedValue(new ApiError(400, "That Todo is on another calendar"))
    show()
    click(await column(), 9 * 60 + 40)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Todo" }))
    await userEvent.click(await screen.findByRole("button", { name: "Make it" }))
    expect((await screen.findByRole("alert")).textContent).toContain("That Todo is on another calendar")
    // Nothing was taken back: no estimate was suggested for a block that was not made.
    expect(calls.patchTodoSchedule).not.toHaveBeenCalled()
  })
})

describe("the keyboard", () => {
  const stop = async () => {
    await screen.findByTestId("hours-scroll")
    return screen.getByTestId("slot-stop")
  }
  const key = (element: HTMLElement, name: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(element, { key: name, ...init })

  it("has the grid's empty time as one tab stop, which says what it is for", async () => {
    show()
    const element = await stop()
    expect(element.tabIndex).toBe(0)
    expect(element.getAttribute("aria-label")).toContain("Empty time")
    expect(document.querySelectorAll("[data-testid=slot-stop]")).toHaveLength(1)
  })

  it("moves the slot by quarter hours, changes its length with Shift, and changes its day with Left and Right, reading each out", async () => {
    show()
    const element = await stop()
    act(() => element.focus())
    // Arriving shows the slot at the next quarter hour from now, 08:00.
    expect(slotAt()).toEqual([480, 510])
    key(element, "ArrowDown")
    expect(slotAt()).toEqual([495, 525])
    key(element, "ArrowUp")
    key(element, "ArrowUp")
    expect(slotAt()).toEqual([465, 495])
    key(element, "ArrowDown", { shiftKey: true })
    key(element, "ArrowDown", { shiftKey: true })
    expect(slotAt()).toEqual([465, 525])
    key(element, "ArrowUp", { shiftKey: true })
    expect(slotAt()).toEqual([465, 510])
    key(element, "ArrowRight")
    expect(within(screen.getByTestId("hours-scroll").querySelector<HTMLElement>('[data-cal-column="2026-03-07"]')!).getByTestId("slot-mark")).toBeTruthy()
    expect(within(element).getByRole("status").textContent).toBe("Saturday 7 Mar, 07:45–08:30")
    expect(element.getAttribute("aria-label")).toContain("Slot Saturday 7 Mar, 07:45–08:30")
    key(element, "ArrowLeft")
    key(element, "ArrowLeft")
    // Not past the first day shown.
    expect(within(element).getByRole("status").textContent).toBe("Friday 6 Mar, 07:45–08:30")
  })

  it("stops at the ends of the day: the last slot is 23:30 to 24:00, and it is never shorter than a quarter hour", async () => {
    show()
    const element = await stop()
    act(() => element.focus())
    for (let step = 0; step < 100; step++) key(element, "ArrowDown")
    expect(slotAt()).toEqual([1410, 1440])
    for (let step = 0; step < 10; step++) key(element, "ArrowUp", { shiftKey: true })
    expect(slotAt()).toEqual([1410, 1425])
    for (let step = 0; step < 100; step++) key(element, "ArrowUp")
    expect(slotAt()).toEqual([0, 15])
  })

  it("opens the menu on Enter, with the day and times, and Escape closes it and brings focus back", async () => {
    show()
    const element = await stop()
    act(() => element.focus())
    key(element, "Enter")
    const menu = await screen.findByRole("menu")
    expect(within(menu).getByText("Friday 6 Mar, 08:00–08:30")).toBeTruthy()
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(element))
    expect(mark()).toBeNull()
  })

  it("makes what a choice makes at the slot, and brings focus back when the editor closes", async () => {
    show()
    const element = await stop()
    act(() => element.focus())
    key(element, "ArrowDown")
    key(element, "Enter")
    await userEvent.click(await screen.findByRole("menuitem", { name: "Block time" }))
    const dialog = await screen.findByRole("dialog")
    expect((within(dialog).getByLabelText("Start") as HTMLInputElement).value).toBe("08:15")
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(document.activeElement).toBe(element))
    expect(calls.createBusy).not.toHaveBeenCalled()
  })
})

describe("a tap on a phone", () => {
  it("opens the menu as a bottom sheet, and a drag creates nothing, so that scrolling is never caught", async () => {
    show({}, <PhoneCalendar />)
    const day = await column()
    // A pointer drag, as a mouse on a narrow screen makes it, starts nothing.
    press(day, 600)
    fireEvent.pointerMove(window, { clientX: 10, clientY: y(700) })
    release(700)
    expect(mark()).toBeNull()
    expect(screen.queryByRole("dialog")).toBeNull()
    // A tap does.
    fireEvent.pointerDown(day, { clientX: 10, clientY: y(600), pointerType: "touch", button: 0 })
    fireEvent.click(day, { clientX: 10, clientY: y(600) })
    const sheet = await screen.findByRole("dialog")
    expect(within(sheet).getByText("Friday 6 Mar, 10:00–10:30")).toBeTruthy()
    expect(within(sheet).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Close", "Todo", "Fixed event", "Block time", "Unavailable", "Days off"])
  })

  it("is closed by its Close button, by Escape and by a press outside, each taking the drawn slot with it", async () => {
    show({}, <PhoneCalendar />)
    const day = await column()
    const tap = () => {
      fireEvent.pointerDown(day, { clientX: 10, clientY: y(600), pointerType: "touch", button: 0 })
      fireEvent.click(day, { clientX: 10, clientY: y(600) })
    }
    const closers: Array<() => unknown> = [
      async () => userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" })),
      () => userEvent.keyboard("{Escape}"),
      async () => userEvent.click(document.querySelector<HTMLElement>("[data-slot=dialog-overlay]") ?? document.body),
    ]
    for (const close of closers) {
      tap()
      await screen.findByRole("dialog")
      expect(mark()).toBeTruthy()
      await close()
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      expect(mark()).toBeNull()
    }
    expect(calls.createBusy).not.toHaveBeenCalled()
  })
})

describe("the Add sheet of a phone", () => {
  it("is closed by its Close button, by Escape and by a press outside, and makes nothing", async () => {
    show({}, <PhoneCalendar />)
    const closers: Array<() => unknown> = [
      async () => userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" })),
      () => userEvent.keyboard("{Escape}"),
      () => userEvent.click(document.querySelector<HTMLElement>("[data-slot=dialog-overlay]") ?? document.body),
    ]
    for (const close of closers) {
      await userEvent.click(await screen.findByRole("button", { name: "Add to the calendar" }))
      await screen.findByRole("dialog")
      await close()
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    }
    expect(calls.createBusy).not.toHaveBeenCalled()
    expect(calls.createBlock).not.toHaveBeenCalled()
  })
})

describe("a slot nobody is choosing any more", () => {
  it("is dropped with its menu when its day is no longer shown", async () => {
    show()
    click(await column("2026-03-12"), 600)
    await screen.findByRole("menu")
    act(() => setCalendarUi({ anchor: "2026-03-20" }))
    await waitFor(() => expect(mark()).toBeNull())
    expect(screen.queryByRole("menu")).toBeNull()
    act(() => setCalendarUi({ anchor: undefined }))
    await column("2026-03-12")
    expect(mark()).toBeNull()
  })

  it("is dropped when the keyboard's stop loses the focus to nothing, and kept when it goes to something on the page", async () => {
    show()
    await screen.findByTestId("hours-scroll")
    const stop = screen.getByTestId("slot-stop")
    act(() => stop.focus())
    expect(mark()).not.toBeNull()
    fireEvent.blur(stop, { relatedTarget: screen.getByRole("button", { name: "Next week" }) })
    expect(mark()).not.toBeNull()
    fireEvent.blur(stop, { relatedTarget: null })
    expect(mark()).toBeNull()
  })
})

describe("an editor somebody has begun to fill in", () => {
  /** Choices made without typing, each of which is something to lose. */
  const CHOICES: Array<[string, (dialog: HTMLElement) => Promise<void>]> = [
    ["a time", async (dialog) => {
      await userEvent.click(within(dialog).getByLabelText("End"))
      await userEvent.click(await screen.findByRole("option", { name: /^11:00/ }))
    }],
    ["a day", async (dialog) => {
      await userEvent.click(within(dialog).getByLabelText("Day"))
      await userEvent.click(within(await screen.findByRole("dialog", { name: "Choose a day: Day" })).getByRole("button", { name: /11/ }))
    }],
    ["a repeat", async (dialog) => {
      await userEvent.click(within(dialog).getByRole("combobox", { name: "Repeat" }))
      await userEvent.click(await screen.findByRole("option", { name: "Every week" }))
    }],
  ]
  const form = () => screen.queryByRole("dialog", { name: "Unavailable" })
  async function open(entry = "Unavailable") {
    click(await column(), 9 * 60 + 40)
    await userEvent.click(await screen.findByRole("menuitem", { name: entry }))
    return screen.findByRole("dialog", { name: entry })
  }
  const pressElsewhere = () => fireEvent.pointerDown(screen.getByTestId("time-grid-head"), { button: 0, pointerType: "mouse" })

  it.each(CHOICES)("stays open for a press elsewhere once %s has been chosen", async (_what, choose) => {
    show()
    await choose(await open())
    pressElsewhere()
    await act(async () => { await Promise.resolve() })
    expect(form()).toBeTruthy()
  })

  it("closes for a press elsewhere, or when its days go, while nothing has been changed", async () => {
    show()
    await open()
    pressElsewhere()
    await waitFor(() => expect(form()).toBeNull())
    await open()
    act(() => setCalendarUi({ anchor: "2026-03-13" }))
    await waitFor(() => expect(form()).toBeNull())
  })

  it("opens while the focus of the last one is still on its way back, and keeps its own", async () => {
    show()
    await open()
    const frames: FrameRequestCallback[] = []
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback))
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => { frames[id - 1] = () => {} })
    pressElsewhere()
    await waitFor(() => expect(form()).toBeNull())
    const late = frames.length
    expect(late).toBeGreaterThan(0)
    click(await column(), 9 * 60 + 40)
    act(() => frames.slice(0, late).forEach((callback) => callback(0)))
    frame.mockRestore()
    cancel.mockRestore()
    expect(document.activeElement).not.toBe(screen.getByTestId("slot-stop"))
    expect(await screen.findByRole("menuitem", { name: "Unavailable" })).toBeTruthy()
  })

  const dentist = {
    id: "busy_1", kind: "unavailable" as const, note: null, title: "Dentist", start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false, repeat: null,
    bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T13:00:00.000Z`, seriesEnd: `${TODAY}T14:00:00.000Z`,
  }

  it("does not take the focus from the editor that takes its place", async () => {
    show({ busy: [dentist] })
    await open()
    fireEvent.click(screen.getByRole("button", { name: /^Dentist/ }))
    await act(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(form()).toBeNull()
    expect(screen.getByRole("dialog", { name: "Edit unavailable" }).contains(document.activeElement)).toBe(true)
  })

  it("keeps what is chosen for a slot from opening over it, and drops that slot", async () => {
    show({ busy: [dentist] })
    await userEvent.click(await screen.findByRole("button", { name: /^Dentist/ }))
    await userEvent.type(await screen.findByLabelText("Note (optional)"), "Bring the form")
    click(await column(), 9 * 60 + 40)
    await userEvent.click(await screen.findByRole("menuitem", { name: "Unavailable" }))
    await waitFor(() => expect(mark()).toBeNull())
    expect(form()).toBeNull()
    expect(screen.getByDisplayValue("Bring the form")).toBeTruthy()
  })

  it("leaves the focus on what was pressed to close it", async () => {
    show()
    await open()
    const next = screen.getByRole("button", { name: "Next week" })
    pressElsewhere()
    act(() => next.focus())
    await waitFor(() => expect(form()).toBeNull())
    await act(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(document.activeElement).toBe(next)
  })

  it.each([["a week is stepped", { anchor: "2026-03-13" }], ["the view is changed", { mode: "month" as const }]])("outlives its slot when %s, and saves what it was opened for", async (_what, to) => {
    show()
    await userEvent.type(within(await open()).getByLabelText("Title (optional)"), "School run")
    act(() => setCalendarUi(to))
    await waitFor(() => expect(mark()).toBeNull())
    expect((within(form()!).getByLabelText("Title (optional)") as HTMLInputElement).value).toBe("School run")
    await userEvent.click(within(form()!).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createBusy).toHaveBeenCalledWith(undefined, expect.objectContaining({ title: "School run", start: `${TODAY}T09:30:00.000Z` })))
    await waitFor(() => expect(form()).toBeNull())
  })

  it("stays when the hours it is beside are scrolled, and closes by Escape, its × and Cancel", async () => {
    show()
    for (const close of [() => userEvent.keyboard("{Escape}"), () => userEvent.click(within(form()!).getByRole("button", { name: "Close" })), () => userEvent.click(within(form()!).getByRole("button", { name: "Cancel" }))]) {
      await userEvent.type(within(await open()).getByLabelText("Title (optional)"), "School run")
      fireEvent.scroll(screen.getByTestId("hours-scroll"))
      expect(form()).toBeTruthy()
      await close()
      await waitFor(() => expect(form()).toBeNull())
    }
    expect(calls.createBusy).not.toHaveBeenCalled()
  })

  it("outlives the card it was opened from, when its days go", async () => {
    show({ busy: [dentist] })
    await userEvent.click(await screen.findByRole("button", { name: /^Dentist/ }))
    const dialog = await screen.findByRole("dialog", { name: "Edit unavailable" })
    await userEvent.type(within(dialog).getByLabelText("Note (optional)"), "Bring the form")
    act(() => setCalendarUi({ anchor: "2026-03-13" }))
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Dentist/ })).toBeNull())
    expect((screen.getByLabelText("Note (optional)") as HTMLInputElement).value).toBe("Bring the form")
  })

  it("moves nothing by keyboard and opens no menu while an editor is open", async () => {
    show()
    const dialog = await open("Block time")
    const stop = screen.getByTestId("slot-stop")
    expect(within(stop).getByRole("status").textContent).toBe("Friday 6 Mar, 09:30–10:00")
    fireEvent.keyDown(stop, { key: "ArrowDown" })
    expect(within(stop).getByRole("status").textContent).toBe("Friday 6 Mar, 09:30–10:00")
    fireEvent.keyDown(stop, { key: "Enter" })
    expect(screen.queryByRole("menu")).toBeNull()
    expect(screen.getByRole("dialog", { name: "Block time" })).toBe(dialog)
  })

  it("makes no slot and moves none by pointer while an editor is open", async () => {
    show()
    const dialog = await open("Block time")
    // Changed, so the press does not close it: what is tested is that the grid ignores the press.
    await userEvent.type(within(dialog).getByLabelText("Note (optional)"), "Hold")
    const day = await column()
    press(day, 11 * 60)
    release(11 * 60)
    await act(async () => { await Promise.resolve() })
    expect(slotAt()).toEqual([570, 600])
    expect(screen.queryByRole("menu")).toBeNull()
    expect(screen.getByRole("dialog", { name: "Block time" })).toBe(dialog)
  })
})
