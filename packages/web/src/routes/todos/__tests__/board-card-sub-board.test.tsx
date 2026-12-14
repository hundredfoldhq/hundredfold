import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { clearBoardScrollCache } from "../board/board-route"
import TodosTabView from "../board/todos-tab-view"
import { TodoBoardTabContext } from "@/components/chat/file-open-context"
import { clearTodosTabLocationMemory } from "../board/todos-tab-location"

/* "View as board" from a card, on the boards a person actually reaches: the Todos tab of the chat layout (desktop and
 * phone), where the route is the chat's. The routed board has its own file (board-card-menu.test.tsx). */

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const preload = vi.hoisted(() => vi.fn())
vi.mock("../board/sub-board-dialog-lazy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../board/sub-board-dialog-lazy")>()),
  preloadSubBoardDialog: preload,
}))

const listWorkItems = vi.fn()
const getWorkItemTrees = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 2 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [] }),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
      setWorkItemStatus: vi.fn(),
      updateWorkItem: vi.fn(),
    },
  }
})
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: vi.fn().mockResolvedValue({ sprints: [] }) } }
})

function compact(id: string, status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id, version: 1, title: `Item ${id}`, status, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-31T08:00:00.000Z", rank: null,
  }
}

/** TSK-3 has a sub-Todo; TSK-4 has none. */
function tree(item: WorkItemCompactWire, children: number): WorkItemTreeWire {
  return {
    root: { ...item, rank: null, body: null, priority: 2, rounds: 0, budgetUsd: null, createdAt: item.updatedAt, closedAt: null, children: [] },
    totals: { [item.status]: 1, ...(children ? { backlog: children } : {}) },
    spendUsd: 0,
  }
}

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function Probe() {
  const { pathname, search, key } = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <span data-testid="where" data-path={`${pathname}${search}`} data-key={key} />
      <button type="button" data-testid="history-back" onClick={() => navigate(-1)} />
    </>
  )
}

/** The tab inside the chat route (/chat), one entry after another page, so a back that leaves the board is visible. */
function renderTab(pinTab: ((todoId: string) => boolean) | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/before", "/chat"]} initialIndex={1}>
        <Probe />
        <Routes>
          <Route
            path="/chat"
            element={
              <>
                {/* The same Todo on another board that is also on the page, ahead of this one in the document. */}
                <div data-testid="other-board"><button type="button" data-board-card="TSK-3">other copy</button></div>
                <TodoBoardTabContext.Provider value={pinTab}>
                  <TodosTabView />
                </TodoBoardTabContext.Provider>
              </>
            }
          />
          <Route path="/before" element={<span />} />
          <Route path="/" element={<span />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const originalMatchMedia = window.matchMedia
function setViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 700px)" ? mobile : false,
      media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  clearBoardScrollCache()
  clearTodosTabLocationMemory()
  setViewport(false)
  rows = { backlog: [compact("TSK-4", "backlog")], executing: [compact("TSK-3", "executing")] }
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire; needsAttentionFor?: string }) => {
    const items = params.needsAttentionFor ? [] : rows[params.status!] ?? []
    return Promise.resolve({ workItems: items, total: items.length, nextOffset: null, totals: { [params.status!]: items.length } } as WorkItemListWire)
  })
  getWorkItemTrees.mockImplementation((ids: string[]) => {
    const items = Object.values(rows).flat().filter((item): item is WorkItemCompactWire => !!item)
    return Promise.resolve({ trees: Object.fromEntries(ids.map((id) => [id, tree(items.find((item) => item.id === id)!, id === "TSK-3" ? 1 : 0)])) })
  })
})
afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})


async function chooseViewAsBoard(id: string) {
  await screen.findByTestId(`board-card-${id}`)
  await waitFor(() => expect(screen.getByTestId(`board-rollup-${id}`)).toBeTruthy())
  fireEvent.contextMenu(screen.getByTestId(`board-card-${id}`), { clientX: 120, clientY: 90 })
  fireEvent.click(await screen.findByTestId("board-card-view-board"))
}

async function chooseOnPhone(id: string) {
  await screen.findByTestId(`board-card-${id}`)
  await waitFor(() => expect(screen.getByTestId(`board-rollup-${id}`)).toBeTruthy())
  fireEvent.pointerDown(screen.getByTestId(`board-move-${id}`), { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByTestId(`board-move-${id}`))
  const row = await screen.findByTestId(`board-view-board-${id}`)
  // Fetched as the menu opens, before the tap that chooses the row.
  expect(preload).toHaveBeenCalled()
  fireEvent.click(row)
}

describe("View as board in the Todos tab", () => {
  it("opens the sub-board as a todo-board tab: no pop-up, and no history entry of its own", async () => {
    const pin = vi.fn(() => true)
    renderTab(pin)
    const key = () => screen.getByTestId("where").getAttribute("data-key")
    await screen.findByTestId("board-card-TSK-3")
    const before = key()

    await chooseViewAsBoard("TSK-3")

    await waitFor(() => expect(pin).toHaveBeenCalledWith("TSK-3"))
    expect(pin).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.queryByTestId("sub-board-loading")).toBeNull()
    // Focusing the tab is the layout's move (it keeps the address); the card pushes nothing of its own.
    expect(key()).toBe(before)
  })

  it("on a phone (390px), opens the same tab from the Move to menu, never a full-screen dialog", async () => {
    setViewport(true)
    const pin = vi.fn(() => true)
    renderTab(pin)
    await chooseOnPhone("TSK-3")
    await waitFor(() => expect(pin).toHaveBeenCalledWith("TSK-3"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByTestId("where").getAttribute("data-path")).toBe("/chat")
  })

  it("draws nothing even if the layout's opener says no", async () => {
    const pin = vi.fn(() => false)
    renderTab(pin)
    await chooseViewAsBoard("TSK-3")
    await waitFor(() => expect(pin).toHaveBeenCalledWith("TSK-3"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(screen.getByTestId("where").getAttribute("data-path")).toBe("/chat")
  })

  it("with no layout to ask, asks the chat route for the tab by its one-shot address, a push that Back undoes", async () => {
    renderTab(null)
    await chooseViewAsBoard("TSK-3")
    await waitFor(() => expect(screen.getByTestId("where").getAttribute("data-path")).toBe("/?open=todo-board:TSK-3"))
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(screen.getByTestId("history-back"))
    await waitFor(() => expect(screen.getByTestId("where").getAttribute("data-path")).toBe("/chat"))
  })

  it("has no row on a card without sub-Todos", async () => {
    renderTab()
    await screen.findByTestId("board-card-TSK-4")
    await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
    fireEvent.contextMenu(screen.getByTestId("board-card-TSK-4"), { clientX: 120, clientY: 90 })
    await screen.findByTestId("board-card-menu")
    expect(screen.queryByTestId("board-card-view-board")).toBeNull()
  })
})
