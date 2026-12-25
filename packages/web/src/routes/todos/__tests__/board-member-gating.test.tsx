import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"
import type { BoardRole } from "@/lib/accounts-api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"

type Principal = { kind: "operator" } | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: BoardRole }[] }
let principal: Principal = { kind: "operator" }
let nullCost = false
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, hasAccounts: true, principal } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))
vi.mock("@/components/people/share-board-button", () => ({
  ShareBoardButton: ({ mode, ownRole }: { mode: string; ownRole?: string }) => <button data-testid="board-share">{mode}:{ownRole ?? ""}</button>,
}))

// A tree as the contract pins it for a member: every cost figure is null; the status counts are numbers for everyone.
function treeFor(id: string) {
  const none = principal.kind === "member" || nullCost
  return { root: { id, children: [], status: "backlog" }, totals: { backlog: 1 }, spendUsd: none ? null : 0 }
}

const createWorkItem = vi.fn()
const listWorkItems = vi.fn()
const listMovedOffBoard = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listMovedOffBoard: (...args: unknown[]) => listMovedOffBoard(...args),
      getWorkItemTree: async (id: string) => ({ tree: treeFor(id) }),
      getWorkItemTrees: async (ids: string[]) => ({ trees: Object.fromEntries(ids.map((id) => [id, treeFor(id)])) }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [{ slug: "platform", prefix: "PLT", createdAt: "", todoCount: 1 }] }),
      getOrg: async () => ({ departments: ["platform"], employees: [] }),
      createWorkItem: (...args: unknown[]) => createWorkItem(...args),
    },
  }
})

const card: WorkItemCompactWire = {
  id: "PLT-1", version: 2, title: "A person's Todo", status: "backlog", assignee: null, department: "platform", source: "connector", sourceRef: null,
  createdBy: "user:me", parentId: null, rootId: "PLT-1", depth: 0, dueAt: null, labels: [], blocked: false, updatedAt: "2026-07-23T08:00:00.000Z", rank: null,
} as WorkItemCompactWire

function memberOf(role: BoardRole): Principal {
  return { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role }] }
}

function Address() {
  return <span data-testid="address">{decodeURIComponent(useLocation().search)}</span>
}

function renderBoard(path = "/todos/b/platform") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <Routes><Route path="/todos/b/:board" element={<TodoBoardPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  nullCost = false
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  listMovedOffBoard.mockResolvedValue({ workItems: [], total: 0, nextOffset: null })
  listWorkItems.mockImplementation(async (params: { status?: string }) =>
    params.status === "backlog" ? { workItems: [card], total: 1, nextOffset: null } : { workItems: [], total: 0, nextOffset: null })
})

describe("the board for a member", () => {
  it("offers a viewer the cards and nothing to change", async () => {
    principal = memberOf("viewer")
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("todo-new")).toBeNull()
    expect(screen.queryByTestId("board-share")).toBeNull()
    // The board's menu holds its link and nothing that changes the department.
    fireEvent.pointerDown(screen.getByTestId("department-board-menu"), { button: 0, pointerType: "mouse" })
    fireEvent.click(screen.getByTestId("department-board-menu"))
    expect(await screen.findByTestId("board-copy-link")).toBeTruthy()
    expect(screen.queryByTestId("department-archive")).toBeNull()
    expect(screen.queryByTestId("board-open-tab")).toBeNull()
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    expect(screen.queryByTestId("tree-add-subtask")).toBeNull()
    expect(screen.queryByTestId("keep-toggle-PLT-1")).toBeNull()
    // What a Todo has cost is the operator's to see.
    expect(screen.getByTestId("board-card-PLT-1").textContent).not.toMatch(/\$\d/)
    // The backlog column's own add affordance and the filter row are the operator's too.
    expect(screen.queryByTestId("board-quick-add-backlog")).toBeNull()
    expect(screen.queryByTestId("todos-filters")).toBeNull()
  })

  it("lets a collaborator file a Todo, unassigned, on the board they are looking at", async () => {
    principal = memberOf("collaborator")
    createWorkItem.mockResolvedValue({ workItem: { ...card, id: "PLT-2" } })
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("board-share")).toBeNull()
    fireEvent.click(screen.getByTestId("todo-new"))
    fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "Ship the thing" } })
    fireEvent.click(screen.getByTestId("member-new-todo-create"))
    await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
    // No assignee, schedule or labels: the dialog does not ask, and nothing else rides along.
    expect(createWorkItem).toHaveBeenCalledWith({ title: "Ship the thing", department: "platform" })
  })

  it("gives a board owner Share, in member mode with their role", async () => {
    principal = memberOf("owner")
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.getByTestId("board-share").textContent).toBe("member:owner")
  })

  it("leaves the operator's board exactly as it was: add, move and archive all present", async () => {
    principal = { kind: "operator" }
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.getByTestId("todo-new")).toBeTruthy()
    expect(screen.getByTestId("department-board-menu")).toBeTruthy()
    expect(screen.getByTestId("board-share").textContent).toBe("operator:")
    // The control the viewer test asserts absent is really there for the operator, so that absence is not a stale test id.
    expect(screen.getByTestId("todos-filters")).toBeTruthy()
    expect(screen.getByTestId("board-card-PLT-1").textContent).toMatch(/\$0\.00/)
    expect(screen.getByTestId("board-quick-add-backlog")).toBeTruthy()
  })

  it("shows no cost, and does not fall over, when a tree reports none (null spend)", async () => {
    principal = { kind: "operator" }
    nullCost = true
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    // Until the tree lands the card holds its height with $0.00; once it says null there is no cost to show.
    await waitFor(() => expect(screen.getByTestId("board-card-PLT-1").textContent).not.toMatch(/\$\d/))
  })

  it("shows what left the board in its own group, each card saying only that it moved", async () => {
    principal = memberOf("collaborator")
    const moved = { ...card, id: "PLT-7", title: "Asked for, now elsewhere", department: null, movedToAnotherBoard: true } as WorkItemCompactWire
    listMovedOffBoard.mockResolvedValue({ workItems: [moved], total: 1, nextOffset: null })
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    const group = await screen.findByTestId("moved-off-board")
    expect(group.textContent).toContain("Moved off this board")
    expect(group.textContent).toContain("Asked for, now elsewhere")
    expect(screen.getByTestId("board-moved-PLT-7").textContent).toBe("Moved to another board")
    // The board's own card is not marked, and the moved one is not among the board's columns.
    expect(screen.queryByTestId("board-moved-PLT-1")).toBeNull()
    expect(group.contains(screen.getByTestId("board-card-PLT-1"))).toBe(false)
    // Asked for this board's own list, not a list for every board.
    expect(listMovedOffBoard).toHaveBeenCalledWith("platform", expect.anything())
  })

  it("has no group while nothing has moved, and the operator never asks for one", async () => {
    principal = memberOf("viewer")
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("moved-off-board")).toBeNull()
    expect(listMovedOffBoard).toHaveBeenCalled()
    listMovedOffBoard.mockClear()
    principal = { kind: "operator" }
    renderBoard()
    await waitFor(() => expect(screen.getAllByTestId("board-card-PLT-1").length).toBeGreaterThan(0))
    expect(listMovedOffBoard).not.toHaveBeenCalled()
  })
})

describe("a member and a filtered link", () => {
  const address = () => screen.getByTestId("address").textContent
  type Sent = { status?: string; match?: { field: string; values: string[] }[] }
  const sentFields = () => listWorkItems.mock.calls.map(([params]) => params as Sent).filter((params) => params.status === "backlog").at(-1)?.match?.map((entry) => entry.field) ?? []

  it.each(["project=platform:billing", "priority=1", "q=export", "status=backlog"])("says what %s leaves showing and offers to clear it", async (query) => {
    principal = memberOf("collaborator")
    renderBoard(`/todos/b/platform?${query}`)
    expect(await screen.findByTestId("board-scope-count")).toBeTruthy()
    // The row wraps, so a phone keeps the button on screen (jsdom lays nothing out: the class is what can be held).
    expect(screen.getByTestId("board-member-clear-filters").parentElement!.className).toContain("flex-wrap")
    fireEvent.click(screen.getByTestId("board-member-clear-filters"))
    await waitFor(() => expect(address()).toBe(""))
    expect(screen.queryByTestId("board-member-clear-filters")).toBeNull()
    expect(screen.queryByTestId("todos-filters")).toBeNull()
  })

  it("is not remembered, so the plain board is whole again", async () => {
    principal = memberOf("collaborator")
    const linked = renderBoard("/todos/b/platform?priority=1")
    await screen.findByTestId("board-card-PLT-1")
    expect(sentFields()).toEqual(["priority"])
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
    linked.unmount()
    listWorkItems.mockClear()
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(address()).toBe("")
    expect(sentFields()).toEqual([])
  })

  it("frees a member whose browser already remembers one", async () => {
    principal = memberOf("collaborator")
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "project=platform:billing&priority=1")
    renderBoard()
    await screen.findByTestId("board-card-PLT-1")
    expect(address()).toBe("")
    expect(sentFields()).toEqual([])
    expect(screen.queryByTestId("board-member-clear-filters")).toBeNull()
    // What is stored is neither read nor written.
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("project=platform:billing&priority=1")
  })

  it("leaves the operator's board without the button", async () => {
    principal = { kind: "operator" }
    renderBoard("/todos/b/platform?priority=1")
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("board-member-clear-filters")).toBeNull()
  })
})
