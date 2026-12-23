import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { answerCascadeClose } from "@/test/cascade-close"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { CascadeCloseHost } from "../cascade-close-host"

/* The board fetches sub-Todo trees for only some of its cards, and may not have them yet, or at all. A card with no tree
 * must not read as a card with no open sub-Todos: its menu, its "Move to…" and a drag read the Todo's own tree. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const setWorkItemStatus = vi.fn()
const getWorkItemTree = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (params: { status?: WorkItemStatusWire }) => Promise.resolve(serve(params)),
      getWorkItemTrees: () => Promise.resolve({ trees: {} }),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      getWorkItems: () => Promise.resolve({ workItems: [] }),
      getDepartments: () => Promise.resolve({ departments: [] }),
      getOrg: () => Promise.resolve({ departments: [], employees: [] }),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
    },
  }
})

function compact(id: string, status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id, version: 3, title: `Item ${id}`, status, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z", rank: null,
  }
}

/** The board's cards: the one under test, and one already in Done so that column is there to drop on. */
function serve(params: { status?: WorkItemStatusWire }): WorkItemListWire {
  const items = [compact("TSK-3", "blocked"), compact("TSK-7", "done")].filter((item) => item.status === params.status)
  return { workItems: items, total: items.length, nextOffset: null }
}

type Child = { status: WorkItemStatusWire; children?: Child[] }

/** TSK-3's own tree, as the gateway gives it, with these sub-Todos. */
function treeWith(...children: Child[]): { tree: WorkItemTreeWire } {
  const node = (child: Child, id: string): unknown => ({ id, status: child.status, children: (child.children ?? []).map((below, i) => node(below, `${id}-${i}`)) })
  return { tree: { root: node({ status: "blocked", children }, "TSK-3"), totals: {}, spendUsd: 0 } as WorkItemTreeWire }
}

/** A tree read the test answers when it chooses. */
function heldRead() {
  let answer!: (tree: { tree: WorkItemTreeWire }) => void
  getWorkItemTree.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  return (tree: { tree: WorkItemTreeWire }) => act(async () => answer(tree))
}

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/b/platform"]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
        </Routes>
      </MemoryRouter>
      <CascadeCloseHost />
    </QueryClientProvider>,
  )
}

const originalMatchMedia = window.matchMedia

function setViewport(phone: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: phone && query === "(max-width: 700px)",
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  clearBoardScrollCache()
  setViewport(false)
  getWorkItemTree.mockResolvedValue(treeWith({ status: "executing" }))
  setWorkItemStatus.mockImplementation((id: string, status: WorkItemStatusWire) =>
    Promise.resolve({ workItem: { ...compact(id, status), version: 4 }, escalated: false }))
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
  vi.restoreAllMocks()
})

const ROWS = {
  "card menu": {
    open: async () => {
      fireEvent.contextMenu(await screen.findByTestId("board-card-TSK-3"))
      await screen.findByTestId("board-card-menu")
    },
    row: (status: WorkItemStatusWire) => screen.getByTestId(`board-card-move-${status}`),
    phone: false,
  },
  "Move to… menu": {
    open: async () => {
      const trigger = await screen.findByTestId("board-move-TSK-3")
      fireEvent.pointerDown(trigger, { pointerType: "touch", button: 0, pointerId: 1 })
      fireEvent.pointerUp(trigger, { pointerType: "touch", button: 0, pointerId: 1 })
      fireEvent.click(trigger)
      await screen.findByRole("menu")
    },
    row: (status: WorkItemStatusWire) => screen.getByTestId(`board-move-TSK-3-${status}`),
    phone: true,
  },
}

describe.each(Object.entries(ROWS))("the %s on a card the board holds no tree for", (_name, menu) => {
  const open = async () => {
    setViewport(menu.phone)
    renderBoard()
    await menu.open()
  }
  const disabled = (status: WorkItemStatusWire) => menu.row(status).getAttribute("aria-disabled")

  it("offers Done as the close that takes its open sub-Todos, and asks first", async () => {
    await open()
    await waitFor(() => expect(menu.row("done").textContent).toContain("also closes 1 open sub-task"))
    expect(getWorkItemTree).toHaveBeenCalledWith("TSK-3")
    expect(menu.row("cancelled").textContent).toContain("1 sub-task still open")

    fireEvent.click(menu.row("done"))
    await screen.findByTestId("cascade-close-dialog")
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    await answerCascadeClose("confirm")

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "done", undefined, { cascade: true }))
  })

  it("holds Done and Cancelled, and only those, until the sub-Todos are read", async () => {
    const answer = heldRead()
    await open()

    expect(disabled("done")).not.toBeNull()
    expect(disabled("cancelled")).not.toBeNull()
    expect(menu.row("done").textContent).toContain("Checking sub-tasks…")
    expect(disabled("in_review")).toBeNull()

    await answer(treeWith())
    await waitFor(() => expect(disabled("done")).toBeNull())
    expect(disabled("cancelled")).toBeNull()
  })

  it("keeps Done held, and says why, when the sub-Todos cannot be read", async () => {
    getWorkItemTree.mockRejectedValue(new Error("offline"))
    await open()

    await waitFor(() => expect(menu.row("done").textContent).toContain("Sub-tasks could not be read"))
    expect(disabled("done")).not.toBeNull()
  })

  it("offers a plain Done when only a sub-Todo's own sub-Todo is open, as the Todo page does", async () => {
    getWorkItemTree.mockResolvedValue(treeWith({ status: "done", children: [{ status: "executing" }] }))
    await open()
    await waitFor(() => expect(disabled("done")).toBeNull())

    expect(menu.row("done").textContent).not.toContain("also closes")
    fireEvent.click(menu.row("done"))
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "done"))
  })
})

describe("dragging a card the board holds no tree for", () => {
  /** Gives each column a 100px band, jsdom having no layout, lifts TSK-3 and holds it over Done. */
  async function liftOverDone() {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    fireEvent.click(screen.getByTestId("board-closed-rail"))
    await screen.findByTestId("board-closed-list")
    let doneX = 0
    document.querySelectorAll<HTMLElement>("[data-board-column]").forEach((section, i) => {
      const closed = section.dataset.boardColumn === "closed"
      const body = closed ? screen.getByTestId("board-closed-list").querySelector<HTMLElement>("div")! : section.querySelector<HTMLElement>(":scope > div:nth-of-type(2)")!
      if (closed) doneX = i * 100 + 50
      vi.spyOn(body, "getBoundingClientRect").mockReturnValue({ left: i * 100, right: i * 100 + 100, top: 0, bottom: 800, width: 100, height: 800 } as DOMRect)
    })
    fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 5 })
    act(() => { window.dispatchEvent(new MouseEvent("pointermove", { clientX: doneX, clientY: 300 })) })
  }
  const drop = () => act(async () => { window.dispatchEvent(new MouseEvent("pointerup")) })

  it("refuses a plain drop into Done when the card has an open sub-Todo", async () => {
    await liftOverDone()
    await waitFor(() => expect(getWorkItemTree).toHaveBeenCalledWith("TSK-3"))
    await drop()

    expect(setWorkItemStatus).not.toHaveBeenCalled()
  })

  it("does not take a drop into Done before the sub-Todos are read", async () => {
    heldRead()
    await liftOverDone()
    await drop()

    expect(setWorkItemStatus).not.toHaveBeenCalled()
  })

  it("takes the drop once the read finds nothing open, without the pointer having to move again", async () => {
    const answer = heldRead()
    await liftOverDone()
    await answer(treeWith({ status: "done" }))
    await drop()

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "done"))
  })
})
