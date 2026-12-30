import { latestNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemDetailWire, type WorkItemFullWire, type WorkItemTreeNodeWire } from "@/lib/api"
import TaskPage from "../task-page/task-page"
import { clearComposerFocusRequests } from "../task-page/composer-focus"
import { CascadeCloseHost } from "../cascade-close-host"
import "@/test/preload-dialogs"
import { answerCascadeClose } from "@/test/cascade-close"

/* Todos v2 slice 6 — the property pickers (design-doc §7.3, polish laws 1–3,
 * 20): ONE legality truth (legalTargets) in the status picker — illegal edges
 * ABSENT, gated targets disabled at 50% with the inline reason and a quiet
 * omission footnote; NSMenu superimposition (the current value's row sits over
 * the anchor); optimistic commits that snap back with the gateway's words. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const setWorkItemStatus = vi.fn()
const updateWorkItem = vi.fn()
const assignWorkItem = vi.fn()
const changeWorkItemLabels = vi.fn()
const listLabels = vi.fn()
const createLabel = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
      changeWorkItemLabels: (...args: unknown[]) => changeWorkItemLabels(...args),
      createLabel: (...args: unknown[]) => createLabel(...args),
      listLabels: (...args: unknown[]) => listLabels(...args),
      listWorkItemSessions: vi.fn().mockResolvedValue([]),
      getDepartments: vi.fn().mockResolvedValue({
        departments: [
          { slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 },
          { slug: "marketing", prefix: "MKT", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 2 },
        ],
      }),
      getOrg: vi.fn().mockResolvedValue({
        departments: ["platform"],
        employees: [
          { name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" },
          { name: "scout", displayName: "Scout", department: "marketing", rank: "employee", engine: "codex", model: "m", persona: "p" },
        ],
        hierarchy: { root: null, sorted: [], warnings: [] },
      }),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
    },
  }
})

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id, version: 3, title: `Item ${id}`, body: null, status: "executing", department: "platform",
    assignee: null, priority: 2, rank: null, source: "human", sourceRef: null,
    rounds: 1, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0,
    dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z",
    closedAt: null, ...overrides,
  }
}

function detailOf(item: WorkItemFullWire, extra: Partial<WorkItemDetailWire> = {}): WorkItemDetailWire {
  return { workItem: item, spendUsd: 0, events: [], ...extra }
}

function treeNode(item: WorkItemFullWire, children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire {
  return { ...item, children }
}

function renderTask(path = "/todos/TSK-12") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <CascadeCloseHost />
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  clearComposerFocusRequests()
  vi.clearAllMocks()
  listLabels.mockResolvedValue({ labels: [
    { id: "lab_1", name: "store", color: "#7DBE6A", department: null, createdAt: "2026-07-01T00:00:00.000Z" },
    { id: "lab_2", name: "infra", color: "#5B9BD5", department: null, createdAt: "2026-07-01T00:00:00.000Z" },
  ] })
  getWorkItemTree.mockImplementation((id: string) =>
    Promise.resolve({ tree: { root: treeNode(full(id)), totals: {}, spendUsd: 0 } }),
  )
})

describe("the status picker", () => {
  it("offers ONLY the legal manual targets from in review — illegal edges are absent, with the omission footnote", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "in_review" })))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))

    const picker = await screen.findByTestId("picker-status")
    // Current first (checked), then the design's presentation order (F2):
    // In progress (sending it back) · Done · Blocked · Cancelled.
    const rows = [...picker.querySelectorAll<HTMLElement>('[data-testid^="status-option-"]')]
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "status-option-in_review",
      "status-option-executing",
      "status-option-done",
      "status-option-blocked",
      "status-option-cancelled",
    ])
    expect(screen.queryByTestId("status-option-backlog")).toBeNull()
    expect(picker.textContent).toContain("Only legal moves are listed")
    expect(picker.textContent).toContain("To do isn't reachable from In review")
    expect(picker.textContent).toContain("A Todo in in_review only moves to executing, done, blocked, cancelled")
  })

  it("a move to Blocked sends no reason and leaves the comment composer focused for the blocker", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "executing" })))
    setWorkItemStatus.mockResolvedValue({ workItem: full("TSK-12", { status: "blocked" }), escalated: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))
    fireEvent.click(await screen.findByTestId("status-option-blocked"))

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-12", "blocked", undefined))
    expect(setWorkItemStatus.mock.calls[0]).toHaveLength(3)
    const composer = await screen.findByTestId("composer-input")
    await waitFor(() => expect(document.activeElement).toBe(composer))
  })

  it("offers a closed Todo a straight move back to review, and names the reopen rule for the rest", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "done" })))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))

    const picker = await screen.findByTestId("picker-status")
    const rows = [...picker.querySelectorAll<HTMLElement>('[data-testid^="status-option-"]')]
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "status-option-done",
      "status-option-backlog",
      "status-option-in_review",
    ])
    expect(picker.textContent).toContain("A closed Todo only reopens to backlog, in_review")
  })

  it("renders a gated Cancelled disabled with the inline reason while a sub-task is open, and refuses the click", async () => {
    const item = full("TSK-12")
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({ tree: { root: treeNode(item, [
      treeNode(full("TSK-13", { status: "blocked", parentId: "TSK-12", depth: 1 })),
      treeNode(full("TSK-14", { status: "done", parentId: "TSK-12", depth: 1 })),
    ]), totals: {}, spendUsd: 0 } })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))

    const cancelled = await screen.findByTestId("status-option-cancelled")
    expect(cancelled.getAttribute("aria-disabled")).toBe("true")
    expect(cancelled.textContent).toContain("1 sub-Todo still open")
    fireEvent.click(cancelled)
    expect(setWorkItemStatus).not.toHaveBeenCalled()
  })

  it("closes the whole tree in one move: Done stays live with open sub-tasks and commits the cascade", async () => {
    const item = full("TSK-12")
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({ tree: { root: treeNode(item, [
      treeNode(full("TSK-13", { status: "executing", parentId: "TSK-12", depth: 1 }), [
        treeNode(full("TSK-15", { status: "backlog", parentId: "TSK-13", depth: 2 })),
      ]),
      treeNode(full("TSK-14", { status: "done", parentId: "TSK-12", depth: 1 })),
    ]), totals: {}, spendUsd: 0 } })
    setWorkItemStatus.mockResolvedValue({ workItem: full("TSK-12", { status: "done", version: 4 }), escalated: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))

    const done = await screen.findByTestId("status-option-done")
    expect(done.getAttribute("aria-disabled")).toBeNull()
    // The count is the whole open subtree, not the one child directly below it.
    expect(done.textContent).toContain("also closes 2 open sub-Todos")
    fireEvent.click(done)
    await answerCascadeClose("confirm")
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-12", "done", undefined, { cascade: true }))
  })

  it("commits optimistically and snaps back with the gateway's words on refusal", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    setWorkItemStatus.mockRejectedValue(new ApiError(403, "3 sub-Todos still open"))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))
    fireEvent.click(await screen.findByTestId("status-option-in_review"))

    // Optimistic: the rail row reads the new value before the server answers.
    await waitFor(() => expect(screen.getByTestId("rail-status").textContent).toContain("In review"))
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-12", "in_review", undefined))
    await waitFor(() => expect(latestNotice()).toContain("3 sub-Todos still open"))
  })

  it("superimposes the anchor NSMenu-style: current row first, menu offset -7px, width 314", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-status"))
    const picker = await screen.findByTestId("picker-status")
    expect(picker.style.top).toBe("-7px")
    expect(picker.style.left).toBe("-6px")
    expect(picker.className).toContain("w-[314px]")
  })
})

describe("the other pickers", () => {
  it("priority superimposes the CURRENT row over the anchor (Medium = index 1 → -43px) and commits a PATCH", async () => {
    const item = full("TSK-12", { priority: 2 })
    getWorkItem.mockResolvedValue(detailOf(item))
    updateWorkItem.mockResolvedValue({ workItem: { ...item, priority: 3, version: 4 }, replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-priority"))

    const picker = await screen.findByTestId("picker-priority")
    expect(picker.style.top).toBe("-43px")
    fireEvent.click(screen.getByTestId("priority-option-3"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ patch: { priority: 3 }, expectedVersion: 3 })))
  })

  it("assignee search filters the roster; naming someone ASSIGNS, Unassign commits null through the pen", async () => {
    const item = full("TSK-12", { assignee: "mason" })
    getWorkItem.mockResolvedValue(detailOf(item))
    assignWorkItem.mockResolvedValue({ workItem: { ...item, assignee: "scout", version: 4 } })
    updateWorkItem.mockResolvedValue({ workItem: { ...item, assignee: null, version: 4 }, replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-assignee"))

    const search = await screen.findByTestId("assignee-search")
    fireEvent.change(search, { target: { value: "sco" } })
    expect(screen.queryByTestId("assignee-option-mason")).toBeNull()
    expect(screen.getByTestId("assignee-option-scout")).toBeTruthy()

    // Granting ownership is the assign lane's: roster check, status unchanged, notify.
    fireEvent.click(screen.getByTestId("assignee-option-scout"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-12", "scout"))
    expect(updateWorkItem).not.toHaveBeenCalled()

    // Only "nobody" goes through the pen: /assign cannot express it.
    fireEvent.click(await screen.findByTestId("rail-assignee"))
    fireEvent.click(await screen.findByTestId("assignee-option-unassign"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ patch: { assignee: null }, expectedVersion: 3 })))
  })

  const store = { id: "lab_1", name: "store", color: "#7DBE6A", department: null, createdAt: "2026-07-01T00:00:00.000Z" }

  /** A gateway that keeps the Todo's labels, so what the page shows after a refetch is what was really written. */
  function servingLabels(initial: (typeof store)[] = []) {
    const registry = [store, { ...store, id: "lab_2", name: "infra" }]
    let held = initial
    listLabels.mockImplementation(() => Promise.resolve({ labels: [...registry] }))
    getWorkItem.mockImplementation(() => Promise.resolve(detailOf(full("TSK-12"), { labels: held })))
    changeWorkItemLabels.mockImplementation((_id: string, change: { add?: string[]; remove?: string[] }) => {
      held = held.filter((label) => !change.remove?.includes(label.id)).concat(registry.filter((label) => change.add?.includes(label.id)))
      return Promise.resolve({ labels: held })
    })
    createLabel.mockImplementation(({ name, color }: { name: string; color: string | null }) => {
      const label = { ...store, id: `lab_${registry.length + 1}`, name, color: color ?? "" }
      registry.push(label)
      return Promise.resolve({ label })
    })
  }
  const railLabels = () => screen.getByTestId("rail-labels").textContent

  it("a Todo with no labels says Add label, and ticking one names only that label", async () => {
    servingLabels()
    renderTask()
    const add = await screen.findByRole("button", { name: "Add label" })
    fireEvent.click(add)
    fireEvent.click(await screen.findByRole("button", { name: "infra", pressed: false }))
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { add: ["lab_2"] }))
    expect(await screen.findByRole("button", { name: "infra", pressed: true })).toBeTruthy()
    expect(railLabels()).toContain("infra")
  })

  it("the × on a label takes that one off and leaves focus on the control that stays", async () => {
    servingLabels([store, { ...store, id: "lab_2", name: "infra" }])
    renderTask()
    fireEvent.click(await screen.findByRole("button", { name: "Remove label store" }))
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { remove: ["lab_1"] }))
    expect(railLabels()).not.toContain("store")
    expect(railLabels()).toContain("infra")
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit labels" }))
  })

  it("a double click on Create makes one label and leaves it on the Todo", async () => {
    servingLabels()
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-labels-add"))
    fireEvent.change(await screen.findByTestId("label-search"), { target: { value: "Needs Design" } })
    fireEvent.click(await screen.findByRole("radio", { name: "Blue" }))
    const create = screen.getByRole("button", { name: 'Create "needs-design"' })
    fireEvent.click(create, { detail: 1 })
    fireEvent.click(create, { detail: 2 })
    // The second click of a slower double click lands on the row that took Create's place.
    fireEvent.click(await screen.findByRole("button", { name: "needs-design" }), { detail: 2 })
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { add: ["lab_3"] }))
    expect(createLabel.mock.calls).toEqual([[{ name: "needs-design", color: "#0090FF" }]])
    expect(changeWorkItemLabels).toHaveBeenCalledTimes(1)
    expect(railLabels()).toContain("needs-design")
    // A click of its own, however soon, is one.
    fireEvent.click(screen.getByTestId("label-option-lab_2"), { detail: 1 })
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { add: ["lab_2"] }))
  })

  it("a name typed while another label is being created is kept, and can be created too", async () => {
    servingLabels()
    const answer = createLabel.getMockImplementation()!
    const answers: (() => void)[] = []
    createLabel.mockImplementation((label) => new Promise((resolve) => { answers.push(() => resolve(answer(label))) }))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-labels-add"))
    const search = await screen.findByTestId<HTMLInputElement>("label-search")
    await screen.findByTestId("label-option-lab_1")
    for (const value of ["first", "second"]) {
      fireEvent.change(search, { target: { value } })
      fireEvent.keyDown(search, { key: "Enter" })
    }
    await waitFor(() => expect(answers).toHaveLength(2))
    answers[0]!()
    await waitFor(() => expect(railLabels()).toContain("first"))
    expect(search.value).toBe("second")
    answers[1]!()
    await waitFor(() => expect(railLabels()).toContain("second"))
    expect(search.value).toBe("")
  })

  it("a second label ticked while the first is being written stays ticked throughout", async () => {
    servingLabels()
    const write = changeWorkItemLabels.getMockImplementation()!
    const writes: (() => void)[] = []
    changeWorkItemLabels.mockImplementation((id, change) => new Promise((resolve) => { writes.push(() => resolve(write(id, change))) }))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-labels-add"))
    fireEvent.click(await screen.findByTestId("label-option-lab_1"))
    fireEvent.click(screen.getByTestId("label-option-lab_2"))
    const ticked = () => screen.getByTestId("label-option-lab_2").getAttribute("aria-pressed")
    await waitFor(() => expect(ticked()).toBe("true"))
    const reads = getWorkItem.mock.calls.length
    writes[0]!()
    // The second write is sent once the first has settled, and nothing has been read in between.
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(getWorkItem.mock.calls.length).toBe(reads)
    expect(ticked()).toBe("true")
    writes[1]!()
    await waitFor(() => expect(getWorkItem.mock.calls.length).toBeGreaterThan(reads))
    expect(railLabels()).toContain("store")
    expect(railLabels()).toContain("infra")
  })

  it("a refused creation says why, attaches nothing and can be tried again", async () => {
    servingLabels()
    createLabel.mockRejectedValueOnce(new ApiError(403, "creating labels requires the operator or a manager"))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-labels-add"))
    fireEvent.change(await screen.findByTestId("label-search"), { target: { value: "ops" } })
    fireEvent.click(await screen.findByTestId("label-create"))
    expect((await screen.findByRole("alert")).textContent).toContain("requires the operator or a manager")
    expect(changeWorkItemLabels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("label-create"))
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { add: ["lab_3"] }))
  })

  it("Enter adds the label typed in full, moves to the list while others match, and creates only when none do", async () => {
    servingLabels()
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-labels-add"))
    const search = await screen.findByTestId("label-search")
    await screen.findByTestId("label-option-lab_1")
    const enter = (value: string) => {
      fireEvent.change(search, { target: { value } })
      fireEvent.keyDown(search, { key: "Enter" })
    }
    enter("STORE")
    await waitFor(() => expect(changeWorkItemLabels).toHaveBeenCalledWith("TSK-12", { add: ["lab_1"] }))
    enter("inf")
    expect(document.activeElement).toBe(screen.getByTestId("label-option-lab_2"))
    expect(createLabel).not.toHaveBeenCalled()
    enter("docs")
    await waitFor(() => expect(createLabel).toHaveBeenCalledWith({ name: "docs", color: null }))
  })

  it("the rail has no review-policy row to open", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { rounds: 2 })))
    renderTask()
    await screen.findByTestId("rail-due")
    expect(screen.queryByTestId("rail-verify")).toBeNull()
    expect(screen.getByTestId("task-props-rail").textContent).not.toMatch(/Review policy|Round \d+ of/)
  })

  it("the due picker keeps a date-only deadline date-only: it commits a bare date", async () => {
    const item = full("TSK-12", { dueAt: "2026-08-08T12:00:00.000Z", dueDateOnly: true })
    getWorkItem.mockResolvedValue(detailOf(item))
    updateWorkItem.mockResolvedValue({ workItem: { ...item, version: 4 }, replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-due"))

    fireEvent.click(await screen.findByTestId("due-day-9"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalled())
    const [, request] = updateWorkItem.mock.calls[0]
    expect(request.patch).toEqual({ dueAt: "2026-08-09" })
  })

  it("the due picker sends a typed time without an offset, for the gateway to read in the user's zone", async () => {
    const item = full("TSK-12", { dueAt: "2026-08-08T00:00:00.000Z", dueDateOnly: true })
    getWorkItem.mockResolvedValue(detailOf(item))
    updateWorkItem.mockResolvedValue({ workItem: { ...item, version: 4 }, replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-due"))
    fireEvent.change(await screen.findByTestId("due-time"), { target: { value: "09:30" } })
    fireEvent.click(screen.getByTestId("due-day-9"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalled())
    expect(updateWorkItem.mock.calls[0][1].patch).toEqual({ dueAt: "2026-08-09T09:30" })
  })

  it("the due picker drops a time to make the deadline the whole day", async () => {
    const item = full("TSK-12", { dueAt: "2026-08-08T12:00:00.000Z" })
    getWorkItem.mockResolvedValue(detailOf(item))
    updateWorkItem.mockResolvedValue({ workItem: { ...item, version: 4 }, replayed: false })
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-due"))
    fireEvent.click(await screen.findByTestId("due-all-day"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalled())
    expect(updateWorkItem.mock.calls[0][1].patch).toEqual({ dueAt: "2026-08-08" })
  })

  it("the start picker commits startAt on its own row, beside the due date", async () => {
    const item = full("TSK-12", { startAt: "2026-08-03T00:00:00.000Z", startDateOnly: true, dueAt: "2026-08-08T12:00:00.000Z", dueDateOnly: true })
    getWorkItem.mockResolvedValue(detailOf(item))
    updateWorkItem.mockResolvedValue({ workItem: { ...item, version: 4 }, replayed: false })
    renderTask()
    expect((await screen.findByTestId("rail-start")).textContent).toContain("Starts Aug 3")
    fireEvent.click(screen.getByTestId("rail-start"))
    fireEvent.click(await screen.findByTestId("start-day-4"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalled())
    // A whole day, which the gateway keeps as date-only.
    expect(updateWorkItem.mock.calls[0][1].patch).toEqual({ startAt: "2026-08-04" })
  })

  it("department rows carry the mono prefix and the birth-prefix footnote", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    fireEvent.click(await screen.findByTestId("rail-department"))

    const picker = await screen.findByTestId("picker-department")
    expect(picker.textContent).toContain("TSK")
    expect(picker.textContent).toContain("MKT")
    expect(picker.textContent).toContain("keeps its birth prefix")
  })

  it("Esc closes the picker and returns focus to the rail row", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    const row = await screen.findByTestId("rail-status")
    fireEvent.click(row)
    const picker = await screen.findByTestId("picker-status")
    fireEvent.keyDown(picker, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("picker-status")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("rail-status")))
  })
})
