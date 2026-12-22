import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { isValidElement } from "react"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SeriesWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi, useCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture } from "./fixtures"
import { seriesFixture } from "./series-fixtures"
import { seriesForm, seriesInput } from "../series/series-form"
import { seriesWarning } from "../series/series-text"
import { SubTasksSection } from "../../todos/task-page/subtasks"
import { useRepeatingSubTodos } from "../../todos/task-page/repeating-subtodos"
import { OPERATOR_CAPABILITIES } from "@/lib/todo-capabilities"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"

/** A repeating Todo that makes its occurrences as sub-Todos of one Todo (calendar G10.2): its editor field, and a Todo's page. */

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getSeries: vi.fn(), createSeries: vi.fn(), patchSeries: vi.fn(), deleteSeries: vi.fn(), skipOccurrence: vi.fn(),
}))
const todos = vi.hoisted(() => ({ getWorkItem: vi.fn(), listWorkItems: vi.fn(), searchWorkItems: vi.fn(), getFeatures: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, ...todos } }
})
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), getCalendarSchedules: async () => [] }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => null }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "ops" }, { value: "home", label: "home" }] }))

const TODAY = "2026-03-06"
const row = (patch: Record<string, unknown> = {}) => ({ id: "TSK-5", title: "Q1 reporting", status: "executing", department: "home", depth: 0, ...patch })

let client: QueryClient

function mount(view: React.ReactNode, series: SeriesWire[]) {
  calls.getCalendar.mockResolvedValue(calendarFixture({}))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rendered = render(<QueryClientProvider client={client}><MemoryRouter>{view}</MemoryRouter></QueryClientProvider>)
  // The sidebar's lists are rows that open in place.
  if (isValidElement(view) && view.type === SidebarDay) void openLists()
  return rendered
}

async function openLists() {
  for (const name of [/^At risk/, /^Repeating/]) fireEvent.click(await screen.findByRole("button", { name, expanded: false }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  todos.getWorkItem.mockImplementation(async (id: string) => ({ workItem: row({ id, title: id === "TSK-5" ? "Q1 reporting" : "Another" }) }))
  todos.listWorkItems.mockResolvedValue({ workItems: [row(), row({ id: "TSK-9", title: "Launch", department: "ops" }), row({ id: "TSK-8", title: "Deep", depth: 3 })] })
  todos.searchWorkItems.mockResolvedValue({ workItems: [] })
  todos.getFeatures.mockResolvedValue({ calendarEnabled: true })
})

describe("what the form sends", () => {
  const filled = (extra: Record<string, unknown> = {}) => ({ ...seriesForm(undefined, TODAY, "ops"), title: "Weekly report", days: ["fri" as const], ...extra })

  it("sends the board of a repeat that has no parent, and nothing of a parent it never had", () => {
    const input = seriesInput(filled())
    expect(input).toMatchObject({ board: "ops" })
    expect(input).not.toHaveProperty("parentId")
  })

  it("sends the parent and not the board for one under a Todo, which sets the board", () => {
    const input = seriesInput(filled({ parentId: "TSK-5", board: "home" }))
    expect(input).toMatchObject({ parentId: "TSK-5" })
    expect(input).not.toHaveProperty("board")
  })

  it("says so when a parent is taken off, and keeps the board it was on", () => {
    const form = seriesForm(seriesFixture({ parentId: "TSK-5", board: "home" }), TODAY, "")
    expect(form).toMatchObject({ parentId: "TSK-5", parentWas: true, board: "home" })
    expect(seriesInput({ ...form, parentId: "" })).toMatchObject({ board: "home", parentId: null })
    expect(seriesInput(form)).toMatchObject({ parentId: "TSK-5" })
  })

  it("needs a board only while it has no parent", () => {
    expect(seriesInput(filled({ board: "" }))).toBe("Choose a board")
    expect(seriesInput(filled({ board: "", parentId: "TSK-5" }))).not.toBe("Choose a board")
  })
})

describe("the editor's Sub-Todo of field", () => {
  const editor = async () => within(await screen.findByRole("dialog", { name: /repeating Todo/ }))

  it("is opened from a Todo's page with that Todo filled in and its board shown, and makes the repeat under it", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture({ parentId: "TSK-5", board: "home" }) })
    setCalendarUi({ newSeriesUnder: { id: "TSK-5", title: "Q1 reporting", board: "home" } })
    mount(<DesktopCalendar withLists={false} />, [])
    const dialog = await editor()
    expect(await screen.findByRole("dialog", { name: "New repeating Todo" })).toBeTruthy()
    expect(dialog.getByRole("button", { name: "Sub-Todo of TSK-5 Q1 reporting" })).toBeTruthy()
    // The board is its parent's, and not for the form to change.
    expect(dialog.getByTestId("rail-schedule-board").textContent).toBe("Board (its parent's)home")
    expect(dialog.queryByRole("button", { name: /^Board/ })).toBeNull()
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Weekly report" } })
    fireEvent.click(dialog.getByRole("button", { name: /^Repeats/ }))
    fireEvent.click(dialog.getByRole("button", { name: "Fri" }))
    // The editor's Save waits for the open picker to be closed.
    fireEvent.pointerDown(document.body)
    fireEvent.click(dialog.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    const sent = calls.createSeries.mock.calls[0]![1]
    expect(sent).toMatchObject({ parentId: "TSK-5", template: { title: "Weekly report" } })
    expect(sent).not.toHaveProperty("board")
    // Spent: the editor is not opened again by the next visit to the calendar.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("is opened once from a Todo, and not again when the calendar is entered again", async () => {
    setCalendarUi({ newSeriesUnder: { id: "TSK-5", title: "Q1 reporting", board: "home" } })
    const first = mount(<DesktopCalendar withLists={false} />, [])
    const dialog = await editor()
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    first.unmount()
    mount(<DesktopCalendar withLists={false} />, [])
    await screen.findByRole("button", { name: "Today" })
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("chooses a parent with the Todo search, and a Todo too deep or closed cannot be chosen", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    mount(<SidebarDay />, [])
    fireEvent.click(await within(await screen.findByRole("region", { name: "Repeating" })).findByRole("button", { name: "New repeating Todo" }))
    const dialog = await editor()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    expect(dialog.getByRole("button", { name: "Sub-Todo of: none" })).toBeTruthy()
    await user.click(dialog.getByRole("button", { name: "Sub-Todo of: none" }))
    const deep = await screen.findByTestId("parent-result-TSK-8")
    expect(deep.getAttribute("aria-disabled")).toBe("true")
    await user.click(await screen.findByTestId("parent-result-TSK-9"))
    expect(await dialog.findByRole("button", { name: "Sub-Todo of TSK-9 Launch" })).toBeTruthy()
    fireEvent.change(dialog.getByLabelText("Title"), { target: { value: "Weekly report" } })
    fireEvent.click(dialog.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledTimes(1))
    expect(calls.createSeries.mock.calls[0]![1]).toMatchObject({ parentId: "TSK-9" })
    expect(calls.createSeries.mock.calls[0]![1]).not.toHaveProperty("board")
  })

  it("says in the picker which Todos are the repeat's own, which it cannot be under", async () => {
    todos.listWorkItems.mockResolvedValue({ workItems: [row({ id: "TSK-11", title: "Made by it" }), row({ id: "TSK-9", title: "Launch" })] })
    mount(<SidebarDay />, [seriesFixture()])
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating/ }))
    const dialog = await editor()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(await dialog.findByRole("button", { name: "Sub-Todo of: none" }))
    expect(within(await screen.findByTestId("parent-result-TSK-11")).getByText("sub-Todo")).toBeTruthy()
    expect(within(await screen.findByTestId("parent-result-TSK-9")).queryByText("sub-Todo")).toBeNull()
  })

  it("shows the parent of one that has it, and takes it off, which keeps the board", async () => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    mount(<SidebarDay />, [seriesFixture({ parentId: "TSK-5", board: "home" })])
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating/ }))
    const dialog = await editor()
    expect(await dialog.findByRole("button", { name: "Sub-Todo of TSK-5 Q1 reporting" })).toBeTruthy()
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(dialog.getByRole("button", { name: "Sub-Todo of TSK-5 Q1 reporting" }))
    await user.click(await screen.findByTestId("parent-detach"))
    expect(await dialog.findByRole("button", { name: "Sub-Todo of: none" })).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    expect(calls.patchSeries.mock.calls[0]![1]).toMatchObject({ board: "home", parentId: null })
  })
})

describe("a repeat that has stopped for its parent", () => {
  it("says why, in words", () => {
    const stopped = (code: "parent_closed" | "parent_unreadable" | "parent_too_deep") => seriesWarning(seriesFixture({ problem: { code, message: "x" } }))
    expect(stopped("parent_closed")).toBe("Paused: its parent Todo is closed, so it makes nothing")
    expect(stopped("parent_unreadable")).toMatch(/^Paused: its parent Todo can no longer be read/)
    expect(stopped("parent_too_deep")).toMatch(/^Paused: its parent Todo is now too deep/)
  })
})

describe("a Todo's sub-Todos", () => {
  let where = ""
  let ui: ReturnType<typeof useCalendarUi>
  function Page({ depth = 0, children = [], capabilities = OPERATOR_CAPABILITIES }: { depth?: number; children?: unknown[]; capabilities?: typeof OPERATOR_CAPABILITIES }) {
    const repeating = useRepeatingSubTodos({ id: "TSK-5", title: "Q1 reporting", department: "home" })
    const location = useLocation()
    where = location.pathname
    ui = useCalendarUi()
    return (
      <TodoCapabilitiesProvider value={capabilities}>
        <SubTasksSection
          node={{ id: "TSK-5", title: "Q1 reporting", status: "executing", children } as never} parentDepth={depth} employees={[]} byName={new Map()} mobile={false}
          onOpenChild={vi.fn()} onChildStatus={vi.fn()} onChildAssign={vi.fn()} onAddSubTask={vi.fn()} onViewBoard={vi.fn()} repeating={repeating}
        />
      </TodoCapabilitiesProvider>
    )
  }
  const page = (series: SeriesWire[], depth = 0, rest: { children?: unknown[]; capabilities?: typeof OPERATOR_CAPABILITIES } = {}) => {
    calls.getSeries.mockResolvedValue({ owner: "@operator", series })
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter><Page depth={depth} {...rest} /></MemoryRouter></QueryClientProvider>)
  }
  const child = { id: "TSK-6", title: "A sub-task", status: "backlog", children: [] }
  const VIEWER = { ...OPERATOR_CAPABILITIES, create: false, edit: false }

  it("lists each repeat once with its rule, linking to it", async () => {
    page([seriesFixture({ id: "ser_7", parentId: "TSK-5", template: { title: "Weekly report" }, rule: { freq: "weekly", interval: 1, days: ["fri"] } })])
    const link = await screen.findByTestId("subtask-repeat-ser_7")
    expect(within(link).getByText("Weekly report")).toBeTruthy()
    expect(within(link).getByText(/Every Fri/)).toBeTruthy()
    expect(calls.getSeries).toHaveBeenCalledWith(undefined, "TSK-5")
    fireEvent.click(link)
    expect(ui).toMatchObject({ owner: undefined, focusSeries: "ser_7" })
    expect(where).toBe("/calendar")
  })

  it("offers Add a repeating sub-Todo, which opens the calendar's editor with this Todo filled in", async () => {
    page([])
    fireEvent.click(await screen.findByRole("button", { name: "Add a repeating sub-Todo" }))
    expect(ui.newSeriesUnder).toEqual({ id: "TSK-5", title: "Q1 reporting", board: "home" })
    expect(where).toBe("/calendar")
  })

  it("is left out with the calendar off, and with no room for another level", async () => {
    todos.getFeatures.mockResolvedValue({ calendarEnabled: false })
    page([])
    await screen.findByTestId("subtask-add")
    expect(screen.queryByRole("button", { name: "Add a repeating sub-Todo" })).toBeNull()
    expect(calls.getSeries).not.toHaveBeenCalled()
  })

  it("offers none at the deepest level, even over sub-tasks it has", async () => {
    page([], 3, { children: [child] })
    await screen.findByTestId("task-subtasks")
    await waitFor(() => expect(calls.getSeries).toHaveBeenCalled())
    expect(screen.queryByRole("button", { name: "Add a repeating sub-Todo" })).toBeNull()
  })

  it("offers none to someone who may not add Todos, and still lists the repeats it has", async () => {
    page([seriesFixture({ id: "ser_7", parentId: "TSK-5", template: { title: "Weekly report" } })], 0, { capabilities: VIEWER })
    expect(await screen.findByTestId("subtask-repeat-ser_7")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Add a repeating sub-Todo" })).toBeNull()
  })

  it("is there for a Todo whose repeat has made none yet, and so has no sub-tasks to list", async () => {
    page([seriesFixture({ id: "ser_8", parentId: "TSK-5", template: { title: "Not yet" }, occurrences: [] })], 0, { capabilities: VIEWER })
    expect(await screen.findByTestId("subtask-repeat-ser_8")).toBeTruthy()
    expect(screen.getByTestId("task-subtasks")).toBeTruthy()
  })
})
