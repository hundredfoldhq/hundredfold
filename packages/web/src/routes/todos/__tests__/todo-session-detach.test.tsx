import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { RouterProvider, createMemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import type { DetachedRootWire, SessionTreeNodeWire, SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"
import { TodoDetachError } from "@/lib/todo-session-detach-api"
import TaskPage from "../task-page/task-page"
import { whisperOf } from "../task-page/whisper"
import { openTaskTab } from "./fixtures/task-wire"

/* Detach a session from a Todo, in the real data router: the tree row's action and
 * its stop-choice dialog, the Detached group, and the rail's Dispatch / held-by line. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getTree = vi.fn()
const detach = vi.fn()
const reattach = vi.fn()
const getWorkItem = vi.fn()
const listComments = vi.fn()

vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: (...a: unknown[]) => getTree(...a),
}))
vi.mock("@/lib/todo-session-detach-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/todo-session-detach-api")>()),
  detachTodoSession: (...a: unknown[]) => detach(...a),
  reattachTodoSession: (...a: unknown[]) => reattach(...a),
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...a: unknown[]) => getWorkItem(...a),
      getWorkItemTree: (id: string) => Promise.resolve({ tree: { root: { ...item(id), children: [] }, totals: {}, spendUsd: 0 } }),
      listWorkItemAttachments: vi.fn().mockResolvedValue({ attachments: [] }),
      listWorkItemComments: (...a: unknown[]) => listComments(...a),
      listWorkItemSessions: vi.fn().mockResolvedValue([]),
      dispatchTodo: vi.fn(),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 1 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [{ name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" }], hierarchy: { root: null, sorted: [], warnings: [] } }),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
      listLabels: vi.fn().mockResolvedValue({ labels: [] }),
    },
  }
})

function item(id: string): WorkItemFullWire {
  return {
    id, version: 1, title: `Item ${id}`, body: null, status: "executing", department: "platform", assignee: null, priority: 2, rank: null,
    source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null,
  } as WorkItemFullWire
}

function node(over: Partial<SessionTreeNodeWire> & { id: string }): SessionTreeNodeWire {
  return {
    employee: "mason", status: "idle", title: null, role: "execute", workItemId: "TSK-12", isRootLink: true, archived: false,
    backgroundActivity: null, delegatedActivity: null, truncated: null, children: [], ...over,
  }
}

function tree(over: { roots?: SessionTreeNodeWire[]; detached?: DetachedRootWire[]; dispatch?: TodoDispatchWire } = {}): SessionTreeWire {
  const roots = over.roots ?? []
  const directory = Object.fromEntries([...roots, ...(over.detached ?? []).map((d) => d.node)].map((n) => [n.id, { id: n.id, employee: n.employee, status: n.status, title: n.title, archived: false, missing: false }]))
  return {
    roots, detached: over.detached ?? [], dispatch: over.dispatch ?? { allowed: true }, directory,
    truncated: { depth: false, count: false }, totals: { nodes: roots.length, live: 0 },
  }
}

function detachedRoot(id: string, over: Partial<DetachedRootWire["detachment"]> = {}): DetachedRootWire {
  return { node: node({ id, status: "idle" }), detachment: { createdAt: "2026-07-23T07:00:00.000Z", createdBy: "operator", stopped: false, role: "execute", ...over } }
}

function renderTask() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const router = createMemoryRouter([{ path: "/todos/:todoId", element: <TaskPage /> }], { initialEntries: ["/todos/TSK-12"] })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return router
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkItem.mockResolvedValue({ workItem: item("TSK-12"), spendUsd: 0, events: [] } satisfies WorkItemDetailWire)
  listComments.mockResolvedValue({ comments: [], total: 0 })
  getTree.mockResolvedValue(tree())
  detach.mockResolvedValue({ detached: true })
  reattach.mockResolvedValue({ reattached: true })
})

describe("tree row Detach", () => {
  it("asks for the stop choice on a running session, with Stop and detach focused, and sends the choice made", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "running" })], dispatch: { allowed: false, code: "EXISTING_EXECUTION", sessionId: "s1", reason: "held" } }))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detach-s1"))
    const dialog = await screen.findByTestId("detach-dialog")
    expect(detach).not.toHaveBeenCalled()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByTestId("detach-stop")))
    fireEvent.click(within(dialog).getByTestId("detach-stop"))
    await waitFor(() => expect(detach).toHaveBeenCalledWith("TSK-12", "s1", true))
  })

  it("Detach only sends stop false; Cancel sends nothing", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "waiting" })] }))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detach-s1"))
    fireEvent.click(within(await screen.findByTestId("detach-dialog")).getByText("Cancel"))
    await waitFor(() => expect(screen.queryByTestId("detach-dialog")).toBeNull())
    expect(detach).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("session-tree-detach-s1"))
    fireEvent.click(await screen.findByTestId("detach-only"))
    await waitFor(() => expect(detach).toHaveBeenCalledWith("TSK-12", "s1", false))
  })

  it("detaches a finished session at once, leaving the stop choice out for the gateway to judge", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "idle" })] }))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detach-s1"))
    await waitFor(() => expect(detach).toHaveBeenCalledWith("TSK-12", "s1", undefined))
    expect(screen.queryByTestId("detach-dialog")).toBeNull()
  })

  it("opens the dialog when the gateway says the stop choice was required after all", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "idle" })] }))
    detach.mockRejectedValueOnce(new TodoDetachError(409, "Choose whether to stop it", "STOP_CHOICE_REQUIRED", "interrupted"))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detach-s1"))
    expect(await screen.findByTestId("detach-dialog")).toBeTruthy()
    fireEvent.click(screen.getByTestId("detach-stop"))
    await waitFor(() => expect(detach).toHaveBeenLastCalledWith("TSK-12", "s1", true))
  })

  it("shows the server's refusal inline", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "idle" })] }))
    detach.mockRejectedValueOnce(new TodoDetachError(409, "That session is not a root of this Todo.", "NOT_A_ROOT"))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detach-s1"))
    expect((await screen.findByTestId("todo-detach-refusal-message")).textContent).toBe("That session is not a root of this Todo.")
  })

  it("offers no Detach on a child row", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", children: [node({ id: "kid", isRootLink: false })] })] }))
    renderTask()
    await openTaskTab("Sessions")
    await screen.findByTestId("session-tree-node-kid")
    expect(screen.queryByTestId("session-tree-detach-kid")).toBeNull()
    expect(screen.getByTestId("session-tree-detach-s1")).toBeTruthy()
  })
})

describe("Detached group", () => {
  it("is collapsed with a count, then says when and by whom and re-attaches", async () => {
    getTree.mockResolvedValue(tree({ detached: [detachedRoot("d1", { stopped: true })] }))
    renderTask()
    await openTaskTab("Sessions")
    const toggle = await screen.findByTestId("session-tree-detached-toggle")
    expect(toggle.textContent).toContain("Detached (1)")
    expect(screen.queryByTestId("session-tree-detached-d1")).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByTestId("session-tree-detached-meta-d1").textContent).toMatch(/Detached .* by you · stopped/)
    fireEvent.click(screen.getByTestId("session-tree-reattach-d1"))
    await waitFor(() => expect(reattach).toHaveBeenCalledWith("TSK-12", "d1"))
  })

  it("shows REATTACH_CONFLICT text inline", async () => {
    getTree.mockResolvedValue(tree({ detached: [detachedRoot("d1")] }))
    reattach.mockRejectedValueOnce(new TodoDetachError(409, "Another session of mason is working this Todo.", "REATTACH_CONFLICT"))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detached-toggle"))
    fireEvent.click(screen.getByTestId("session-tree-reattach-d1"))
    expect((await screen.findByTestId("todo-detach-refusal-message")).textContent).toContain("Another session of mason")
  })

  it("shows ANCESTOR_DETACHED text inline", async () => {
    getTree.mockResolvedValue(tree({ detached: [detachedRoot("d1")] }))
    reattach.mockRejectedValueOnce(new TodoDetachError(409, "session d1 is still detached from Todo TSK-3, above TSK-12; re-attach it there first", "ANCESTOR_DETACHED"))
    renderTask()
    await openTaskTab("Sessions")
    fireEvent.click(await screen.findByTestId("session-tree-detached-toggle"))
    fireEvent.click(screen.getByTestId("session-tree-reattach-d1"))
    expect((await screen.findByTestId("todo-detach-refusal-message")).textContent).toContain("still detached from Todo TSK-3")
  })
})

describe("rail Dispatch", () => {
  it("shows Dispatch when the gateway allows it, even beside a running session", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "running" })], dispatch: { allowed: true } }))
    renderTask()
    expect(await screen.findByTestId("rail-dispatch")).toBeTruthy()
  })

  it("replaces Dispatch with a line naming the holder, with Open and Detach", async () => {
    getTree.mockResolvedValue(tree({ roots: [node({ id: "s1", status: "idle" })], dispatch: { allowed: false, code: "EXISTING_EXECUTION", sessionId: "s1", reason: "held" } }))
    renderTask()
    const line = await screen.findByTestId("rail-dispatch-held")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
    expect(line.textContent).toContain("Held by Mason")
    fireEvent.click(within(line).getByTestId("rail-dispatch-held-detach"))
    await waitFor(() => expect(detach).toHaveBeenCalledWith("TSK-12", "s1", undefined))
    expect(within(line).getByTestId("rail-dispatch-held-open")).toBeTruthy()
  })

  it("says the gateway's reason when nothing holds it", async () => {
    getTree.mockResolvedValue(tree({ dispatch: { allowed: false, code: "START_DATE", reason: "Starts tomorrow" } }))
    renderTask()
    expect((await screen.findByTestId("rail-dispatch-held")).textContent).toBe("Starts tomorrow")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })
})

describe("comment marker", () => {
  it("marks a comment written by a detached root, and only that", async () => {
    getTree.mockResolvedValue(tree({ detached: [detachedRoot("d1")] }))
    const c = (id: string, sessionId: string) => ({ id, workItemId: "TSK-12", author: "mason", body: "hi", createdAt: "2026-07-23T08:00:00.000Z", editedAt: null, sessionId })
    getWorkItem.mockResolvedValue({ workItem: item("TSK-12"), spendUsd: 0, events: [], comments: { comments: [c("c1", "d1"), c("c2", "live")], total: 2 } })
    listComments.mockResolvedValue({ comments: [c("c1", "d1"), c("c2", "live")], total: 2 })
    renderTask()
    await openTaskTab("Comments")
    expect(await screen.findByTestId("comment-detached-d1")).toBeTruthy()
    expect(screen.queryByTestId("comment-detached-live")).toBeNull()
  })
})

describe("whisper", () => {
  const ev = (kind: string, detail: Record<string, unknown>) => ({ id: 1, kind, detail, actor: "operator", createdAt: "2026-07-23T08:00:00.000Z" }) as never
  it("words the detach and re-attach events", () => {
    expect(whisperOf(ev("session_detached", { employee: "mason", stopped: true })).text).toBe("detached mason's session and stopped it")
    expect(whisperOf(ev("session_detached", {})).text).toBe("detached a session")
    expect(whisperOf(ev("session_reattached", { employee: "mason" })).text).toBe("re-attached mason's session")
  })
})
