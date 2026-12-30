import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Notices } from "@/components/ui/notices"
import { ApiError } from "@/lib/api"
import type { BlockWire, CalendarWire, ExternalWire } from "@/lib/calendar-api"
import { clearNoticeSink } from "@/lib/notices"
import { clearHostBridge } from "@/apps/sdk/host-bridge"
import { installVirtualLayout, type VirtualLayout } from "@/test/virtual-layout"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { doneAfter, marksDone } from "../phone/use-swipe-complete"
import { calendarFixture, SETTINGS } from "./fixtures"

/** A list's row swiped sideways on a phone is marked done, and can be taken back; the day's grid is never swiped done. Today is Friday 6 March 2026, 11:00 UTC. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), patchBlock: vi.fn(), undoChange: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  patchBlock: calls.patchBlock,
  undoChange: calls.undoChange,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: async () => ({}), patchTodoSchedule: vi.fn() }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const at = (time: string) => `${TODAY}T${time}:00.000Z`
const work = (id: string, from: string, to: string, patch: Partial<BlockWire> = {}): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Todo ${id}`, start: at(from), end: at(to), source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})
const meeting: ExternalWire = { id: "m", title: "Meeting m", start: at("15:00"), end: at("16:00"), allDay: false, busy: true, ignored: false }

let server: Partial<CalendarWire>
let layout: VirtualLayout

function show(patch: Partial<CalendarWire>, view: React.ReactNode = <PhoneCalendar />) {
  server = patch
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}<Notices /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const card = (title: string) => screen.findByRole("button", { name: new RegExp(`^${title},`) })
const point = (x: number, y: number) => ({ clientX: x, clientY: y })
type Point = [number, number]

/** A finger that goes down at `from`, passes each of `via`, and lifts at the last. */
function swipe(element: Element, from: Point, ...via: Point[]) {
  fireEvent.touchStart(element, { touches: [point(...from)] })
  for (const to of via) fireEvent.touchMove(element, { touches: [point(...to)] })
  fireEvent.touchEnd(element, { changedTouches: [point(...via[via.length - 1]!)] })
}

async function openView(name: "Agenda" | "Month") {
  const user = userEvent.setup()
  await user.click(await screen.findByRole("button", { name: "View: Day" }))
  await user.click(screen.getByRole("menuitemradio", { name }))
}

async function showAgenda(patch: Partial<CalendarWire>) {
  show(patch)
  await openView("Agenda")
}

const selectedDay = () => within(screen.getByRole("group", { name: "Day" })).getByRole("button", { pressed: true }).getAttribute("aria-label")!
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  vi.clearAllMocks()
  clearNoticeSink()
  clearHostBridge()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(at("11:00")))
  resetCalendarUi()
  setCalendarUi({ mode: "day" })
  calls.getCalendar.mockImplementation(async () => calendarFixture(server))
  // The write, as the gateway keeps it.
  calls.patchBlock.mockImplementation(async (id: string, body: { doneMin: number }) => {
    server = { ...server, blocks: server.blocks!.map((block) => (block.id === id ? { ...block, ...body } : block)) }
  })
  layout = installVirtualLayout(150, 600, { scroller: ".cal-ag", row: "[data-index]", rowId: "data-key" }, () => 0, { eagerBinding: true })
})
afterEach(() => {
  cleanup()
  layout.release()
  vi.useRealTimers()
})

describe("how far is far enough", () => {
  it("is a share of the card, held between a narrow card's least and a wide one's most", () => {
    expect([100, 300, 1000].map(doneAfter)).toEqual([96, 120, 144])
  })

  it("takes a swipe either way, mostly across, and past that", () => {
    expect(marksDone(120, 0, 300)).toBe(true)
    expect(marksDone(-120, 10, 300)).toBe(true)
    expect(marksDone(119, 0, 300)).toBe(false)
    expect(marksDone(120, 100, 300)).toBe(false)
  })
})

describe("on a phone's Agenda", () => {
  it.each([["right", 320], ["left", -120]])("marks the block done with a swipe %s and offers Undo", async (_way, to) => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00", { doneMin: 15 })] })
    const button = await card("Todo a")
    swipe(button, [100, 300], [Math.max(1, 100 + to / 2), 301], [100 + (to > 0 ? to - 100 : to), 302])
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("a", { doneMin: 60 }))
    expect(await screen.findByText("Marked done: Todo a")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    // Back to what was counted before, and not to nothing.
    await waitFor(() => expect(calls.patchBlock).toHaveBeenLastCalledWith("a", { doneMin: 15 }))
    expect(screen.queryByText("Marked done: Todo a")).toBeNull()
  })

  describe("once the calendar has moved work up into its time", () => {
    /** Marked done, with the change the gateway names, and Undo pressed. */
    async function undone(reply: object = {}) {
      const kept = calls.patchBlock.getMockImplementation()!
      calls.patchBlock.mockImplementation(async (...args: unknown[]) => { await kept(...args); return { changeId: "chg_1", ...reply } })
      await showAgenda({ blocks: [work("a", "13:00", "14:00", { doneMin: 15 })] })
      swipe(await card("Todo a"), [100, 300], [260, 301], [320, 302])
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
      await waitFor(() => expect(calls.undoChange).toHaveBeenCalledExactlyOnceWith("chg_1"))
      await settle()
    }

    it("takes the whole change back, and does not only write the minutes", async () => {
      calls.undoChange.mockResolvedValue({ undone: true })
      await undone()
      expect(calls.patchBlock).toHaveBeenCalledTimes(1)
      expect(screen.queryByText("Couldn't undo: Todo a")).toBeNull()
    })

    it("puts back what was counted where the block has changed since", async () => {
      calls.undoChange.mockRejectedValue(new ApiError(409, "What it changed has moved on since"))
      await undone()
      await waitFor(() => expect(calls.patchBlock).toHaveBeenLastCalledWith("a", { doneMin: 15 }))
      expect(screen.queryByText("Couldn't undo: Todo a")).toBeNull()
    })

    it("says why where the mark took the block off the calendar, with nothing left to write the minutes on", async () => {
      calls.undoChange.mockRejectedValue(new ApiError(409, "What it changed has moved on since"))
      await undone({ removed: true })
      expect(await screen.findByText("Couldn't undo: Todo a")).toBeTruthy()
      expect(screen.getByText(/What it changed has moved on since/)).toBeTruthy()
      expect(calls.patchBlock).toHaveBeenCalledTimes(1)
    })

    it("says so when it fails any other way, and writes nothing else", async () => {
      calls.undoChange.mockRejectedValue(new ApiError(500, "The gateway fell over"))
      await undone()
      expect(await screen.findByText("Couldn't undo: Todo a")).toBeTruthy()
      expect(calls.patchBlock).toHaveBeenCalledTimes(1)
    })
  })

  it("shows what letting go will do as the card moves, and when it will", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    const button = await card("Todo a")
    fireEvent.touchStart(button, { touches: [point(200, 300)] })
    expect(screen.queryByTestId("swipe-reveal")).toBeNull()
    fireEvent.touchMove(button, { touches: [point(240, 300)] })
    expect(button.style.transform).toBe("translateX(40px)")
    expect(screen.getByTestId("swipe-reveal").textContent).toBe("Mark done")
    expect(screen.getByTestId("swipe-reveal").hasAttribute("data-armed")).toBe(false)
    fireEvent.touchMove(button, { touches: [point(320, 300)] })
    expect(screen.getByTestId("swipe-reveal").hasAttribute("data-armed")).toBe(true)
  })

  it.each<[string, Point[]]>([
    ["short of the threshold", [[260, 300]]],
    ["dragged past it and taken back", [[340, 300], [210, 300]]],
    ["a scroll", [[210, 420]]],
    ["a scroll that drifts across afterwards", [[204, 340], [340, 345]]],
  ])("marks nothing for a swipe that is %s", async (_what, via) => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    swipe(await card("Todo a"), [200, 300], ...via)
    await settle()
    expect(calls.patchBlock).not.toHaveBeenCalled()
  })

  it("marks nothing when the touch is cancelled or a second finger lands", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    const button = await card("Todo a")
    fireEvent.touchStart(button, { touches: [point(100, 300)] })
    fireEvent.touchMove(button, { touches: [point(300, 300)] })
    fireEvent.touchCancel(button)
    fireEvent.touchEnd(button, { changedTouches: [point(300, 300)] })
    fireEvent.touchStart(button, { touches: [point(100, 300)] })
    fireEvent.touchMove(button, { touches: [point(300, 300)] })
    fireEvent.touchStart(button, { touches: [point(300, 300), point(120, 300)] })
    fireEvent.touchEnd(button, { changedTouches: [point(300, 300)] })
    await settle()
    expect(calls.patchBlock).not.toHaveBeenCalled()
  })

  it.each([["before the first has moved", false], ["after it has gone far enough", true]])("marks nothing when a second finger lands off the card %s", async (_when, moved) => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    const button = await card("Todo a")
    fireEvent.touchStart(button, { touches: [point(100, 300)] })
    if (moved) fireEvent.touchMove(button, { touches: [point(300, 300)] })
    fireEvent.touchStart(document.body, { touches: [point(300, 300), point(200, 600)] })
    fireEvent.touchMove(button, { touches: [point(320, 300), point(200, 700)] })
    fireEvent.touchEnd(button, { changedTouches: [point(320, 300)] })
    await settle()
    expect(calls.patchBlock).not.toHaveBeenCalled()
    // The next swipe, with one finger, counts again.
    swipe(button, [100, 300], [300, 300])
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("a", { doneMin: 60 }))
  })

  it("leaves a touch from the screen's edge to the back gesture", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    swipe(await card("Todo a"), [10, 300], [250, 300])
    await settle()
    expect(calls.patchBlock).not.toHaveBeenCalled()
  })

  it("does not open the card a drag ends on, and still opens it for a tap", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    const button = await card("Todo a")
    swipe(button, [200, 300], [250, 300])
    fireEvent.click(button, { detail: 1 })
    expect(screen.queryByTestId("block-detail")).toBeNull()
    fireEvent.touchStart(button, { touches: [point(200, 300)] })
    fireEvent.touchEnd(button, { changedTouches: [point(200, 300)] })
    fireEvent.click(button, { detail: 1 })
    // The button that marks it done for a keyboard or a mouse.
    expect(await screen.findByRole("button", { name: "Mark done" })).toBeTruthy()
  })

  it("offers no swipe on what has no Mark done", async () => {
    await showAgenda({ blocks: [work("done", "09:00", "10:00", { doneMin: 60 }), work("hidden", "13:00", "14:00", { todoId: undefined, title: undefined })], external: [meeting] })
    fireEvent.click(await screen.findByRole("button", { name: /Earlier today/ }))
    for (const title of ["Todo done", "Meeting m", "Busy"]) expect((await card(title)).hasAttribute("data-swipe-complete"), title).toBe(false)
    swipe(await card("Meeting m"), [300, 300], [100, 300])
    await settle()
    expect(calls.patchBlock).not.toHaveBeenCalled()
  })

  it("marks an event that was made a Todo done, through the block that holds its time", async () => {
    const linked: ExternalWire = { ...meeting, todoId: "TSK-m", blockId: "wb_m", doneMin: 10 }
    calls.patchBlock.mockResolvedValue({})
    await showAgenda({ external: [linked] })
    swipe(await card("Meeting m"), [300, 300], [100, 300])
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("wb_m", { doneMin: 60 }))
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(calls.patchBlock).toHaveBeenLastCalledWith("wb_m", { doneMin: 10 }))
  })

  it("gives no swipe to a linked event that is done", async () => {
    await showAgenda({ external: [{ ...meeting, todoId: "TSK-m", blockId: "wb_m", doneMin: 60 }] })
    expect((await card("Meeting m")).hasAttribute("data-swipe-complete")).toBe(false)
  })

  it("draws the work of a done Todo as done, with no time counted on it", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00", { todoDone: true })], external: [{ ...meeting, todoId: "TSK-m", todoDone: true }] })
    fireEvent.click(screen.queryByRole("button", { name: /Earlier today/ }) ?? document.body)
    for (const title of ["Todo a", "Meeting m"]) expect((await card(title)).hasAttribute("data-swipe-complete"), title).toBe(false)
    expect((await card("Todo a")).getAttribute("aria-label")).toContain("Done")
  })

  it.each([
    [{ todoClosed: true }, "Its Todo is done too"],
    [{ todoKept: "it has open sub-Todos" }, "Its Todo stays open: it has open sub-Todos"],
  ])("says what became of the Todo", async (reply, said) => {
    calls.patchBlock.mockResolvedValue({ changeId: "chg_1", ...reply })
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    swipe(await card("Todo a"), [300, 300], [100, 300])
    expect(await screen.findByText(said)).toBeTruthy()
  })

  it("says why a mark that closed its Todo can't be undone, and does not part-undo it", async () => {
    calls.patchBlock.mockResolvedValue({ changeId: "chg_1", todoClosed: true })
    calls.undoChange.mockRejectedValue(new ApiError(409, "What it changed has moved on since"))
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    swipe(await card("Todo a"), [300, 300], [100, 300])
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }))
    expect(await screen.findByText("Couldn't undo: Todo a")).toBeTruthy()
    expect(calls.patchBlock).toHaveBeenCalledTimes(1)
  })

  it("says why when the write is refused, and offers no Undo", async () => {
    await showAgenda({ blocks: [work("a", "13:00", "14:00")] })
    calls.patchBlock.mockRejectedValue(new ApiError(403, "Not yours to change"))
    swipe(await card("Todo a"), [100, 300], [300, 300])
    expect(await screen.findByText("Couldn't mark done: Todo a")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull()
  })
})

describe("on a phone's day, a grid and not a list", () => {
  const linked: ExternalWire = { ...meeting, todoId: "TSK-m", blockId: "wb_m", doneMin: 10 }

  it.each<[string, string, Partial<CalendarWire>]>([
    ["a block", "Todo a", { blocks: [work("a", "13:00", "14:00")] }],
    ["an event that was made a Todo", "Meeting m", { external: [linked] }],
  ])("gives %s no swipe, so a swipe across it steps the day and marks nothing", async (_what, title, patch) => {
    show(patch)
    const button = await card(title)
    expect(button.hasAttribute("data-swipe-complete")).toBe(false)
    swipe(button, [300, 300], [100, 300])
    await waitFor(() => expect(selectedDay()).toMatch(/^Saturday 7 Mar/))
    expect(calls.patchBlock).not.toHaveBeenCalled()
    expect(screen.queryByTestId("swipe-reveal")).toBeNull()
  })
})

describe("in a phone's other lists", () => {
  it("keeps Undo after an Agenda row has folded away", async () => {
    show({ blocks: [work("early", "09:00", "10:00"), work("next", "13:00", "14:00")] })
    await openView("Agenda")
    // Ended and not done: swiped, it joins "Earlier today" as done, and its row is gone.
    fireEvent.click(await screen.findByRole("button", { name: /Earlier today/ }))
    swipe(await card("Todo early"), [100, 300], [300, 300])
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("early", { doneMin: 60 }))
    expect(await screen.findByText("Marked done: Todo early")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(calls.patchBlock).toHaveBeenLastCalledWith("early", { doneMin: 0 }))
  })

  it("marks a row of the Month's day list done", async () => {
    show({ blocks: [work("a", "13:00", "14:00")] })
    await openView("Month")
    await screen.findByTestId("small-month")
    swipe(await card("Todo a"), [300, 300], [100, 300])
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("a", { doneMin: 60 }))
  })
})

describe("on a desktop", () => {
  it("gives a block no swipe", async () => {
    show({ blocks: [work("a", "13:00", "14:00")] }, <DesktopCalendar withLists={false} />)
    setCalendarUi({ mode: "day" })
    expect((await card("Todo a")).hasAttribute("data-swipe-complete")).toBe(false)
  })
})
