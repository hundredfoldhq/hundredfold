import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { AtRiskWire, BlockWire, SeriesWire, UnscheduledWire } from "@/lib/calendar-api"
import { clearNoticeSink, registerNoticeSink, type AppNotice } from "@/lib/notices"
import type { AfterOrderWire, OrderEnd, OrdersWire } from "@/lib/orders"
import { planAgenda } from "./agenda-orders-helpers"
import { BlockFacts, OutOfOrder } from "../detail/block-facts"
import { QuickFixes } from "../detail/quick-fixes"
import { cardText } from "../grid/card-text"
import { anyTimeOf } from "../grid/day-extras"
import { cardName, EventCard } from "../grid/event-card"
import { tellMoved, type Moved } from "../grid/moved-notice"
import { useDrop } from "../grid/use-drop"
import { EditorHost } from "../editors/editor-host"
import { AtRiskList } from "../lists/at-risk-list"
import { riskRows } from "../lists/risk-rows"
import { UnscheduledList } from "../lists/unscheduled-list"
import { dayModel, monthGrid } from "../model"
import { leftText } from "../runs/run-text"
import { monthCells } from "../month/month-model"
import { calendarFixture } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getSeries: vi.fn(), patchSeries: vi.fn(), undoChange: vi.fn(), getDeadlineFixes: vi.fn(), applyDeadlineFix: vi.fn(),
  getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), setStatus: vi.fn(), member: vi.fn(), patch: vi.fn(), patchBlock: vi.fn(), tree: vi.fn(),
}))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: calls.getTodoSchedule, patchTodoSchedule: calls.patchTodoSchedule, getCalendarSchedules: async () => [] }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, patch: calls.patch, api: { ...actual.api, setWorkItemStatus: calls.setStatus, getWorkItemTree: calls.tree, searchWorkItems: async () => ({ workItems: [] }) } }
})
vi.mock("@/lib/todo-preview", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/todo-preview")>()), useTodoPreview: () => ({ data: undefined }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => (calls.member() ? { principal: calls.member() } : null) }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))

const WRITE: OrderEnd = { type: "todo", id: "TSK-7", title: "Write", status: "backlog" }
const CANCELLED: OrderEnd = { type: "todo", id: "TSK-7", title: "Write", status: "cancelled" }
const WARM: OrderEnd = { type: "series", id: "ser_warm", title: "Warm-up" }

const block = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_2", todoId: "TSK-8", title: "Send", board: "ops", start: "2026-03-06T13:00:00.000Z", end: "2026-03-06T13:30:00.000Z",
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "", ...patch,
})
const after: AfterOrderWire = { id: "ord_1", kind: "after", state: "counts", earlier: WRITE }
const held: AfterOrderWire = { id: "ord_2", kind: "must_after", state: "held", earlier: CANCELLED }
const orders = (list: AfterOrderWire[], patch: Partial<OrdersWire> = {}): OrdersWire => ({ after: list, before: [], held: list.some((entry) => entry.state === "held"), ...patch })
const schedule = (patch: object = {}) => ({ todoId: "TSK-8", version: 4, orders: orders([after]), estimateMin: 30, ...patch })
const series = (patch: Partial<SeriesWire> = {}) => seriesFixture({ id: "ser_practice", template: { title: "Practice" }, occurrences: [], ...patch })

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const show = (node: React.ReactNode) => render(<QueryClientProvider client={client()}><MemoryRouter><EditorHost>{node}</EditorHost></MemoryRouter></QueryClientProvider>)
const tree = (...children: string[]) => ({ tree: { root: { id: "TSK-9", status: "backlog", children: children.map((status) => ({ status, children: [] })) } } })
const viewer = () => ({ kind: "member", user: { id: "mia1" }, boards: [{ department: "ops", role: "viewer" }] })

beforeEach(() => {
  vi.clearAllMocks()
  calls.getSeries.mockResolvedValue({ owner: "@operator", series: [] })
  calls.getTodoSchedule.mockResolvedValue(schedule())
  calls.patchTodoSchedule.mockResolvedValue(schedule())
  calls.member.mockReturnValue(null)
  calls.tree.mockResolvedValue(tree())
})
afterEach(() => clearNoticeSink())

describe("a block out of order", () => {
  const data = calendarFixture({
    blocks: [block({ outOfOrder: true, after: [WRITE, null] })],
    atRisk: [{ kind: "out_of_order", todoId: "TSK-8", title: "Send", blockId: "wb_2", earlier: WRITE }],
  })
  const text = cardText({ kind: "block", key: "wb_2", start: 780, end: 810, block: data.blocks[0]! }, data)

  it("says so on its card, however short, and in its name", () => {
    expect(text.flag).toBe("Out of order")
    expect(cardName(text, "13:00–13:30")).toContain("Send, Out of order")
    for (const height of [14, 24, 90]) {
      const view = render(<EventCard text={text} time="13:00–13:30" room={{ height }} />)
      expect(view.container.textContent).toContain("Out of order")
      view.unmount()
    }
  })

  it("names what it comes after, and with which it is out of order, and never one the reader can't open", () => {
    show(<><OutOfOrder block={data.blocks[0]!} data={data} /><BlockFacts block={{ ...data.blocks[0]!, todoId: undefined }} data={data} /></>)
    expect(screen.getByTestId("block-out-of-order").textContent).toBe("Out of order: TSK-8 Send comes after TSK-7 Write")
    expect(screen.getByText("TSK-7 Write and a Todo you can't open")).toBeTruthy()
  })

  it("says it from the earlier one too", () => {
    show(<OutOfOrder block={block({ todoId: "TSK-7", outOfOrder: true })} data={data} />)
    expect(screen.getByTestId("block-out-of-order").textContent).toBe("Out of order: TSK-8 Send comes after TSK-7 Write")
  })

  it("is not what a full day of the month leaves out", () => {
    const full = calendarFixture({ blocks: [...[1, 2, 3].map((hour) => block({ id: `wb_${hour}`, todoId: `TSK-${hour}`, title: `Task ${hour}`, start: `2026-03-06T0${hour}:00:00.000Z`, end: `2026-03-06T0${hour}:30:00.000Z` })), block({ outOfOrder: true })] })
    const cell = monthCells(full, monthGrid("2026-03-06"), { zone: "UTC", today: "2026-03-06", series: [] }, 2).find((one) => one.day === "2026-03-06")!
    expect(cell.shown.map((line) => line.title)).toEqual(["Task 1", "Send"])
    expect(cell.more).toBe(2)
  })

  it("is a line of the month and of the agenda even where it happens every day", () => {
    const daily = series({ rule: { freq: "daily", interval: 1 }, occurrences: [{ seriesId: "ser_practice", periodStart: "2026-03-09", todoId: "TSK-8", dueAt: "2026-03-10T00:00:00.000Z", outcome: null, closedAt: null, status: "backlog" }] })
    const later = calendarFixture({ blocks: [block({ outOfOrder: true, start: "2026-03-09T13:00:00.000Z", end: "2026-03-09T13:30:00.000Z" })] })
    const cell = monthCells(later, monthGrid("2026-03-06"), { zone: "UTC", today: "2026-03-06", series: [daily] }).find((one) => one.day === "2026-03-09")!
    expect(cell.lines.map((line) => [line.title, line.flag])).toEqual([["Send", "Out of order"]])
    const day = planAgenda(later, [daily], "2026-03-09")
    expect(day.items).toHaveLength(1)
    expect(day.everyday).toBeUndefined()
  })
})

describe("At risk", () => {
  const risk: AtRiskWire[] = [
    { kind: "deadline", todoId: "TSK-9", title: "Pay", state: "missed", shortfallMin: 30 },
    { kind: "held", todoId: "TSK-9", title: "Pay", earlier: CANCELLED },
    { kind: "out_of_order", todoId: "TSK-8", title: "Send", blockId: "wb_2", earlier: WRITE },
    { kind: "out_of_order", todoId: "TSK-8", title: "Send", blockId: "wb_2", earlier: null },
    { kind: "held", seriesId: "ser_practice", title: "Practice", earlier: CANCELLED },
  ]
  const list = () => show(<AtRiskList data={calendarFixture({ atRisk: risk })} series={[]} owner={undefined} sheet={false} />)
  const rows = () => screen.getAllByRole("button").map((row) => row.textContent)

  it("lists each broken order once, naming both, and a held one by itself", () => {
    expect(riskRows(risk).map((row) => row.item.kind)).toEqual(["held", "held", "out_of_order", "out_of_order"])
    list()
    expect(rows()).toEqual([
      "Pay TSK-9Waiting for your choice. TSK-7 Write was cancelled. Missed · Short by 30m",
      "PracticeWaiting for your choice. TSK-7 Write was cancelled",
      "Send TSK-8Out of order. TSK-8 Send comes after TSK-7 Write",
      "Send TSK-8Out of order. TSK-8 Send comes after a Todo you can't open",
    ])
  })

  it("offers a held Todo its three choices, and applies one", async () => {
    calls.getTodoSchedule.mockResolvedValue(schedule({ todoId: "TSK-9", orders: orders([held]) }))
    list()
    fireEvent.click(screen.getByRole("button", { name: /^Pay/ }))
    const choices = await screen.findByTestId("order-held")
    expect(within(choices).getAllByRole("button").map((button) => button.textContent)).toEqual(["Go ahead anyway", "Wait for another Todo", "Cancel this one too"])
    fireEvent.click(within(choices).getByRole("button", { name: "Go ahead anyway" }))
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-9", { orders: [{ do: "set_aside", order: "ord_2" }], expectedVersion: 4 }))
  })

  it("waits to cancel a held Todo where its own page does, over an open sub-Todo", async () => {
    calls.getTodoSchedule.mockResolvedValue(schedule({ todoId: "TSK-9", orders: orders([held]) }))
    calls.tree.mockResolvedValue(tree("backlog", "done"))
    list()
    fireEvent.click(screen.getByRole("button", { name: /^Pay/ }))
    expect(await screen.findByText("1 sub-Todo still open")).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel this one too" }).disabled).toBe(true)
  })

  it("cancels one with no open sub-Todo", async () => {
    calls.getTodoSchedule.mockResolvedValue(schedule({ todoId: "TSK-9", orders: orders([held]) }))
    calls.setStatus.mockResolvedValue({})
    list()
    fireEvent.click(screen.getByRole("button", { name: /^Pay/ }))
    const cancel = () => screen.getByRole<HTMLButtonElement>("button", { name: "Cancel this one too" })
    await screen.findByTestId("order-held")
    await waitFor(() => expect(cancel().disabled).toBe(false))
    fireEvent.click(cancel())
    await waitFor(() => expect(calls.setStatus).toHaveBeenCalled())
  })

  it("says on a held one's row and in its detail that its deadline is at risk", async () => {
    show(<AtRiskList data={calendarFixture({ atRisk: [
      { kind: "deadline", todoId: "TSK-9", title: "Pay", state: "will_miss", shortfallMin: 0, dueAt: "2026-03-13T00:00:00.000Z" },
      { kind: "held", todoId: "TSK-9", title: "Pay", earlier: CANCELLED },
    ] })} series={[]} owner={undefined} sheet={false} />)
    const said = "TSK-7 Write was cancelled. Will miss · due Thu 12"
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toContain(`Waiting for your choice. ${said}`)
    fireEvent.click(screen.getByRole("button", { name: /^Pay/ }))
    expect((await screen.findByTestId("risk-detail")).textContent).toContain(`Waiting for your choice · ${said}`)
  })

  it("asks of a whole repeat on the repeat, and ends it where asked", async () => {
    calls.getSeries.mockResolvedValue({ owner: "@operator", series: [series({ board: "ops", orders: orders([held]) })] })
    calls.patch.mockResolvedValue({ series: series() })
    list()
    fireEvent.click(screen.getByRole("button", { name: /^Practice/ }))
    const choices = await screen.findByTestId("order-held")
    expect(within(choices).getByRole("button", { name: "End the repeat" })).toBeTruthy()
    fireEvent.click(within(choices).getByRole("button", { name: "Go ahead anyway" }))
    await waitFor(() => expect(calls.patch).toHaveBeenCalledWith("/api/calendar/series/ser_practice", { orders: [{ do: "set_aside", order: "ord_2" }] }))
    expect(calls.getTodoSchedule).not.toHaveBeenCalled()
  })

  it("opens the repeat with the delete question asked, to end it", async () => {
    calls.getSeries.mockResolvedValue({ owner: "@operator", series: [series({ board: "ops", orders: orders([held]) })] })
    list()
    fireEvent.click(screen.getByRole("button", { name: /^Practice/ }))
    fireEvent.click(await screen.findByRole("button", { name: "End the repeat" }))
    expect(await screen.findByRole("group", { name: "Delete this repeating Todo" })).toBeTruthy()
    expect(screen.queryByTestId("risk-detail")).toBeNull()
  })

  it("gives one who may only read the same words, and no choice", async () => {
    calls.member.mockReturnValue(viewer())
    show(<AtRiskList data={calendarFixture({ atRisk: [{ kind: "held", todoId: "TSK-9", title: "Pay", board: "ops", earlier: CANCELLED }] })} series={[]} owner="user:mia1" sheet={false} />)
    expect(rows()).toEqual(["Pay TSK-9Waiting for a choice. TSK-7 Write was cancelled"])
    fireEvent.click(screen.getByRole("button", { name: /^Pay/ }))
    expect(await screen.findByText("“Write” was cancelled, so this is waiting for a choice.")).toBeTruthy()
    expect(screen.queryByTestId("order-held")).toBeNull()
  })
})

describe("what a run left at risk", () => {
  it("names the earlier one by the id it is told, and only null as one the reader can't open", () => {
    const item = { kind: "out_of_order", todoId: "TSK-2", title: null, blockId: "wb_1" } as const
    expect(leftText({ ...item, earlier: "TSK-1" }, "UTC")).toBe("Out of order · TSK-2 comes after TSK-1")
    expect(leftText({ ...item, earlier: null }, "UTC")).toBe("Out of order · TSK-2 comes after a Todo you can't open")
  })
})

describe("a Todo with no time because of an order", () => {
  it("says what it waits for, with the way to each the reader may open", () => {
    const waiting: UnscheduledWire = { todoId: "TSK-8", title: "Send", dueAt: null, estimateKind: "confirmed", remainingMin: 30, reason: "waiting_for_order", waitsFor: [WRITE, WARM, null] }
    show(<UnscheduledList items={[waiting]} owner={undefined} sheet={false} />)
    expect(screen.getByText("30m · Waiting for TSK-7 Write, Warm-up and a Todo you can't open")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open TSK-7 Write" }).getAttribute("href")).toBe("/todos/TSK-7")
    expect(screen.getByRole("button", { name: "Open the repeat Warm-up" })).toBeTruthy()
    expect(screen.getAllByRole("link")).toHaveLength(1)
  })
})

describe("the quick fix that sets orders aside", () => {
  const fix = { kind: "set_aside_order", orderIds: ["ord_1", "link:at:2026-03-01T00:00:00.000Z"], state: "on_track", shortfallMin: 0 }
  const fixes = () => calls.getDeadlineFixes.mockResolvedValue({ todoId: "TSK-8", deadlineState: "will_miss", riskReason: null, shortfallMin: 30, fixes: [fix], version: 4 })
  const link: AfterOrderWire = { id: "link:at:2026-03-01T00:00:00.000Z", kind: "blocked_by", state: "counts", earlier: null }

  it("names every earlier one, and says before it is pressed that a repeat's order goes for every day", async () => {
    fixes()
    calls.applyDeadlineFix.mockResolvedValue({ todoId: "TSK-8", deadlineState: "on_track", fixes: [] })
    calls.getTodoSchedule.mockResolvedValue(schedule({ orders: orders([{ ...after, from: "series" }, link]) }))
    show(<QuickFixes todoId="TSK-8" />)
    const button = await screen.findByRole("button", { name: /Set aside the orders after TSK-7 Write and a Todo you can't open/ })
    expect(button.textContent).toContain("For every day of the repeat · Fits it all")
    fireEvent.click(button)
    await waitFor(() => expect(calls.applyDeadlineFix).toHaveBeenCalledWith("TSK-8", fix))
  })

  it("is not pressed before what it names has been read", async () => {
    fixes()
    calls.getTodoSchedule.mockReturnValue(new Promise(() => {}))
    show(<QuickFixes todoId="TSK-8" />)
    expect((await screen.findByRole("button", { name: /Set aside what keeps it waiting/ })).hasAttribute("disabled")).toBe(true)
  })

  it("is not offered to who may not change the order", async () => {
    fixes()
    show(<QuickFixes todoId="TSK-8" mayOrder={false} />)
    await waitFor(() => expect(calls.getDeadlineFixes).toHaveBeenCalled())
    expect(screen.queryByRole("button", { name: /Set aside/ })).toBeNull()
  })
})

describe("the notice after a move", () => {
  const seen: AppNotice[] = []
  const dismiss = vi.fn()
  const moved = (patch: Partial<Moved> = {}): Moved =>
    ({ owner: undefined, todoId: "TSK-8", blockId: "wb_2", title: "Send", day: "2026-03-06", changeId: "chg_1", mayUndo: () => true, ...patch })
  const inOrder = calendarFixture({ blocks: [block()] })
  const broken = calendarFixture({ blocks: [block({ outOfOrder: true })], atRisk: [{ kind: "out_of_order", todoId: "TSK-8", title: "Send", blockId: "wb_2", earlier: WRITE }] })

  beforeEach(() => {
    seen.length = 0
    registerNoticeSink((notice) => seen.push(notice), dismiss)
    calls.getCalendar.mockResolvedValue(inOrder)
  })

  it("says when it is out of order, and takes the move back by the change it was", async () => {
    calls.getCalendar.mockResolvedValue(broken)
    calls.undoChange.mockResolvedValue({})
    await tellMoved(client(), moved())
    expect(seen).toEqual([expect.objectContaining({ level: "warning", title: "Out of order: Send", description: "TSK-8 Send comes after TSK-7 Write" })])
    expect(seen[0]!.action!.label).toBe("Undo")
    seen[0]!.action!.run()
    await waitFor(() => expect(calls.undoChange).toHaveBeenCalledWith("chg_1"))
  })

  it("offers the way back where the order still holds, as when the earlier one moved along", async () => {
    await tellMoved(client(), moved())
    expect(seen).toEqual([expect.objectContaining({ level: "success", title: "Moved: Send" })])
  })

  it("says nothing of a Todo with no order", async () => {
    calls.getTodoSchedule.mockResolvedValue(schedule({ orders: orders([]) }))
    await tellMoved(client(), moved())
    expect(seen).toEqual([])
    expect(dismiss).toHaveBeenCalledWith("calendar-move")
  })

  it("tells only the last of two moves, though the first is read after it", async () => {
    let first!: (value: unknown) => void
    calls.getCalendar.mockReturnValueOnce(new Promise((resolve) => { first = resolve }))
    const one = tellMoved(client(), moved({ title: "First" }))
    await tellMoved(client(), moved({ title: "Second", changeId: "chg_2" }))
    first(inOrder)
    await one
    expect(seen.map((notice) => notice.title)).toEqual(["Moved: Second"])
  })

  it("says why an undo was refused", async () => {
    calls.undoChange.mockRejectedValue(new ApiError(409, "What it changed has moved on since", "calendar_change_superseded"))
    await tellMoved(client(), moved())
    seen[0]!.action!.run()
    await waitFor(() => expect(seen[1]).toEqual(expect.objectContaining({ level: "error", title: "Couldn't undo: Send", description: "What it changed has moved on since" })))
  })

  it("offers no way back to who may not change the Todo", async () => {
    await tellMoved(client(), moved({ mayUndo: () => false }))
    expect(seen[0]!.action).toBeUndefined()
  })
})

describe("a drop", () => {
  const seen: AppNotice[] = []
  const spec = { kind: "move" as const, id: "wb_2", todoId: "TSK-8", title: "Send", length: 30, grab: 0 }
  const dropper = () => {
    const queries = client()
    return renderHook(() => useDrop(undefined, "UTC"), { wrapper: ({ children }) => <QueryClientProvider client={queries}>{children}</QueryClientProvider> }).result
  }

  beforeEach(() => {
    seen.length = 0
    registerNoticeSink((notice) => seen.push(notice))
    calls.getCalendar.mockResolvedValue(calendarFixture({ blocks: [block()] }))
  })

  it("that moves an ordered block offers the way back", async () => {
    calls.patchBlock.mockResolvedValue({ changeId: "chg_1" })
    dropper().current.drop(spec, { day: "2026-03-06", minute: 600, length: 30 })
    await waitFor(() => expect(seen.map((notice) => notice.action?.label)).toEqual(["Undo"]))
  })

  it("that is refused says why, and nothing of a move", async () => {
    calls.patchBlock.mockRejectedValue(new ApiError(409, "That time has passed", "calendar_invalid"))
    const result = dropper()
    result.current.drop(spec, { day: "2026-03-06", minute: 600, length: 30 })
    await waitFor(() => expect(result.current.error).toBe("That time has passed"))
    expect(seen).toEqual([])
    expect(calls.getCalendar).not.toHaveBeenCalled()
  })
})

describe("a Todo dropped with the one it must come after", () => {
  const dropped = series({ fixedTime: "12:00", occurrences: [{ seriesId: "ser_practice", periodStart: "2026-03-06", todoId: "TSK-20", dueAt: "2026-03-07T00:00:00.000Z", outcome: "skipped", closedAt: "2026-03-06T08:00:00.000Z", status: "cancelled", skippedFor: WRITE }] })
  const data = calendarFixture()

  it("is on its day, faded, and says what it was skipped for", () => {
    const entries = anyTimeOf(dayModel(data, "2026-03-06", "UTC", "2026-03-06"), data, [dropped])
    expect(entries).toEqual([expect.objectContaining({ kind: "todo", title: "Practice", dropped: true, said: "Skipped because TSK-7 Write was skipped" })])
    const cell = monthCells(data, monthGrid("2026-03-06"), { zone: "UTC", today: "2026-03-06", series: [dropped] }).find((one) => one.day === "2026-03-06")!
    expect(cell.lines).toEqual([expect.objectContaining({ tone: "skipped", label: "Practice, Skipped because TSK-7 Write was skipped" })])
  })

  it("says it on a block that is left, and never names one the reader can't open", () => {
    const left = calendarFixture({ blocks: [block({ todoId: "TSK-20" })] })
    const text = cardText({ kind: "block", key: "wb_2", start: 780, end: 810, block: left.blocks[0]! }, left, { repeat: { skipped: true, stack: "", skippedFor: null } })
    expect(text.sub).toContain("Skipped because a Todo you can't open was skipped")
    expect(anyTimeOf(dayModel(left, "2026-03-06", "UTC", "2026-03-06"), left, [dropped])).toEqual([])
  })
})
