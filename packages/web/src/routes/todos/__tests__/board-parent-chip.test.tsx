import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { AssignTriggersContext } from "../board/assign-triggers"
import { BoardCard } from "../board/card"

/* A sub-Todo card's parent chip opens the Todo page's parent picker, so it can be moved to top level or under another Todo
 * from the board. The press is the chip's own: it neither opens the Todo nor lifts the card. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

let memberSession = false
vi.mock("@/hooks/use-principal", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/use-principal")>()
  return {
    ...actual,
    useMember: () => (memberSession ? { user: { id: "usr_me", email: "me@example.test", displayName: "Me" }, boards: [{ department: "platform", role: "collaborator" }] } : null),
    useBoardAbilities: () => (memberSession ? actual.abilitiesFor("collaborator") : null),
  }
})

const listWorkItems = vi.fn()
const reparentWorkItem = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      searchWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getWorkItemTrees: vi.fn().mockResolvedValue({ trees: {} }),
      getWorkItemTree: vi.fn().mockResolvedValue({ tree: { root: { id: "TSK-1", children: [{ id: "TSK-2", children: [] }] } } }),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [] }),
      reparentWorkItem: (...args: unknown[]) => reparentWorkItem(...args),
    },
  }
})

function todo(id: string, status: WorkItemStatusWire, parentId: string | null, title: string): WorkItemCompactWire {
  return {
    id, version: 1, title, status, assignee: null, department: "platform", source: "human", sourceRef: null, createdBy: "operator",
    parentId, rootId: parentId ?? id, depth: parentId ? 1 : 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-31T08:00:00.000Z", rank: null,
  } as WorkItemCompactWire
}

const ALL = [todo("TSK-1", "executing", null, "Ship the importer"), todo("TSK-2", "backlog", "TSK-1", "Design the schema"), todo("TSK-3", "backlog", null, "Tidy the docs")]

function serve(params: { status?: WorkItemStatusWire; rootsOnly?: boolean; limit?: number }): WorkItemListWire {
  // The picker's recent list asks for no status.
  const items = ALL.filter((item) => !params.status || item.status === params.status).filter((item) => !params.rootsOnly || item.parentId === null)
  return { workItems: items, total: items.length, nextOffset: null }
}

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/b/everything"]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<div data-testid="task-probe" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The chip on TSK-2's card, on the board with sub-Todos shown. */
async function chip() {
  renderBoard()
  await screen.findByTestId("board-card-TSK-1")
  fireEvent.click(screen.getByTestId("show-sub-todos"))
  return screen.findByTestId("board-parent-TSK-2")
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  clearBoardScrollCache()
  memberSession = false
  listWorkItems.mockImplementation((params) => Promise.resolve(serve(params)))
  reparentWorkItem.mockResolvedValue({ id: "TSK-2", parentId: null })
})

describe("a board card's parent chip", () => {
  it("opens the parent picker without opening the Todo, and moves the Todo to top level", async () => {
    fireEvent.click(await chip())

    expect(await screen.findByTestId("parent-picker")).toBeTruthy()
    expect(screen.getByTestId("parent-search")).toBeTruthy()
    expect(screen.queryByTestId("task-probe")).toBeNull()

    fireEvent.click(screen.getByTestId("parent-detach"))
    await waitFor(() => expect(reparentWorkItem).toHaveBeenCalledWith("TSK-2", null))
    await waitFor(() => expect(screen.queryByTestId("parent-picker")).toBeNull())
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("moves the Todo under another one picked from the list", async () => {
    fireEvent.click(await chip())

    fireEvent.click(await screen.findByTestId("parent-result-TSK-3"))
    await waitFor(() => expect(reparentWorkItem).toHaveBeenCalledWith("TSK-2", "TSK-3"))
  })

  it("closes on a second press and on Escape, which gives the chip its focus back", async () => {
    const trigger = await chip()

    fireEvent.click(trigger, { detail: 1 })
    await screen.findByTestId("parent-picker")
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger, { detail: 1 })
    expect(screen.queryByTestId("parent-picker")).toBeNull()

    fireEvent.click(trigger)
    await screen.findByTestId("parent-picker")
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByTestId("parent-picker")).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it("only names the parent for a board member, who cannot move Todos", () => {
    memberSession = true
    render(
      <AssignTriggersContext.Provider value>
        <QueryClientProvider client={new QueryClient()}>
          <BoardCard item={ALL[1]} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} flat parentChipId="TSK-1" />
        </QueryClientProvider>
      </AssignTriggersContext.Provider>,
    )
    expect(screen.getByTestId("board-parent-TSK-2").tagName).toBe("DIV")
  })
})
