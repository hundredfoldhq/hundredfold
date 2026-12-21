import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { clearComposerFocusRequests } from "../task-page/composer-focus"

/* Pinned (kept) Todos stay in front of unpinned ones in their column: on load, after a pin or an unpin, and
 * after any drag. A drop on the wrong side of the boundary lands on the boundary. Geometry is stubbed (jsdom
 * has no layout): cards are 100px tall, stacked from y=0 in the order the board draws them. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const listWorkItems = vi.fn()
const updateWorkItem = vi.fn()
const setWorkItemKept = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      setWorkItemKept: (...args: unknown[]) => setWorkItemKept(...args),
      setWorkItemStatus: vi.fn(),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      getWorkItemTree: vi.fn().mockRejectedValue(new Error("no tree")),
      getWorkItemTrees: vi.fn().mockResolvedValue({ trees: {} }),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({ departments: [], employees: [] }),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
    },
  }
})

function card(id: string, rank: number | null, kept = false): WorkItemCompactWire {
  return {
    id,
    version: 3,
    title: `Item ${id}`,
    status: "backlog",
    assignee: null,
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: id,
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z",
    rank,
    kept,
  }
}

let backlog: WorkItemCompactWire[] = []

/** The gateway's `order=kept`: pinned first, each group by rank. */
function listResponse(params: { status?: WorkItemStatusWire; order?: string }): WorkItemListWire {
  const items = params.status === "backlog"
    ? [...backlog].sort((a, b) => Number(b.kept === true) - Number(a.kept === true) || (a.rank ?? 0) - (b.rank ?? 0))
    : []
  return { workItems: items, total: items.length, nextOffset: null }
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
    </QueryClientProvider>,
  )
}

const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-board-card]")].map((el) => el.dataset.boardCard)

/** Column band at x 0..100, and every card 100px tall in drawn order. */
function stubGeometry() {
  const column = document.querySelector<HTMLElement>("[data-board-column='backlog']")!
  const body = column.querySelector<HTMLElement>(":scope > div:nth-of-type(2)")!
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 800, width: 100, height: 800, toJSON: () => ({}),
  } as DOMRect)
  document.querySelectorAll<HTMLElement>("[data-board-card]").forEach((el, i) => {
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      x: 0, y: i * 100, left: 0, top: i * 100, right: 100, bottom: i * 100 + 100, width: 100, height: 100, toJSON: () => ({}),
    } as DOMRect)
  })
}

async function dragTo(id: string, y: number) {
  const el = await screen.findByTestId(`board-card-${id}`)
  stubGeometry()
  fireEvent.pointerDown(el, { button: 0, clientX: 50, clientY: 50, pointerType: "mouse" })
  await act(async () => {
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, cancelable: true, clientX: 55, clientY: 60 }))
  })
  await act(async () => {
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, cancelable: true, clientX: 50, clientY: y }))
  })
  await act(async () => {
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, clientX: 50, clientY: y }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  clearComposerFocusRequests()
  clearBoardScrollCache()
  sessionStorage.clear()
  // The pinned Todo carries the HIGHEST rank number: rank alone would draw it last.
  backlog = [card("TSK-P", 5000, true), card("TSK-A", 1), card("TSK-B", 2), card("TSK-C", 3)]
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => Promise.resolve(listResponse(params)))
  updateWorkItem.mockResolvedValue({ workItem: card("TSK-X", 0) })
})

describe("a column's pinned group", () => {
  it("draws pinned Todos first however the ranks fall, and asks the gateway for pinned-first pages", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-P")
    expect(order()).toEqual(["TSK-P", "TSK-A", "TSK-B", "TSK-C"])
    expect(listWorkItems.mock.calls.map(([p]) => p).find((p) => p?.status === "backlog")?.order).toBe("kept")
  })

  it("an unpinned card dragged in front of a pinned one lands at the boundary, after the last pinned card", async () => {
    renderBoard()
    // y=10 is over the top half of the first card, the pinned one.
    await dragTo("TSK-C", 10)
    // Between the pinned group's end and TSK-A (rank 1): the neighbours are read in the unpinned group only,
    // so the pinned card's 5000 never enters the midpoint.
    await waitFor(() =>
      expect(updateWorkItem).toHaveBeenCalledWith("TSK-C", expect.objectContaining({ patch: { rank: 1 - 1024 }, expectedVersion: 3 })),
    )
  })

  it("an unpinned card dropped within the unpinned group still reorders there", async () => {
    renderBoard()
    // Between TSK-A (y 100..200) and TSK-B (200..300): above TSK-A's midpoint is false, above B's is false → after A.
    await dragTo("TSK-C", 210)
    await waitFor(() =>
      expect(updateWorkItem).toHaveBeenCalledWith("TSK-C", expect.objectContaining({ patch: { rank: 1.5 } })),
    )
  })

  it("a pinned card cannot be dragged below the unpinned ones, and reorders among the pinned", async () => {
    backlog = [card("TSK-P", 10, true), card("TSK-Q", 20, true), card("TSK-A", 1)]
    renderBoard()
    // Dropped below everything: the end of the pinned group, after TSK-Q.
    await dragTo("TSK-P", 790)
    await waitFor(() =>
      expect(updateWorkItem).toHaveBeenCalledWith("TSK-P", expect.objectContaining({ patch: { rank: 20 + 1024 } })),
    )
    expect(updateWorkItem).toHaveBeenCalledTimes(1)
  })

  it("a pinned card dropped back into the pinned group's own end is no change", async () => {
    backlog = [card("TSK-P", 10, true), card("TSK-A", 1)]
    renderBoard()
    await dragTo("TSK-P", 790)
    await act(async () => {})
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("pinning moves a Todo into the pinned group (by rank there); unpinning moves it back among the unpinned by rank", async () => {
    setWorkItemKept.mockImplementation(async (id: string, kept: boolean) => {
      backlog = backlog.map((it) => (it.id === id ? { ...it, kept } : it))
      return { kept }
    })
    renderBoard()
    await screen.findByTestId("board-card-TSK-P")
    fireEvent.click((await screen.findAllByLabelText("Keep TSK-C on Home"))[0])
    await waitFor(() => expect(order()).toEqual(["TSK-C", "TSK-P", "TSK-A", "TSK-B"]))
    expect(setWorkItemKept).toHaveBeenCalledWith("TSK-C", true)

    fireEvent.click((await screen.findAllByLabelText("Kept on Home — remove TSK-P from Home"))[0])
    await waitFor(() => expect(order()).toEqual(["TSK-C", "TSK-A", "TSK-B", "TSK-P"]))
    expect(setWorkItemKept).toHaveBeenCalledWith("TSK-P", false)
  })
})
