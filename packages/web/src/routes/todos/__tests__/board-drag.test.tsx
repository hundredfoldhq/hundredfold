import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage, { TodoBoard } from "../board/board-page"
import { TodosTabLocationProvider } from "../board/todos-tab-location"
import { clearBoardScrollCache } from "../board/board-route"
import { clearComposerFocusRequests, takeComposerFocus } from "../task-page/composer-focus"
import { titleOf } from "@/test/board-card"
import { TodoOpenContext, type OpenTodo } from "@/components/chat/file-open-context"

/* Slice 6 — drag legality applied to the DOM (states mock specimen 4): on
 * lift, illegal target columns recede to 38% and render no slot; a drop on a
 * live column commits the transition through the operator surface. Geometry is
 * stubbed per column (jsdom has no layout). */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const listWorkItems = vi.fn()
const setWorkItemStatus = vi.fn()
const updateWorkItem = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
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

function compact(id: string, status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id,
    version: 3,
    title: `Item ${id}`,
    status,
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
    rank: null,
  }
}

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function listResponse(params: { status?: WorkItemStatusWire }): WorkItemListWire {
  const items = rows[params.status!] ?? []
  return { workItems: items, total: items.length, nextOffset: null }
}

/** Column x-ranges the geometry stub serves: each visible column body gets a
 *  100px-wide band in registration order. */
function stubColumnGeometry() {
  const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-board-column]"))
  sections.forEach((section, i) => {
    const body = section.querySelector<HTMLElement>(":scope > div:nth-of-type(2)")
    if (!body) return
    const left = i * 100
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({
      x: left, y: 0, left, top: 0, right: left + 100, bottom: 800, width: 100, height: 800,
      toJSON: () => ({}),
    } as DOMRect)
  })
  return sections.map((s) => s.dataset.boardColumn)
}

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
  return event
}

function TaskProbe() {
  const { todoId } = useParams()
  const location = useLocation()
  return (
    <div data-testid="task-probe" data-todo={todoId} data-state={JSON.stringify(location.state ?? {})} />
  )
}

/** `openTab` set renders the board as the chat layout's Todos tab does, with its hand-off. */
function renderBoard(openTab: OpenTodo | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <TodoOpenContext.Provider value={openTab}>
        <MemoryRouter initialEntries={["/todos/b/platform"]}>
          <Routes>
            <Route
              path="/todos/b/:board"
              element={openTab ? <TodosTabLocationProvider><TodoBoard embedded /></TodosTabLocationProvider> : <TodoBoardPage />}
            />
            <Route path="/todos/:todoId" element={<TaskProbe />} />
          </Routes>
        </MemoryRouter>
      </TodoOpenContext.Provider>
    </QueryClientProvider>,
  )
}

async function dragToBlocked() {
  const card = await screen.findByTestId("board-card-TSK-3")
  const order = stubColumnGeometry()
  const blockedX = order.indexOf("blocked") * 100 + 50
  fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
  await act(async () => {
    window.dispatchEvent(pointer("pointermove", 220, 50))
  })
  await act(async () => {
    window.dispatchEvent(pointer("pointermove", blockedX, 50))
  })
  await act(async () => {
    window.dispatchEvent(pointer("pointerup", blockedX, 50))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  clearComposerFocusRequests()
  clearBoardScrollCache()
  sessionStorage.clear()
  rows = {
    backlog: [compact("TSK-1", "backlog")],
    executing: [compact("TSK-3", "executing")],
    in_review: [compact("TSK-4", "in_review")],
  }
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => Promise.resolve(listResponse(params)))
})

describe("lifting a card", () => {
  it("lifts from a press on the title, which is stretched over the whole card, but not from the pin inside it", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-4")
    stubColumnGeometry()

    // The pin is its own control: a press that starts on it is not a drag.
    fireEvent.pointerDown(within(card).getByTestId("keep-toggle-TSK-4"), { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 230, 60))
    })
    expect(screen.queryByTestId("board-drag-slot")).toBeNull()
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 230, 60))
    })

    // A real press lands on the title's stretched layer, not on the card itself.
    fireEvent.pointerDown(titleOf(card), { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50))
    })
    expect(screen.getByTestId("board-column-backlog").style.opacity).toBe("0.38")
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 220, 50))
    })
  })

  it("keeps ⌘/Ctrl + arrows reordering from the focused title", async () => {
    updateWorkItem.mockResolvedValue({ workItem: { ...compact("TSK-1", "backlog"), version: 4 } })
    rows.backlog = [{ ...compact("TSK-1", "backlog"), rank: 1024 }, { ...compact("TSK-2", "backlog"), rank: 2048 }]
    renderBoard()
    const title = titleOf(await screen.findByTestId("board-card-TSK-1"))
    title.focus()
    fireEvent.keyDown(title, { key: "ArrowDown", ctrlKey: true })
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-1", expect.objectContaining({ patch: { rank: 3072 } })))
  })
})

describe("board drag legality", () => {
  it("dims illegal columns at 38% on lift and renders no slot in them", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-4") // in_review
    stubColumnGeometry()

    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50)) // beyond threshold → lift
    })

    // From in_review: backlog is an illegal manual target, so it recedes;
    // In progress stays live, since sending the work back is the review bounce.
    expect(screen.getByTestId("board-column-backlog").style.opacity).toBe("0.38")
    expect(screen.getByTestId("board-column-executing").style.opacity).not.toBe("0.38")

    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 220, 50))
    })
  })

  it("renders the slot in a hovered legal column and commits the transition on drop", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "in_review") }, escalated: false })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    const order = stubColumnGeometry()
    const reviewIndex = order.indexOf("in_review")
    const reviewX = reviewIndex * 100 + 50

    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", reviewX, 50))
    })
    expect(screen.getByTestId("board-drag-slot")).toBeTruthy()
    expect(screen.getByTestId("board-column-in_review").contains(screen.getByTestId("board-drag-slot"))).toBe(true)

    await act(async () => {
      window.dispatchEvent(pointer("pointerup", reviewX, 50))
    })
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "in_review"))
  })

  it("writes the landing rank after an accepted cross-column drop (F3 — refetch never reorders it)", async () => {
    rows.in_review = [{ ...compact("TSK-4", "in_review"), rank: 2048 }]
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "in_review"), version: 4 }, escalated: false })
    updateWorkItem.mockResolvedValue({ workItem: { ...compact("TSK-3", "in_review"), version: 5 } })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    const order = stubColumnGeometry()
    const reviewX = order.indexOf("in_review") * 100 + 50

    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", reviewX, 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", reviewX, 50))
    })

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "in_review"))
    // The rank PATCH uses the rankBetween neighbours at the landing slot
    // (below TSK-4 @2048 → 2048+1024) and the version the transition returned.
    await waitFor(() =>
      expect(updateWorkItem).toHaveBeenCalledWith("TSK-3", expect.objectContaining({
        patch: { rank: 3072 },
        expectedVersion: 4,
      })),
    )
  })

  it("a drop into Blocked sends no reason and opens the task page, asking for its comment composer", async () => {
    rows.blocked = [compact("TSK-9", "blocked")] // materialize the Blocked column
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "blocked"), version: 4 }, escalated: false })
    updateWorkItem.mockResolvedValue({ workItem: { ...compact("TSK-3", "blocked"), version: 5 } })
    renderBoard()
    await dragToBlocked()

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "blocked"))
    // The move carries no note: the blocker is a comment, written on the task page.
    expect(setWorkItemStatus.mock.calls[0]).toHaveLength(2)
    const probe = await screen.findByTestId("task-probe")
    expect(probe.dataset.todo).toBe("TSK-3")
    expect(JSON.parse(probe.dataset.state!)).toEqual({ fromBoard: "platform" })
    expect(takeComposerFocus("TSK-3")).toBe(true)
  })

  it("a drop into Blocked still asks for the composer when the Todo opens as a chat tab, which drops route state", async () => {
    rows.blocked = [compact("TSK-9", "blocked")]
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "blocked"), version: 4 }, escalated: false })
    updateWorkItem.mockResolvedValue({ workItem: { ...compact("TSK-3", "blocked"), version: 5 } })
    const openTab = vi.fn<OpenTodo>(() => true)
    renderBoard(openTab)
    await dragToBlocked()

    await waitFor(() => expect(openTab).toHaveBeenCalledWith("TSK-3", null))
    expect(screen.queryByTestId("task-probe")).toBeNull()
    expect(takeComposerFocus("TSK-3")).toBe(true)
  })

  it("an ordinary drop asks for nothing", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "in_review") }, escalated: false })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    const order = stubColumnGeometry()
    const x = order.indexOf("in_review") * 100 + 50
    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => { window.dispatchEvent(pointer("pointermove", 220, 50)) })
    await act(async () => { window.dispatchEvent(pointer("pointermove", x, 50)) })
    await act(async () => { window.dispatchEvent(pointer("pointerup", x, 50)) })

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "in_review"))
    expect(takeComposerFocus("TSK-3")).toBe(false)
  })

  it("does not commit anything when dropped over dead space", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    stubColumnGeometry()

    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 5000, 50)) // outside every column
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 5000, 50))
    })
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("a legal-but-empty exception column materializes on lift (states mock §6) and folds back after", async () => {
    renderBoard() // no blocked rows anywhere
    const card = await screen.findByTestId("board-card-TSK-3") // executing
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue({
      x: 200, y: 0, left: 200, top: 0, right: 300, bottom: 72, width: 100, height: 72,
      toJSON: () => ({}),
    } as DOMRect)
    stubColumnGeometry()
    expect(screen.queryByTestId("board-column-blocked")).toBeNull()

    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 220, 50)) // lift
    })
    // Blocked is a legal drop from executing — it appears.
    expect(screen.getByTestId("board-column-blocked")).toBeTruthy()
    for (const column of document.querySelectorAll<HTMLElement>("[data-board-column]")) {
      expect(column.style.flex).toBe("0 0 100px")
    }

    await act(async () => {
      window.dispatchEvent(pointer("pointermove", 5000, 50))
    })
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 5000, 50)) // dropped nowhere
    })
    expect(screen.queryByTestId("board-column-blocked")).toBeNull()
  })

  it("a plain click never lifts — it opens the card", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    stubColumnGeometry()
    fireEvent.pointerDown(card, { button: 0, clientX: 210, clientY: 40, pointerType: "mouse" })
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", 210, 40))
    })
    expect(screen.queryByTestId("board-drag-slot")).toBeNull()
    expect(setWorkItemStatus).not.toHaveBeenCalled()
  })
})
