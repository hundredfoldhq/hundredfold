import { latestNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { api, type WorkItemDetailWire, type WorkItemFullWire, type WorkItemTreeNodeWire } from "@/lib/api"
import type { SessionTreeNodeWire, SessionTreeWire } from "@/lib/session-tree-api"
import TaskPage from "../task-page/task-page"
import { clearComposerFocusRequests, requestComposerFocus } from "../task-page/composer-focus"
import { COMPOSER_TEXTAREA_CLASS } from "@/components/chat/composer-parts"
import { event, openTaskTab } from "./fixtures/task-wire"
import { useCalendarUi } from "@/routes/calendar/calendar-store"
import "@/test/preload-menus"
/* Todos v2 slice 6 stage B — the task page (design-doc §7, task-detail.html).
 * Anatomy: breadcrumb trail from the root tree, the blocked Todo's reason read
 * in the thread (never a banner), and the chrome-free rail's read rows. Stage C adds
 * the §8 full-screen push: on mobile the tab bar yields the bottom edge to the
 * fixed comment bar. */

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children, hideMobileTabBar }: { children: React.ReactNode; hideMobileTabBar?: boolean }) => (
    <div data-testid="page-layout" data-hide-mobile-tab-bar={hideMobileTabBar ? "true" : "false"}>{children}</div>
  ),
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const setWorkItemStatus = vi.fn()
const listWorkItemAttachments = vi.fn()
const listWorkItemComments = vi.fn()
const listWorkItemSessions = vi.fn()
const dispatchTodo = vi.fn()
const getOrg = vi.fn()
const getSessionTree = vi.fn()
const writeClipboardText = vi.fn()
const getFeatures = vi.fn()
const getTodoSchedule = vi.fn()
const getAuthors = vi.fn()

vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: (...args: unknown[]) => getTodoSchedule(...args),
  patchTodoSchedule: vi.fn(),
  getCalendarSchedules: async () => [],
}))

vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: (...args: unknown[]) => getSessionTree(...args),
}))

const emptyTree = (dispatch: unknown = { allowed: true }) => ({
  roots: [], detached: [], dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 },
})
const HELD = { allowed: false, code: "EXISTING_EXECUTION", reason: "A session is already working this Todo" }

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    get: (url: string, init?: RequestInit) => (url.startsWith("/api/instruction-authors/todo/") ? getAuthors() : actual.get(url, init)),
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      listWorkItemComments: (...args: unknown[]) => listWorkItemComments(...args),
      workItemAttachmentUrl: (id: string, attachmentId: string) =>
        `/api/work-items/${id}/attachments/${attachmentId}`,
      listWorkItemSessions: (...args: unknown[]) => listWorkItemSessions(...args),
      dispatchTodo: (...args: unknown[]) => dispatchTodo(...args),
      listHumanNotes: async () => ({ notes: [{ id: "n1", role: "owner" }] }),
      getDepartments: vi.fn().mockResolvedValue({
        departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }],
      }),
      getOrg: (...args: unknown[]) => getOrg(...args),
      getFeatures: () => getFeatures(),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
      listProjects: vi.fn().mockResolvedValue({ projects: [{ id: "prj_1", ref: "platform:website", department: "platform", slug: "website", name: "Website", description: null, archived: false }] }),
    },
  }
})

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id,
    version: 3,
    title: `Item ${id}`,
    body: null,
    status: "executing",
    department: "platform",
    assignee: null,
    priority: 2,
    rank: null,
    source: "human",
    sourceRef: null,

    rounds: 1,
    budgetUsd: null,
    createdBy: "operator",
    parentId: null,
    rootId: id,
    depth: 0,
    dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z",
    updatedAt: "2026-07-23T08:00:00.000Z",
    closedAt: null,
    ...overrides,
  }
}

function detailOf(item: WorkItemFullWire, extra: Partial<WorkItemDetailWire> = {}): WorkItemDetailWire {
  return { workItem: item, spendUsd: 0, events: [], ...extra }
}

function treeNode(item: WorkItemFullWire, children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire {
  return { ...item, children }
}

/** Where a link to a repeat lands: the calendar, with what it was told to open. */
function CalendarProbe() {
  const ui = useCalendarUi()
  return <div data-testid="calendar-probe" data-owner={ui.owner ?? ""} data-series={ui.focusSeries ?? ""} />
}

function renderTask(path = "/todos/TSK-12", state?: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={[state ? { pathname: path, state } : path]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
          <Route path="/todos/b/:board" element={<div data-testid="board-probe" />} />
          <Route path="/calendar" element={<CalendarProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** jsdom has no matchMedia; the page's ONE mobile breakpoint is 700px. */
function stubMobileViewport() {
  const mql = (matches: boolean) => ({
    matches,
    media: "",
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })
  window.matchMedia = ((query: string) => mql(query === "(max-width: 700px)")) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.clearAllMocks()
  clearComposerFocusRequests()
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writeClipboardText },
  })
  writeClipboardText.mockResolvedValue(undefined)
  getFeatures.mockResolvedValue({ calendarEnabled: false })
  getAuthors.mockResolvedValue({ state: "clear" })
  getTodoSchedule.mockResolvedValue({ todoId: "TSK-12", repeat: null, version: 3 })
  getWorkItemTree.mockImplementation((id: string) =>
    Promise.resolve({ tree: { root: treeNode(full(id)), totals: {}, spendUsd: 0 } }),
  )
  listWorkItemAttachments.mockResolvedValue({ attachments: [] })
  listWorkItemComments.mockResolvedValue({ comments: [], total: 0 })
  listWorkItemSessions.mockResolvedValue([])
  getSessionTree.mockResolvedValue(emptyTree())
  dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", sessionId: "dispatcher-session", status: "running", reused: false })
  getOrg.mockResolvedValue({
    departments: ["platform"],
    employees: [],
    hierarchy: { root: null, sorted: [], warnings: [] },
  })
})

afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia
  delete (navigator as { clipboard?: unknown }).clipboard
})

describe("the task page", () => {
  it("has one level-1 heading, with the description's and a comment's `#` below it", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { body: "# In the description" })))
    listWorkItemComments.mockResolvedValue({
      comments: [{ id: "wic_1", workItemId: "TSK-12", parentCommentId: null, authorKind: "operator", author: "operator", body: "# In a comment", createdAt: "2026-07-23T08:00:00.000Z", editedAt: null, deletedAt: null }],
      total: 1,
    })
    renderTask()

    expect(await screen.findByRole("heading", { level: 2, name: "In the description" })).toBeTruthy()
    expect(await screen.findByRole("heading", { level: 2, name: "In a comment" })).toBeTruthy()
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1)
  })

  it("says once that its agents cannot use the operator's notes, however often it draws", async () => {
    getAuthors.mockResolvedValue({ state: "somebody_else" })
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    const errors = vi.spyOn(console, "error")
    renderTask()

    await screen.findByRole("button", { name: "Why?" })
    await screen.findByTestId("task-sessions-empty").catch(() => null)
    await act(async () => {})
    const lines = document.querySelectorAll("[data-kept-out-todo]")
    expect(lines).toHaveLength(1)
    expect(screen.getByTestId("task-props-rail").contains(lines[0]!)).toBe(true)
    // Two of the page's parts under one key would be drawn twice over.
    expect(errors.mock.calls.filter((call) => String(call[0]).includes("same key"))).toEqual([])
    errors.mockRestore()
  })

  it("holds ordinary task geometry until the detail resolves", async () => {
    let resolveDetail!: (detail: WorkItemDetailWire) => void
    getWorkItem.mockImplementation(
      () => new Promise<WorkItemDetailWire>((resolve) => {
        resolveDetail = resolve
      }),
    )
    renderTask()

    expect(screen.getByTestId("task-page-skeleton")).toBeTruthy()
    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    // The description's lines hold their place above the tab row, as they will on arrival.
    const tabsSkeleton = screen.getByTestId("task-tabs-skeleton")
    expect(screen.getByTestId("task-document-skeleton").compareDocumentPosition(tabsSkeleton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await act(async () => {
      resolveDetail(detailOf(full("TSK-12")))
    })
    await waitFor(() => expect(screen.queryByTestId("task-page-skeleton")).toBeNull())
    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    expect(screen.getByTestId("task-body")).toBeTruthy()
    expect(screen.getAllByRole("tablist")).toHaveLength(1)
  })

  it("reserves a two-line mobile title while the detail is pending", () => {
    stubMobileViewport()
    getWorkItem.mockImplementation(() => new Promise(() => {}))
    renderTask()

    expect(screen.getByTestId("task-id-skeleton").className).toContain("h-[18px]")
    expect(screen.getByTestId("task-title-skeleton").className).toContain("h-[62px]")
  })

  it("keeps the crumb and chip bands single-height while second-wave data lands", async () => {
    const item = full("TSK-12", { rootId: "TSK-1", parentId: "TSK-1", assignee: "platform-dev" })
    let resolveTree!: (value: { tree: { root: WorkItemTreeNodeWire; totals: {}; spendUsd: number } }) => void
    let resolveSessions!: (value: Array<{ status: string }>) => void
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockImplementation(
      () => new Promise((resolve) => {
        resolveTree = resolve
      }),
    )
    listWorkItemSessions.mockImplementation(
      () => new Promise((resolve) => {
        resolveSessions = resolve
      }),
    )
    getOrg.mockResolvedValue({
      departments: ["platform"],
      employees: [{
        name: "platform-dev",
        displayName: "Platform Engineer With A Long Name",
        department: "platform",
        rank: "senior",
        engine: "codex",
        model: "default",
        persona: "Builds the platform",
      }],
      hierarchy: { root: null, sorted: [], warnings: [] },
    })
    renderTask()

    const crumbBefore = await screen.findByTestId("task-crumb-bar")
    await screen.findByTestId("task-props-rail")
    expect(crumbBefore.className).toContain("min-h-[56px]")

    await act(async () => {
      resolveTree({
        tree: {
          root: treeNode(full("TSK-1"), [treeNode(item)]),
          totals: {},
          spendUsd: 0,
        },
      })
      resolveSessions([{ status: "running" }])
    })

    await waitFor(() => expect(screen.getByTestId("task-crumb-TSK-1")).toBeTruthy())
    expect(screen.getByTestId("task-crumb-bar").className).toBe(crumbBefore.className)
    // Wide: the rail takes the live worker's time; no chip row is drawn.
    expect(await screen.findByTestId("chip-working")).toBeTruthy()
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
  })

  it("keeps a phone's chip band single-height while the live worker's time lands", async () => {
    stubMobileViewport()
    let resolveSessions!: (value: Array<{ status: string }>) => void
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { assignee: "platform-dev" })))
    listWorkItemSessions.mockImplementation(() => new Promise((resolve) => { resolveSessions = resolve }))
    renderTask()

    const chipsBefore = await screen.findByTestId("task-chip-cluster")
    expect(chipsBefore.className).toContain("max-[700px]:flex-nowrap")
    expect(chipsBefore.querySelectorAll(":scope > *")).toHaveLength(4)

    await act(async () => { resolveSessions([{ status: "running" }]) })
    await screen.findByTestId("chip-working")
    expect(screen.getByTestId("task-chip-cluster").className).toBe(chipsBefore.className)
    expect(screen.getByTestId("task-chip-cluster").querySelectorAll(":scope > *")).toHaveLength(4)
  })

  it("renders the breadcrumb (board › ancestors › ID + title) and the title block", async () => {
    const item = full("TSK-22", { title: "Postal-code validation", rootId: "TSK-12", parentId: "TSK-14", depth: 2 })
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({
      tree: {
        root: treeNode(full("TSK-12"), [
          treeNode(full("TSK-14", { parentId: "TSK-12", depth: 1 }), [treeNode(item)]),
        ]),
        totals: {},
        spendUsd: 0,
      },
    })
    renderTask("/todos/TSK-22", { fromBoard: "platform" })

    await waitFor(() => expect(screen.getByTestId("task-title").textContent).toContain("Postal-code validation"))
    expect((screen.getByTestId("task-crumb-board")).textContent).toContain("Platform")
    await waitFor(() => expect(screen.getByTestId("task-crumb-TSK-12")).toBeTruthy())
    expect(screen.getByTestId("task-crumb-TSK-14")).toBeTruthy()
    expect(getWorkItemTree).toHaveBeenCalledWith("TSK-12")
  })

  describe("the repeating Todo that made it, in the title bar", () => {
    const REPEAT = { seriesId: "ser_1", title: "Weekly report", owner: "@operator", rule: { freq: "weekly", interval: 1, days: ["fri"] }, fixedTime: null, paused: false, endsOn: null }
    const crumbs = () => [...screen.getByTestId("task-crumb-bar").querySelectorAll("button")].map((button) => button.getAttribute("data-testid"))

    it("names it between the board and the Todo, and with a parent after that Todo's id", async () => {
      getFeatures.mockResolvedValue({ calendarEnabled: true })
      getTodoSchedule.mockResolvedValue({ todoId: "TSK-22", repeat: REPEAT, version: 3 })
      getWorkItem.mockResolvedValue(detailOf(full("TSK-22", { parentId: "TSK-12", rootId: "TSK-12", depth: 1 })))
      getWorkItemTree.mockResolvedValue({ tree: { root: treeNode(full("TSK-12"), [treeNode(full("TSK-22", { parentId: "TSK-12", depth: 1 }))]), totals: {}, spendUsd: 0 } })
      renderTask("/todos/TSK-22", { fromBoard: "platform" })
      const repeat = await screen.findByTestId("task-crumb-repeat")
      expect(repeat.textContent).toBe("Weekly report")
      expect(crumbs().slice(0, 4)).toEqual(["task-crumb-board", "task-crumb-TSK-12", "task-crumb-repeat", "task-copy-id"])
    })

    it("opens the repeat from the crumb, as the Repeats line does", async () => {
      getFeatures.mockResolvedValue({ calendarEnabled: true })
      getTodoSchedule.mockResolvedValue({ todoId: "TSK-12", repeat: REPEAT, version: 3 })
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      renderTask("/todos/TSK-12")
      fireEvent.click(await screen.findByTestId("task-crumb-repeat"))
      const probe = await screen.findByTestId("calendar-probe")
      expect([probe.dataset.owner, probe.dataset.series]).toEqual(["", "ser_1"])
    })

    it("is today's bar for a Todo no repeat made, for a reader who may not see the repeat, and with the calendar off", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      getFeatures.mockResolvedValue({ calendarEnabled: true })
      // The gateway tells such a reader of no repeat at all.
      getTodoSchedule.mockResolvedValue({ todoId: "TSK-12", repeat: null, version: 3 })
      renderTask("/todos/TSK-12")
      await waitFor(() => expect(getTodoSchedule).toHaveBeenCalled())
      await screen.findByTestId("task-title")
      expect(screen.queryByTestId("task-crumb-repeat")).toBeNull()
      cleanup()
      getFeatures.mockResolvedValue({ calendarEnabled: false })
      getTodoSchedule.mockClear()
      getTodoSchedule.mockResolvedValue({ todoId: "TSK-12", repeat: REPEAT, version: 3 })
      renderTask("/todos/TSK-12")
      await screen.findByTestId("task-title")
      expect(screen.queryByTestId("task-crumb-repeat")).toBeNull()
      expect(getTodoSchedule).not.toHaveBeenCalled()
    })
  })

  it("names a project's board in the crumb a card opened from it", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask("/todos/TSK-12", { fromBoard: "platform:website" })
    await waitFor(() => expect(screen.getByTestId("task-crumb-board").textContent).toContain("Website"))
  })

  it("names a project's board in the crumb when its department is spelled in mixed case", async () => {
    const getDepartments = vi.mocked(api.getDepartments)
    const listProjects = vi.mocked(api.listProjects)
    const plain = { slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }
    getDepartments.mockResolvedValue({ departments: [{ ...plain, slug: "Platform" }] } as never)
    listProjects.mockResolvedValueOnce({ projects: [{ id: "prj_2", ref: "Platform:website", department: "Platform", slug: "website", name: "Website", description: null, archived: false }] })
    try {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      renderTask("/todos/TSK-12", { fromBoard: "Platform:website" })
      await waitFor(() => expect(screen.getByTestId("task-crumb-board").textContent).toContain("Website"))
    } finally {
      getDepartments.mockResolvedValue({ departments: [plain] } as never)
    }
  })

  it("names the crumb's board by its display name, falling back to the slug", async () => {
    const getDepartments = vi.mocked(api.getDepartments)
    const plain = { slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }
    getDepartments.mockResolvedValue({ departments: [{ ...plain, displayName: "Platform engineering" }] } as never)
    try {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      renderTask("/todos/TSK-12", { fromBoard: "platform" })
      await waitFor(() => expect(screen.getByTestId("task-crumb-board").textContent).toContain("Platform engineering"))
      cleanup()

      getDepartments.mockResolvedValue({ departments: [plain] } as never)
      renderTask("/todos/TSK-12", { fromBoard: "platform" })
      await waitFor(() => expect(screen.getByTestId("task-title")).toBeTruthy())
      expect(screen.getByTestId("task-crumb-board").textContent).toContain("Platform")
      expect(screen.getByTestId("task-crumb-board").textContent).not.toContain("engineering")
    } finally {
      getDepartments.mockResolvedValue({ departments: [plain] } as never)
    }
  })

  it("copies the bare desktop ID from the crumb and keeps the menu copy path", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()

    await screen.findByTestId("task-title")
    fireEvent.click(screen.getByTestId("task-copy-id"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
    expect(latestNotice()).toBe("Copied TSK-12")

    writeClipboardText.mockClear()
    fireEvent.pointerDown(screen.getByTestId("task-crumb-more"), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText("Copy ID"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
  })

  it("copies the bare ID from the mobile ID line with visible confirmation", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()

    await screen.findByTestId("task-title")
    fireEvent.click(screen.getByTestId("task-copy-id-mobile"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
    expect(latestNotice()).toBe("Copied TSK-12")
  })

  it("renders the document and persistent properties on first paint without a Details toggle", async () => {
    const item = full("TSK-12", {
      assignee: "mason",
      priority: 3,
      budgetUsd: 10,
      body: "A short **markdown** body",
    })
    getWorkItemTree.mockResolvedValue({
      tree: {
        root: treeNode(item, [treeNode(full("TSK-13", { parentId: "TSK-12", depth: 1 }))]),
        totals: {},
        spendUsd: 0,
      },
    })
    listWorkItemAttachments.mockResolvedValue({
      attachments: [{
        id: "wia_1",
        workItemId: "TSK-12",
        commentId: null,
        filename: "proof.png",
        mime: "image/png",
        bytes: 10,
        sha256: "abc",
        storagePath: "/tmp/proof.png",
        uploadedBy: "operator",
        createdAt: "2026-07-20T09:00:00.000Z",
      }],
    })
    getWorkItem.mockResolvedValue({
      ...detailOf(item),
      spendUsd: 4.35,
      labels: [{ id: "lbl_1", name: "build", color: null, department: null, createdAt: "2026-07-01T00:00:00.000Z" }],
    })
    renderTask()

    // A wide page shows each property once, in the rail: no chip row repeats it under the title.
    const rail = await screen.findByTestId("task-props-rail")
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
    expect(rail.textContent).toContain("In progress")
    expect(rail.textContent).toContain("High")
    expect(rail.textContent).toContain("mason")
    expect(rail.textContent).toContain("build")

    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    expect(screen.getByTestId("task-body")).toBeTruthy()
    expect(screen.queryByTestId("task-acceptance")).toBeNull()
    expect(screen.queryByTestId("task-relations")).toBeNull()
    expect(screen.getByTestId("task-props-rail")).toBeTruthy()
    // Sub-tasks and files are a tab away, counted on their tabs.
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Sub-Todos/ }).textContent).toContain("0/1"))
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Files/ }).textContent).toContain("1"))
    await openTaskTab("Sub-Todos")
    expect(await screen.findByTestId("task-subtasks")).toBeTruthy()
    await openTaskTab("Files")
    expect(await screen.findByTestId("task-attachments")).toBeTruthy()
  })

  it("counts every session listed in the Sessions tab, including mixed-state children and groups over 50", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    // The flat linked-sessions read names only the session directly linked to the Todo;
    // the tab's tree also lists everything that session spawned.
    listWorkItemSessions.mockResolvedValue([
      { id: "root", employee: "todo-dispatcher", status: "idle", title: "Dispatch TSK-12" },
    ])
    const child = (index: number, overrides: Partial<SessionTreeNodeWire> = {}): SessionTreeNodeWire => ({
      id: `child-${index}`, employee: "platform-dev", status: "idle", title: `Child ${index}`, role: "execute",
      workItemId: null, isRootLink: false, archived: false, backgroundActivity: null, delegatedActivity: null,
      truncated: null, children: [], ...overrides,
    })
    const children = Array.from({ length: 55 }, (_, index) => child(index))
    children[0] = child(0, { archived: true })
    children[1] = child(1, { status: "error" })
    children[2] = child(2, { status: "interrupted" })
    const root: SessionTreeNodeWire = {
      ...child(0, { id: "root", employee: "todo-dispatcher", status: "idle", title: "Dispatch TSK-12", workItemId: "TSK-12", isRootLink: true }),
      children,
    }
    const tree: SessionTreeWire = {
      roots: [root], detached: [], dispatch: { allowed: true }, directory: {},
      truncated: { depth: false, count: false }, totals: { nodes: 56, live: 0 },
    }
    getSessionTree.mockResolvedValue(tree)
    renderTask()

    const tab = await screen.findByRole("tab", { name: /^Sessions/ })
    await openTaskTab("Sessions")
    const listed = (await screen.findByTestId("session-tree")).querySelectorAll('[data-testid^="session-tree-node-"]')
    expect(listed).toHaveLength(56)
    await waitFor(() => expect(tab.textContent).toBe(`Sessions${listed.length}`))
  })

  it("says nobody has worked on it only once the sessions have come", async () => {
    let answer: (tree: unknown) => void = () => {}
    getSessionTree.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask("/todos/TSK-12")
    await openTaskTab("Sessions")
    expect(screen.getByTestId("task-sessions-pending")).toBeTruthy()
    expect(screen.queryByTestId("task-sessions-empty")).toBeNull()
    await act(async () => { answer(emptyTree()) })
    expect(await screen.findByTestId("task-sessions-empty")).toBeTruthy()
    expect(screen.queryByTestId("task-sessions-pending")).toBeNull()
  })

  it("starts the Dispatcher, shows its linked session, and removes the repeat action while live", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "backlog" })))
    listWorkItemSessions
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: "dispatcher-session", employee: "todo-dispatcher", status: "running", title: "Dispatch TSK-12" }])
    getSessionTree.mockResolvedValueOnce(emptyTree()).mockResolvedValue(emptyTree(HELD))
    renderTask()

    fireEvent.click(await screen.findByTestId("rail-dispatch"))

    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-12"))
    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher working")
    expect(linked.getAttribute("data-session-id")).toBe("dispatcher-session")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })

  it("shows a paused session as amber Waiting in the rail, beside its status", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemSessions.mockResolvedValue([
      { id: "paused-session", employee: "todo-dispatcher", status: "waiting", title: "Dispatch TSK-12" },
    ])
    getSessionTree.mockResolvedValue(emptyTree(HELD))
    renderTask()

    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher waiting")

    const railDot = linked.querySelector("span[aria-hidden]")
    expect(railDot?.getAttribute("style")).toContain("var(--system-yellow)")
    expect(railDot?.className).not.toContain("animate-")

    const chip = await screen.findByTestId("chip-working")
    expect(screen.getByTestId("task-props-rail").contains(chip)).toBe(true)
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
    expect(chip.textContent).toContain("Waiting · ")
    expect(chip.className).toContain("text-[var(--system-yellow)]")
    expect(chip.querySelector("span")?.className).not.toContain("animate-")
    // Dispatch stays hidden: a paused session is still a live worker.
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })

  it("keeps a running session's rail and elapsed time blue and pulsing", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemSessions.mockResolvedValue([
      { id: "running-session", employee: "todo-dispatcher", status: "running", title: "Dispatch TSK-12" },
    ])
    getSessionTree.mockResolvedValue(emptyTree(HELD))
    renderTask()

    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher working")
    const railDot = linked.querySelector("span[aria-hidden]")
    expect(railDot?.className).toContain("animate-[hundredfold-pulse")

    const chip = await screen.findByTestId("chip-working")
    expect(screen.getByTestId("task-props-rail").contains(chip)).toBe(true)
    expect(chip.textContent).toContain("Working · ")
    expect(chip.className).toContain("text-[var(--system-blue)]")
  })

  it("an in_review Todo shows no banner and no approval controls", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "in_review" })))
    renderTask()

    await screen.findByTestId("task-page-grid")
    expect(screen.queryByTestId("task-banner-blocked")).toBeNull()
    expect(screen.queryByTestId("task-banner-approval")).toBeNull()
    expect(screen.queryByTestId("task-banner-approve")).toBeNull()
    expect(screen.queryByTestId("task-banner-reject")).toBeNull()
  })

  describe("a blocked Todo has no banner; its reason is in the thread or the history", () => {
    const legacyMove = (detail: Record<string, unknown> = { note: "Waiting on vendor keys" }) =>
      event("e1", "status_change", "2026-07-23T07:00:00.000Z", { fromStatus: "executing", toStatus: "blocked", actor: "mason", detail })
    const blockerComment = {
      id: "wic_aaaaaaaaaaaa", workItemId: "TSK-12", parentCommentId: null, authorKind: "employee" as const, author: "mason",
      body: "Need the vendor keys from the operator", createdAt: "2026-07-23T06:59:00.000Z", editedAt: null, deletedAt: null,
    }
    const noBanner = () => {
      expect(screen.queryByTestId("task-banner-blocked")).toBeNull()
      expect(screen.queryByTestId("task-banner-reason")).toBeNull()
      expect(screen.queryByTestId("task-banner-reason-save")).toBeNull()
      expect(screen.queryByTestId("task-banner-unblock")).toBeNull()
    }

    it("renders no banner for a legacy note, and the note once as a comment-shaped entry with its author and time", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove()] }))
      renderTask()
      await openTaskTab("Activity")

      const entry = await screen.findByTestId("activity-blocked-note-e1")
      noBanner()
      expect(entry.textContent).toContain("Waiting on vendor keys")
      expect(entry.textContent).toContain("mason")
      expect(screen.getAllByText("Waiting on vendor keys")).toHaveLength(1)
      // It is the thread's entry, not a comment row: no reply, edit or delete.
      expect(within(entry).queryByRole("button")).toBeNull()
      expect(screen.queryByTestId("activity-reply-e1")).toBeNull()
      expect(screen.queryByTestId("activity-edit-start-e1")).toBeNull()
      expect(screen.queryByTestId("activity-delete-e1")).toBeNull()
      // The move itself keeps its status whisper.
      expect(screen.getByTestId("whisper-e1").textContent).toContain("changed status In progress → Blocked")
    })

    it("renders a legacy note on a same-status annotate event, and none for a move with no note", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), {
        events: [
          legacyMove({}),
          event("e2", "note", "2026-07-23T08:00:00.000Z", { fromStatus: "blocked", toStatus: "blocked", actor: "operator", detail: { note: "Chased the vendor" } }),
        ],
      }))
      renderTask()
      await openTaskTab("Activity")

      const entry = await screen.findByTestId("activity-blocked-note-e2")
      expect(entry.textContent).toContain("Chased the vendor")
      expect(entry.textContent).toContain("You")
      expect(screen.queryByTestId("activity-blocked-note-e1")).toBeNull()
    })

    it("adds nothing for a move that names its blocker comment: the comment is the reason, with no banner", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), {
        events: [legacyMove({ blockerCommentId: blockerComment.id, note: "Need the vendor keys from the operator" })],
        comments: { comments: [blockerComment], total: 1 },
        blockReason: { text: blockerComment.body, source: "comment", commentId: blockerComment.id, actor: "mason", at: blockerComment.createdAt },
      }))
      renderTask()
      await openTaskTab("Comments")

      expect(await screen.findByTestId(`activity-comment-${blockerComment.id}`)).toBeTruthy()
      noBanner()
      expect(screen.queryByTestId("activity-blocked-note-e1")).toBeNull()
      expect(screen.getAllByText(blockerComment.body)).toHaveLength(1)
      await openTaskTab("Activity")
      expect(screen.getByTestId("whisper-e1").textContent).toContain("changed status In progress → Blocked")
    })

    it("renders no banner for a blocked Todo with no recorded reason at all", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({})] }))
      renderTask()

      await screen.findByTestId("task-page-grid")
      noBanner()
      expect(screen.queryByTestId("activity-blocked-note-e1")).toBeNull()
    })

    it("lands with the comment composer focused after a move to Blocked, and sends no status write", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({})] }))
      requestComposerFocus("TSK-12")
      renderTask()

      const composer = await screen.findByTestId("composer-input")
      await waitFor(() => expect(document.activeElement).toBe(composer))
      expect(setWorkItemStatus).not.toHaveBeenCalled()
    })

    it("focuses the composer of a thread already on screen when a move into Blocked asks for it", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({})] }))
      renderTask()
      await openTaskTab("Comments")

      const composer = await screen.findByTestId("composer-input")
      expect(document.activeElement).not.toBe(composer)
      act(() => requestComposerFocus("TSK-12"))
      await waitFor(() => expect(document.activeElement).toBe(composer))
    })

    it("ignores a request for another Todo, and one nobody took in time", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({})] }))
      requestComposerFocus("TSK-99")
      vi.useFakeTimers({ toFake: ["Date"] })
      try {
        requestComposerFocus("TSK-12")
        vi.setSystemTime(Date.now() + 60_000)
        renderTask()
        await openTaskTab("Comments")

        const composer = await screen.findByTestId("composer-input")
        expect(document.activeElement).not.toBe(composer)
      } finally {
        vi.useRealTimers()
      }
    })

    it("folds a long legacy note to a preview with Show more, as a comment does, and wraps any token in it", async () => {
      const note = `${"Blocked on vendor keys. ".repeat(30)}${"x".repeat(300)}`
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({ note })] }))
      renderTask()
      await openTaskTab("Activity")

      const entry = await screen.findByTestId("activity-blocked-note-e1")
      const preview = within(entry).getByTestId("activity-preview-e1")
      expect(preview.className).toContain("line-clamp-3")
      expect(preview.parentElement?.className).toContain("[overflow-wrap:anywhere]")
      fireEvent.click(within(entry).getByRole("button", { name: /show more/i }))
      expect(within(entry).queryByTestId("activity-preview-e1")).toBeNull()
      expect(entry.textContent).toContain("x".repeat(300))
      fireEvent.click(within(entry).getByRole("button", { name: /show less/i }))
      expect(within(entry).getByTestId("activity-preview-e1")).toBeTruthy()
    })

    it("folds a long legacy note that carries an attachment ref, which a line clamp cannot reach", async () => {
      const note = `${"Blocked on vendor keys. ".repeat(30)} see attachment:TSK-12:wia_ab12cd34ef56:image/png ${"x".repeat(300)}`
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({ note })] }))
      renderTask()
      await openTaskTab("Activity")

      const entry = await screen.findByTestId("activity-blocked-note-e1")
      const preview = within(entry).getByTestId("activity-preview-e1")
      expect(preview.className).toContain("max-h-[4.5em]")
      expect(preview.className).toContain("overflow-hidden")
      expect(preview.className).not.toContain("line-clamp-3")
      fireEvent.click(within(entry).getByRole("button", { name: /show more/i }))
      expect(within(entry).queryByTestId("activity-preview-e1")).toBeNull()
    })

    it("names a guard's escalation reason in the thread, since it writes no comment", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), {
        events: [event("e1", "escalated", "2026-07-23T07:00:00.000Z", { toStatus: "blocked", actor: "system", detail: { reason: "block_loop_detected" } })],
      }))
      renderTask()
      await openTaskTab("Activity")

      const whisper = await screen.findByTestId("whisper-e1")
      expect(whisper.textContent).toContain("blocked again for the same reason")
    })

    it("leaves the composer unfocused on an ordinary visit", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "blocked" }), { events: [legacyMove({})] }))
      renderTask()
      await openTaskTab("Comments")

      const composer = await screen.findByTestId("composer-input")
      expect(document.activeElement).not.toBe(composer)
    })
  })

  describe("a blocked item says why it stopped, as its card does", () => {
    const hint = { what: "approve the vendor invoice", who: "the operator" }
    const blockedWithNote = (extra: Partial<WorkItemDetailWire>) =>
      detailOf(full("TSK-12", { status: "blocked" }), {
        events: [event("e1", "status_change", "2026-07-23T07:00:00.000Z", { fromStatus: "executing", toStatus: "blocked", actor: "mason", detail: { note: "Provider quota" } })],
        ...extra,
      })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("renders the parked-until countdown and the unblock hint in the props rail, under Status", async () => {
      getWorkItem.mockResolvedValue(blockedWithNote({
        parkedUntil: new Date(Date.now() + 2 * 3_600_000 + 14 * 60_000).toISOString(),
        unblockHint: hint,
      }))
      renderTask()

      const status = await screen.findByTestId("rail-status")
      expect(screen.getByTestId("park-chip-TSK-12").textContent).toContain("2h 14m")
      const lead = screen.getByTestId("stop-lead-TSK-12")
      expect(lead.textContent).toContain(hint.what)
      expect(lead.textContent).toContain(hint.who)
      expect(screen.getByTestId("task-props-rail").contains(lead)).toBe(true)
      expect(status.parentElement?.contains(lead)).toBe(true)
      // The lead is what/who and the clock, never the reason text.
      expect(lead.textContent).not.toContain("Provider quota")
    })

    it("shows a long hint whole instead of clipping it to one line as the card does", async () => {
      const long = { what: "approve the vendor invoice for the Q4 hosting renewal before the provider suspends the account", who: "the operator, via the finance portal" }
      getWorkItem.mockResolvedValue(blockedWithNote({ unblockHint: long }))
      renderTask()

      await screen.findByTestId("stop-lead-TSK-12")
      for (const part of ["what", "who"]) {
        const line = screen.getByTestId(`stop-hint-${part}-TSK-12`)
        expect(line.className).not.toMatch(/\btruncate\b/)
        expect(line.className).toContain("whitespace-pre-wrap")
      }
      expect(screen.getByTestId("stop-hint-what-TSK-12").textContent).toBe(long.what)
    })

    it("drops the countdown on its own once the park has passed, and keeps the hint", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      getWorkItem.mockResolvedValue(blockedWithNote({
        parkedUntil: new Date(Date.now() + 5_000).toISOString(),
        unblockHint: hint,
      }))
      renderTask()

      expect(await screen.findByTestId("park-chip-TSK-12")).toBeTruthy()
      act(() => { vi.advanceTimersByTime(6_000) })
      expect(screen.queryByTestId("park-chip-TSK-12")).toBeNull()
      expect(screen.getByTestId("stop-lead-TSK-12").textContent).toContain(hint.what)
    })

    it("shows no lead for a park that has already passed and no hint", async () => {
      getWorkItem.mockResolvedValue(blockedWithNote({ parkedUntil: new Date(Date.now() - 3_600_000).toISOString() }))
      renderTask()

      await screen.findByTestId("rail-status")
      expect(screen.queryByTestId("stop-lead-TSK-12")).toBeNull()
      expect(screen.queryByTestId("park-chip-TSK-12")).toBeNull()
    })

    it("shows no lead once the Todo is no longer blocked", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "executing" }), { unblockHint: hint }))
      renderTask()

      await screen.findByTestId("rail-status")
      expect(screen.queryByTestId("stop-lead-TSK-12")).toBeNull()
    })
  })

  it("rejects a malformed route identifier before any item lookup (isTodoId guard)", async () => {
    renderTask("/todos/not-a-todo")
    expect(await screen.findByText("That's not a Todo ID.")).toBeTruthy()
    expect(getWorkItem).not.toHaveBeenCalled()
  })

  it("unknown ids land on the not-found state, not a crash", async () => {
    getWorkItem.mockRejectedValue(Object.assign(new Error("nf"), { status: 404 }))
    renderTask("/todos/ZZZ-99")
    expect(await screen.findByRole("heading", { level: 1, name: /doesn't exist/ })).toBeTruthy()
  })

  it("a transport failure shows a visible Retry — never the missing state — and resolves on retry (cutover migration)", async () => {
    getWorkItem.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { status: 502 }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { title: "Recovered title" })))
    renderTask()
    const error = await screen.findByTestId("task-load-error")
    expect(error.textContent).not.toContain("doesn't exist")
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("load TSK-12")
    fireEvent.click(screen.getByTestId("task-load-retry"))
    await waitFor(() => expect(screen.getByTestId("task-title").textContent).toContain("Recovered title"))
  })

  it("the body renders through MarkdownView when present and the quiet placeholder when empty", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { body: "Let a buyer **complete** a purchase." })))
    renderTask()
    const body = await screen.findByTestId("task-body")
    await waitFor(() => expect((body).textContent).toContain("complete"))
  })

  it("desktop keeps the tab bar; the in-flow composer is the one composer", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    await openTaskTab("Comments")
    await screen.findByTestId("task-props-rail")
    expect(screen.getByTestId("page-layout").dataset.hideMobileTabBar).toBe("false")
    expect(screen.getByTestId("task-composer")).toBeTruthy()
    expect(screen.queryByTestId("task-composer-mobile")).toBeNull()
  })

  it.each([
    ["the live editor", "One paragraph.", "task-body-editor"],
    ["the raw field", "* a starred list", "task-body-raw-edit"],
  ])("a phone's comment bar stands aside while the description is edited in %s", async (_, body, editorId) => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { body })))
    renderTask()
    const bar = await screen.findByTestId("task-composer-mobile")
    expect(bar.hidden).toBe(false)

    fireEvent.click(screen.getByTestId("task-body-read"))
    await screen.findByTestId(editorId, {}, { timeout: 5000 })
    expect(bar.hidden).toBe(true)

    // Both editors take focus as they open; leaving them is a real blur. The live editor swaps its first
    // element as it mounts, so it is asked for again each time.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(editorId)))
    act(() => screen.getByTestId(editorId).blur())
    await waitFor(() => expect(bar.hidden).toBe(false))
  }, 10000)

  it("a phone's thread reserves exactly the fixed comment bar's height below its last comment", async () => {
    stubMobileViewport()
    const barHeight = 138
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.dataset.testid === "task-composer-mobile" ? barHeight : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect
    })
    try {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      renderTask()
      await openTaskTab("Comments")
      const clearance = await screen.findByTestId("task-comments-clearance")
      await waitFor(() => expect(clearance.style.height).toBe("138px"))
      // The page itself adds no fixed allowance on top of it.
      expect(screen.getByTestId("task-page-grid").className).not.toContain("96px")
    } finally {
      rect.mockRestore()
    }
  })

  it("mobile is a full-screen push (§8): the tab bar yields and the fixed comment bar owns the bottom edge", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    await screen.findByTestId("task-chip-cluster")
    // A phone has no room beside the tabs: the properties fold into a disclosure above them.
    fireEvent.click(screen.getByTestId("task-properties-toggle"))
    for (const testId of [
      "rail-status",
      "rail-priority",
      "rail-assignee",
      "rail-labels",
      "rail-department",
      "rail-due",
      "rail-created-by",
      "rail-spend",
    ]) expect(screen.getByTestId(testId)).toBeTruthy()
    expect(screen.queryByTestId("rail-verify")).toBeNull()
    // Its tabs are one row with 44px targets.
    for (const tab of screen.getAllByRole("tab")) expect(tab.className).toContain("min-h-11")

    await openTaskTab("Comments")
    expect(screen.getByTestId("page-layout").dataset.hideMobileTabBar).toBe("true")
    const bar = screen.getByTestId("task-composer-mobile")
    expect(bar).toBeTruthy()
    // Mock anatomy: paperclip · "+ Comment" capsule · send, in that order.
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).placeholder).toBe("Comment")
    expect(screen.getByTestId("composer-attach").getAttribute("aria-label")).toBe("Attach file")
    expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("Send")
    // The chat composer's card, textarea and buttons, not a look of its own.
    expect(screen.getByTestId("composer-card").className).toContain("composer-card-active")
    expect(screen.getByTestId("composer-input").className).toContain(COMPOSER_TEXTAREA_CLASS)
    expect(screen.getByTestId("composer-send").className).toContain("size-11")
    expect(screen.queryByTestId("task-composer")).toBeNull()
  })

  it("on a phone, dispatches from under the chips without opening All properties", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "backlog" }), { dispatch: { allowed: true } }))
    renderTask()

    fireEvent.click(await screen.findByTestId("task-dispatch"))
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-12"))

    // Open, the rail has its own button: the page never shows two.
    fireEvent.click(screen.getByTestId("task-properties-toggle"))
    expect(screen.queryByTestId("task-dispatch")).toBeNull()
    expect(screen.getByTestId("rail-dispatch")).toBeTruthy()
  })

  it("offers no Dispatch under the chips where the gateway would refuse it", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { dispatch: HELD as never }))
    getSessionTree.mockResolvedValue(emptyTree(HELD))
    renderTask()

    await screen.findByTestId("task-chip-cluster")
    expect(screen.queryByTestId("task-dispatch")).toBeNull()
  })

  it("leaves a wide page to the rail's own Dispatch", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "backlog" }), { dispatch: { allowed: true } }))
    renderTask()

    await screen.findByTestId("rail-dispatch")
    expect(screen.queryByTestId("task-dispatch")).toBeNull()
  })
})
