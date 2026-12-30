import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemCompactWire, type WorkItemStatusWire } from "@/lib/api"
import { answerCascadeClose } from "@/test/cascade-close"
import { canUndoDone } from "../board/can-undo-done"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { CascadeCloseHost } from "../cascade-close-host"

/* The board's "moved to Done" message takes the close back: Undo puts the Todo in the status it had, whichever that was,
 * through the same status write as any other move, marked as the undo of a close. */

vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal: { kind: "operator" }, authState: { accountsEnabled: true, hasAccounts: true, principal: { kind: "operator" } } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const setWorkItemStatus = vi.fn()
const updateWorkItem = vi.fn()
const getWorkItemTrees = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: ({ status }: { status: WorkItemStatusWire }) => {
        const items = todos.filter((todo) => todo.status === status)
        return Promise.resolve({ workItems: items, total: items.length, nextOffset: null })
      },
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      getWorkItemTree: (id: string) => Promise.resolve({ tree: { root: { id, children: [] }, totals: {}, spendUsd: 0 } }),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({ departments: [], employees: [] }),
    },
  }
})
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: vi.fn().mockResolvedValue({ sprints: [] }) } }
})

function compact(id: string, status: WorkItemStatusWire, rank: number | null = null): WorkItemCompactWire {
  return {
    id, version: 3, title: `Item ${id}`, status, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z", rank,
  }
}

/** What the gateway holds: a move it accepts is what the next read returns. */
let todos: WorkItemCompactWire[] = []

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  todos = [
    compact("TSK-1", "backlog"),
    compact("TSK-3", "executing"),
    compact("TSK-4", "in_review", 10), compact("TSK-5", "in_review", 20), compact("TSK-6", "in_review", 30),
    compact("TSK-8", "blocked"),
  ]
  getWorkItemTrees.mockResolvedValue({ trees: {} })
  setWorkItemStatus.mockImplementation((id: string, status: WorkItemStatusWire) => {
    todos = todos.map((todo) => (todo.id === id ? { ...todo, status, version: (todo.version ?? 0) + 1 } : todo))
    return Promise.resolve({ workItem: todos.find((todo) => todo.id === id), escalated: false })
  })
})

function renderBoard() {
  // The stack outlives the board, as it does in the app, so what the board takes back with it can be seen.
  render(<Notices />)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CascadeCloseHost />
      <MemoryRouter initialEntries={["/todos/b/platform"]}>
        <Routes><Route path="/todos/b/:board" element={<TodoBoardPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function moveFromMenu(id: string, to: WorkItemStatusWire) {
  fireEvent.contextMenu(await screen.findByTestId(`board-card-${id}`), { clientX: 120, clientY: 90 })
  const row = await screen.findByTestId(`board-card-move-${to}`)
  await waitFor(() => expect(row.getAttribute("aria-disabled")).toBeNull())
  fireEvent.click(row)
}

const undoButton = () => screen.queryByRole("button", { name: "Undo" })
const cardsIn = (column: WorkItemStatusWire) =>
  [...screen.getByTestId(`board-column-${column}`).querySelectorAll("[data-board-card]")].map((card) => card.getAttribute("data-board-card"))

describe("Undo on the board's moved to Done message", () => {
  it("puts a Todo closed from review back in review, in its own place, and writes no rank", async () => {
    renderBoard()
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")
    await waitFor(() => expect(cardsIn("in_review")).toEqual(["TSK-4", "TSK-6"]))

    fireEvent.click(undoButton()!)

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenLastCalledWith("TSK-5", "in_review", undefined, { undoClose: true }))
    await screen.findByText("TSK-5 moved to In review")
    expect(cardsIn("in_review")).toEqual(["TSK-4", "TSK-5", "TSK-6"])
    expect(undoButton()).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it.each([
    ["TSK-1", "backlog", "To do"], ["TSK-3", "executing", "In progress"], ["TSK-8", "blocked", "Blocked"],
  ] as const)("puts %s, closed from %s, back in %s and stays on the board", async (id, status, label) => {
    renderBoard()
    await moveFromMenu(id, "done")
    await screen.findByText(`${id} moved to Done`)

    fireEvent.click(undoButton()!)

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenLastCalledWith(id, status, undefined, { undoClose: true }))
    await screen.findByText(`${id} moved to ${label}`)
    expect(cardsIn(status)).toEqual([id])
  })

  it("leaves the Todo done and says why when the gateway refuses the undo", async () => {
    renderBoard()
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")
    setWorkItemStatus.mockRejectedValueOnce(new ApiError(409, "Todo changed since you closed it"))

    fireEvent.click(undoButton()!)

    await screen.findByText("Todo changed since you closed it")
    await waitFor(() => expect(cardsIn("in_review")).toEqual(["TSK-4", "TSK-6"]))
    expect(undoButton()).toBeNull()
  })

  it("closes for good when it is not pressed", async () => {
    renderBoard()
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")
    expect(undoButton()).toBeTruthy()
    expect(setWorkItemStatus.mock.calls).toEqual([["TSK-5", "done"]])
  })

  it("does not offer it on a move to any other status", async () => {
    renderBoard()
    await moveFromMenu("TSK-1", "in_review")
    await screen.findByText("TSK-1 moved to In review")
    expect(undoButton()).toBeNull()
  })

  it("offers it when the close took open sub-Todos with it", async () => {
    getWorkItemTrees.mockResolvedValue({
      trees: { "TSK-5": { root: { id: "TSK-5", status: "in_review", children: [{ id: "TSK-9", status: "backlog", children: [] }] }, totals: { in_review: 1, backlog: 1 }, spendUsd: 0 } },
    })
    renderBoard()
    await screen.findByTestId("board-rollup-TSK-5")
    await moveFromMenu("TSK-5", "done")
    await answerCascadeClose("confirm")
    await screen.findByText("TSK-5 moved to Done")
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenLastCalledWith("TSK-5", "in_review", undefined, { undoClose: true }))
  })

  it("leaves with the board it was offered on, which is the one it would move the Todo on", async () => {
    const board = renderBoard()
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")

    board.unmount()

    expect(undoButton()).toBeNull()
    expect(screen.queryByText("TSK-5 moved to Done")).toBeNull()
  })

  it("goes once the same Todo is moved again, so it cannot override the later move", async () => {
    renderBoard()
    fireEvent.click(await screen.findByTestId("board-closed-rail"))
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")
    await moveFromMenu("TSK-5", "backlog")
    await screen.findByText("TSK-5 moved to To do")
    expect(undoButton()).toBeNull()
  })

  it("goes as that later move is asked for, before the gateway has answered it", async () => {
    renderBoard()
    fireEvent.click(await screen.findByTestId("board-closed-rail"))
    await moveFromMenu("TSK-5", "done")
    await screen.findByText("TSK-5 moved to Done")
    setWorkItemStatus.mockReturnValueOnce(new Promise(() => {}))

    await moveFromMenu("TSK-5", "backlog")

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledTimes(2))
    expect(undoButton()).toBeNull()
  })
})

describe("canUndoDone", () => {
  it("gives a board member only the reopen the gateway allows them, to backlog", () => {
    expect(canUndoDone("backlog", { member: true })).toBe(true)
    expect(canUndoDone("in_review", { member: true })).toBe(false)
    expect(canUndoDone("in_review", { member: false })).toBe(true)
  })
})
