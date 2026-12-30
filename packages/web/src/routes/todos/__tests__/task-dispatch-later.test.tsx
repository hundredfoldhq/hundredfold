import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemDetailWire, type WorkItemFullWire } from "@/lib/api"
import TaskPage from "../task-page/task-page"
import { clearComposerFocusRequests } from "../task-page/composer-focus"
import "@/test/preload-dialogs"

/* Dispatch later on the Todo page: the rail's "Dispatch later…" row opens the shared date-time picker, a pick POSTs
 * `{at}`, and an armed Todo shows "Dispatches <time>" with Change and Cancel and a "Dispatch now" in place of Dispatch. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const { tree } = vi.hoisted(() => ({ tree: { dispatch: { allowed: true } as unknown } }))
vi.mock("@/lib/session-tree-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-tree-api")>()
  return {
    ...actual,
    getWorkItemSessionTree: () => Promise.resolve({
      roots: [], detached: [], dispatch: tree.dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 },
    }),
  }
})

const getWorkItem = vi.fn()
const scheduleDispatch = vi.fn()
const dispatchTodo = vi.fn()
const updateWorkItem = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: vi.fn().mockResolvedValue({ tree: { root: { children: [] }, totals: {}, spendUsd: 0 } }),
      scheduleDispatch: (...args: unknown[]) => scheduleDispatch(...args),
      dispatchTodo: (...args: unknown[]) => dispatchTodo(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      listWorkItemSessions: vi.fn().mockResolvedValue([]),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [], hierarchy: { root: null, sorted: [], warnings: [] } }),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
    },
  }
})

function full(overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id: "TSK-12", version: 3, title: "Item", body: null, status: "backlog", department: "platform",
    assignee: null, priority: 2, rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null, ...overrides,
  }
}
const detailOf = (item: WorkItemFullWire, scheduledDispatch?: { at: string; by: string }): WorkItemDetailWire => ({ workItem: item, spendUsd: 0, events: [], ...(scheduledDispatch ? { scheduledDispatch } : {}) })

function renderTask() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={["/todos/TSK-12"]}>
        <Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => { vi.useRealTimers() })

beforeEach(() => {
  clearComposerFocusRequests()
  vi.clearAllMocks()
  tree.dispatch = { allowed: true }
})

describe("Dispatch later", () => {
  it("opens the picker with the presets and posts the chosen instant", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-12", at: "x" })
    renderTask()
    expect(await screen.findByTestId("rail-dispatch")).toBeTruthy()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    expect(await screen.findByTestId("picker-dispatchLater")).toBeTruthy()
    expect(screen.getByTestId("dispatch-time")).toBeTruthy()
    fireEvent.click(screen.getByTestId("dispatch-preset-tomorrow"))
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
    const [id, at] = scheduleDispatch.mock.calls[0]
    expect(id).toBe("TSK-12")
    const when = new Date(at as string)
    expect([when.getHours(), when.getMinutes()]).toEqual([9, 0])
    expect(when.getTime()).toBeGreaterThan(Date.now())
  })

  it("arms the next 01:00 from the 1am preset, one click, on the rail's Dispatch later picker", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-12", at: "x" })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    const preset = await screen.findByTestId("dispatch-preset-1am")
    // Says which night it means, e.g. "Thu 17 Dec, 01:00".
    expect(preset.textContent).toMatch(/^1am(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2}, 01:00$/)
    fireEvent.click(preset)
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
    const [id, at] = scheduleDispatch.mock.calls[0]
    expect(id).toBe("TSK-12")
    const when = new Date(at as string)
    expect([when.getHours(), when.getMinutes()]).toEqual([1, 0])
    expect(when.getTime()).toBeGreaterThan(Date.now())
    expect(when.getTime()).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000 + 3_600_000)
  })

  it("keeps the date-only Start and Due pickers free of the 1am preset", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-start"))
    expect(await screen.findByTestId("start-picker")).toBeTruthy()
    expect(screen.queryByTestId("start-preset-1am")).toBeNull()
    expect(screen.queryByTestId("dispatch-preset-1am")).toBeNull()
  })

  it("names the pickers that hold a calendar or a time field dialogs, and the option lists menus", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    // A menu may hold only items: the pickers with days and a time field are dialogs; status and priority stay menus.
    for (const [row, picker, role] of [["rail-dispatchLater", "picker-dispatchLater", "dialog"], ["rail-start", "picker-start", "dialog"], ["rail-due", "picker-due", "dialog"], ["rail-priority", "picker-priority", "menu"], ["rail-status", "picker-status", "menu"]] as const) {
      fireEvent.click(await screen.findByTestId(row))
      expect((await screen.findByTestId(picker)).getAttribute("role")).toBe(role)
      fireEvent.keyDown(document, { key: "Escape" })
      await waitFor(() => expect(screen.queryByTestId(picker)).toBeNull())
    }
  })

  it("is offered on a backlog Todo only", async () => {
    getWorkItem.mockResolvedValue(detailOf(full({ status: "blocked" })))
    renderTask()
    expect(await screen.findByTestId("rail-dispatch")).toBeTruthy()
    expect(screen.queryByTestId("rail-dispatchLater")).toBeNull()
  })

  it("says what the gateway refused with", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    scheduleDispatch.mockRejectedValue(new ApiError(400, "Start date cannot be after the due date."))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    fireEvent.click(await screen.findByTestId("dispatch-preset-hour"))
    expect((await screen.findByText(/cannot be after the due date/i))).toBeTruthy()
  })

  it("shows an armed Todo's time with Change and Cancel, and Dispatch now", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    updateWorkItem.mockResolvedValue({ workItem: full({ version: 4 }), replayed: false })
    dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", sessionId: "s", status: "running", reused: false })
    renderTask()
    const row = await screen.findByTestId("rail-scheduled-dispatch")
    expect(row.textContent).toMatch(/^Dispatches /)
    expect(screen.getByTestId("rail-dispatch").textContent).toBe("Dispatch now")
    expect(screen.queryByTestId("rail-dispatchLater")).toBeNull()

    const change = screen.getByTestId("rail-scheduled-dispatch-change")
    expect(change.getAttribute("aria-haspopup")).toBe("dialog")
    fireEvent.click(change)
    expect(await screen.findByTestId("picker-dispatchLater")).toBeTruthy()
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("picker-dispatchLater")).toBeNull())
    // Dispatch later is not drawn while armed, so closing hands focus back to Change, which opened it.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rail-scheduled-dispatch-change")))

    fireEvent.click(screen.getByTestId("rail-scheduled-dispatch-cancel"))
    // Cancelling clears the start date it set (which disarms it), or the Todo would stay held until that date.
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ patch: { startAt: null } })))
    fireEvent.click(screen.getByTestId("rail-dispatch"))
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-12"))
  })

  it("still offers Dispatch later on a backlog Todo held by an earlier start date that is not armed", async () => {
    const startAt = new Date(Date.now() + 3 * 86_400_000).toISOString()
    tree.dispatch = { allowed: false, code: "TODO_START_DATE_AHEAD", reason: "held" }
    getWorkItem.mockResolvedValue(detailOf(full({ startAt })))
    renderTask()
    expect(await screen.findByTestId("rail-dispatchLater")).toBeTruthy()
    expect(screen.queryByTestId("rail-scheduled-dispatch")).toBeNull()
  })

  it("does not offer Dispatch later when something else holds the Todo", async () => {
    tree.dispatch = { allowed: false, code: "TODO_HAS_LIVE_HOLDER", reason: "held" }
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    await screen.findByTestId("rail-dispatch").catch(() => null)
    await waitFor(() => expect(getWorkItem).toHaveBeenCalled())
    expect(screen.queryByTestId("rail-dispatchLater")).toBeNull()
  })

  it("says the dispatch was cancelled only once the write went through", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    let settle!: (result: unknown) => void
    updateWorkItem.mockReturnValue(new Promise((resolve) => { settle = resolve }))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-scheduled-dispatch-cancel"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalled())
    expect(screen.queryByText("Scheduled dispatch cancelled")).toBeNull()
    settle({ workItem: full({ version: 4 }), replayed: false })
    expect(await screen.findByText("Scheduled dispatch cancelled")).toBeTruthy()
  })

  it("shows no armed row on a Todo that has left the backlog but still carries the field", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ status: "blocked", startAt: at }), { at, by: "operator" }))
    renderTask()
    const dispatch = await screen.findByTestId("rail-dispatch")
    expect(dispatch.textContent).toBe("Dispatch")
    expect(screen.queryByTestId("rail-scheduled-dispatch")).toBeNull()
    expect(screen.queryByTestId("rail-dispatchLater")).toBeNull()
  })

  it("does not show the start-date hold line for an armed Todo", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString()
    tree.dispatch = { allowed: false, code: "TODO_START_DATE_AHEAD", reason: "held" }
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "session:abc" }))
    renderTask()
    const row = await screen.findByTestId("rail-scheduled-dispatch")
    expect(row.textContent).toMatch(/set by an agent/)
    expect(screen.queryByTestId("rail-dispatch-held")).toBeNull()
  })

  it("opens the dispatch picker from the Start date row of an armed Todo, and a picked day keeps the armed time of day", async () => {
    const armed = new Date(Date.now() + 3 * 86_400_000)
    armed.setHours(15, 45, 0, 0)
    const at = armed.toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-12", at: "x" })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-start"))
    // Not the date-only picker: that one commits midnight, UTC, and would pull the dispatch hours early.
    expect(await screen.findByTestId("dispatch-picker")).toBeTruthy()
    expect(screen.queryByTestId("start-picker")).toBeNull()
    expect((screen.getByTestId("dispatch-time") as HTMLInputElement).value).toBe("15:45")
    const sameMonth = new Date(armed.getFullYear(), armed.getMonth(), armed.getDate() + 1).getMonth() === armed.getMonth()
    const day = sameMonth ? armed.getDate() + 1 : armed.getDate() - 1
    fireEvent.click(screen.getByTestId(`dispatch-day-${day}`))
    fireEvent.click(screen.getByTestId("dispatch-confirm"))
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
    const when = new Date(scheduleDispatch.mock.calls[0][1] as string)
    expect([when.getDate(), when.getHours(), when.getMinutes()]).toEqual([day, 15, 45])
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("keeps the date-only Start date picker for a Todo that is not armed", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-start"))
    expect(await screen.findByTestId("start-picker")).toBeTruthy()
    expect(screen.queryByTestId("dispatch-picker")).toBeNull()
  })

  /** The picker sat open past the minute it named: only the clock moves (timers stay real), between the typing and the confirm. */
  const pickPastTimeAndConfirm = async (confirmId: string, day?: number) => {
    if (day !== undefined) fireEvent.click(screen.getByTestId(`dispatch-day-${day}`))
    fireEvent.change(screen.getByTestId("dispatch-time"), { target: { value: "11:00" } })
    expect((screen.getByTestId(confirmId) as HTMLButtonElement).disabled).toBe(false)
    vi.setSystemTime(new Date(2026, 11, 9, 11, 0, 30))
    fireEvent.click(screen.getByTestId(confirmId))
    expect((await screen.findByRole("alert")).textContent).toBe("That time has passed.")
    expect(scheduleDispatch).not.toHaveBeenCalled()
  }

  it("Dispatch later refuses, at confirm, a time that passed while the picker was open", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 9, 10, 58) })
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    await screen.findByTestId("dispatch-picker")
    await pickPastTimeAndConfirm("dispatch-confirm")
  })

  it("Change on an armed Todo refuses, at confirm, a time that passed while the picker was open", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 9, 10, 58) })
    const at = new Date(2026, 11, 12, 15, 45).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-scheduled-dispatch-change"))
    await screen.findByTestId("dispatch-picker")
    await pickPastTimeAndConfirm("dispatch-confirm", 9)
  })

  it("the Start date row of an armed Todo refuses it the same way", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 9, 10, 58) })
    const at = new Date(2026, 11, 12, 15, 45).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-start"))
    await screen.findByTestId("dispatch-picker")
    await pickPastTimeAndConfirm("dispatch-confirm", 9)
  })

  it("clearing the Start date of an armed Todo clears it with the one write that disarms it", async () => {
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString()
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: at }), { at, by: "operator" }))
    updateWorkItem.mockResolvedValue({ workItem: full({ version: 4 }), replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-start"))
    fireEvent.click(await screen.findByTestId("dispatch-clear"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ patch: { startAt: null } })))
    expect(scheduleDispatch).not.toHaveBeenCalled()
    expect(await screen.findByText("Scheduled dispatch cancelled")).toBeTruthy()
  })

  it("offers no clear row from Dispatch later itself (Cancel is the rail's)", async () => {
    getWorkItem.mockResolvedValue(detailOf(full()))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    await screen.findByTestId("dispatch-picker")
    expect(screen.queryByTestId("dispatch-clear")).toBeNull()
  })
})

describe("whole days", () => {
  const later = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

  it("shows a dispatch armed on one as the day alone, and opens the dispatch picker from its Start row", async () => {
    const day = later(40)
    getWorkItem.mockResolvedValue(detailOf(full({ startAt: `${day}T00:00:00.000Z`, startDateOnly: true }), { at: day, by: "operator" }))
    renderTask()
    const line = await screen.findByTestId("rail-scheduled-dispatch")
    expect(line.textContent).toMatch(/Dispatches \w{3} \d{1,2}(, \d{4})?(Change|$)/)
    expect(line.textContent).not.toContain(":")
    fireEvent.click(screen.getByTestId("rail-start"))
    expect(await screen.findByTestId("dispatch-time")).toBeTruthy()
    expect(screen.getByTestId(`dispatch-day-${Number(day.slice(8))}`).getAttribute("aria-pressed")).toBe("true")
  })

  it("lets a dispatch be set at a time on the day of a whole-day deadline", async () => {
    // Tomorrow, stored as a bare date is: at 00:00 UTC, which 09:00 that day is after in most zones.
    const tomorrow = new Date(Date.now() + 86_400_000)
    const day = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`
    getWorkItem.mockResolvedValue(detailOf(full({ dueAt: `${day}T00:00:00.000Z`, dueDateOnly: true })))
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-12", at: "x" })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-dispatchLater"))
    fireEvent.click(await screen.findByTestId("dispatch-preset-tomorrow"))
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
  })
})
