import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemCompactWire, type WorkItemListWire, type WorkItemStatusWire } from "@/lib/api"
import type { SprintWire } from "@/lib/sprint-api"
import TodoBoardPage from "../board/board-page"
import { CascadeCloseHost } from "../cascade-close-host"
import "@/test/preload-dialogs"
import { answerCascadeClose } from "@/test/cascade-close"
import { cardDispatchRow } from "../board/dispatch-row"
import { useDispatchWorkItem } from "../board/use-board"
import { clearBoardScrollCache } from "../board/board-route"
import { titleOf } from "@/test/board-card"

/* Right-click a card on the board: the menu of what the board can do with it
 * (Open, Keep on Home, a move to any column it can legally go to, a sprint),
 * its default browser menu suppressed on cards only, and the same refusals as
 * the drag and the phone's Move to… menu. */

type Principal = { kind: "operator" } | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: string }[] }
let principal: Principal = { kind: "operator" }
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, hasAccounts: true, principal } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const listWorkItems = vi.fn()
const setWorkItemStatus = vi.fn()
const updateWorkItem = vi.fn()
const keepWorkItem = vi.fn()
const dispatchTodo = vi.fn()
const scheduleDispatch = vi.fn()
const getWorkItemTrees = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      setWorkItemKept: (...args: unknown[]) => keepWorkItem(...args),
      dispatchTodo: (...args: unknown[]) => dispatchTodo(...args),
      scheduleDispatch: (...args: unknown[]) => scheduleDispatch(...args),
      // A card the board holds no tree for has its menu read the Todo's own: these have no sub-Todos.
      getWorkItemTree: vi.fn((id: string) => Promise.resolve({ tree: { root: { id, children: [] }, totals: {}, spendUsd: 0 } })),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({ departments: [], employees: [] }),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
    },
  }
})


const sprintApi = vi.hoisted(() => ({ listSprints: vi.fn(), setWorkItemSprint: vi.fn() }))
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, ...sprintApi } }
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

function sprint(id: string, name: string, status: SprintWire["status"]): SprintWire {
  return { id, name, status, goal: null, startsAt: null, endsAt: null, createdAt: "2026-10-01T09:00:00.000Z", startedAt: null, closedAt: null, open: 0, total: 0 }
}

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function listResponse(params: { status?: WorkItemStatusWire }): WorkItemListWire {
  const items = rows[params.status!] ?? []
  return { workItems: items, total: items.length, nextOffset: null }
}

function TaskProbe() {
  const { todoId } = useParams()
  return <div data-testid="task-probe" data-todo={todoId} />
}

function HistoryProbe() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return (
    <>
      <span data-testid="location" data-where={`${pathname}${search}`} />
      <button type="button" data-testid="history-back" onClick={() => navigate(-1)} />
    </>
  )
}

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <CascadeCloseHost />
      <MemoryRouter initialEntries={["/todos/b/platform"]}>
        <HistoryProbe />
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<TaskProbe />} />
          <Route path="/" element={<span data-testid="chat-route" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

function setViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 700px)" ? mobile : false,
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
const originalMatchMedia = window.matchMedia

/** A right-click on `element`; false when the page cancelled the browser's own menu. */
const rightClick = (element: Element) => fireEvent.contextMenu(element, { clientX: 120, clientY: 90 })
const menuOf = async () => within(await screen.findByTestId("board-card-menu"))

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  principal = { kind: "operator" }
  setViewport(false)
  rows = {
    backlog: [compact("TSK-1", "backlog")],
    executing: [compact("TSK-3", "executing")],
    in_review: [compact("TSK-4", "in_review")],
  }
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => Promise.resolve(listResponse(params)))
  getWorkItemTrees.mockResolvedValue({ trees: {} })
  sprintApi.listSprints.mockResolvedValue({ sprints: [sprint("spr_aaaaaaaaaaaa", "Sprint 1", "active"), sprint("spr_cccccccccccc", "Sprint 0", "closed")] })
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

/** Cards whose Todo has sub-Todos: the roll-up the board fetches for its cards says so. */
function withSubTodos(...ids: string[]) {
  getWorkItemTrees.mockImplementation((asked: string[]) =>
    Promise.resolve({ trees: Object.fromEntries(asked.filter((id) => ids.includes(id)).map((id) => [id, subTree(id)])) }),
  )
}
function subTree(id: string) {
  return {
    root: { id, status: "executing", children: [{ id: `${id}-1`, status: "backlog", children: [] }] },
    totals: { executing: 1, backlog: 1 },
    spendUsd: 0,
  }
}

describe("right-clicking a card on the board", () => {
  it("opens the card's menu in place of the browser's, and leaves the rest of the board's right-click alone", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")

    expect(rightClick(card)).toBe(false)
    const menu = await menuOf()
    expect(menu.getByText("TSK-3")).toBeTruthy()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    // Every column but the one it is in. The card's own legal moves are the rows: In review would have no To do.
    await waitFor(() => expect(screen.getByTestId("board-card-move-done").getAttribute("aria-disabled")).toBeNull())
    const moves = screen.getAllByTestId(/^board-card-move-/).map((row) => row.textContent)
    expect(moves).toEqual(["Move to To do", "Move to Blocked", "Move to In review", "Move to Done", "Move to Cancelled"])
    // The page behind it did not open.
    expect(screen.queryByTestId("task-probe")).toBeNull()

    // Not on a card: the browser's own menu.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    expect(rightClick(screen.getByTestId("todo-board-scroll"))).toBe(true)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })

  it("closes on Escape and on a press outside it", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    rightClick(screen.getByTestId("board-card-TSK-4"))
    await menuOf()
    fireEvent.pointerDown(document.body)
    fireEvent.mouseDown(document.body)
    fireEvent.pointerUp(document.body)
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
  })

  it("moves the card to Done on Move to Done, without a reload, and says so", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "done"), version: 4 }, escalated: false })
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()
    await waitFor(() => expect(screen.getByTestId("board-card-move-done").getAttribute("aria-disabled")).toBeNull())

    fireEvent.click(screen.getByTestId("board-card-move-done"))

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "done"))
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toBe("TSK-3 moved to Done"))
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("puts the card back and says why when the gateway refuses the move", async () => {
    setWorkItemStatus.mockRejectedValue(new ApiError(409, "Todo changed since you opened it"))
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()

    fireEvent.click(screen.getByTestId("board-card-move-in_review"))

    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toMatch(/Todo changed since you opened it/))
    expect(screen.getByTestId("board-column-executing").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true)
  })

  const withOpenSubTask = () =>
    getWorkItemTrees.mockResolvedValue({
      trees: {
        "TSK-3": {
          root: { id: "TSK-3", status: "executing", children: [{ id: "TSK-9", status: "executing", children: [] }, { id: "TSK-10", status: "done", children: [] }] },
          totals: { executing: 2, done: 1 },
          spendUsd: 0,
        },
      },
    })
  const openMenuOnTreeCard = async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
    rightClick(card)
    await menuOf()
  }

  it("offers a close over open sub-tasks, naming how many it also closes, and closes them with it", async () => {
    withOpenSubTask()
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-3", "done"), version: 4 }, escalated: false })
    await openMenuOnTreeCard()

    const done = screen.getByRole("menuitem", { name: /Move to Done/ })
    expect(done.getAttribute("aria-disabled")).toBeNull()
    expect(done.textContent).toContain("also closes 1 open sub-Todo")
    fireEvent.click(done)
    // Nothing moves until the dialog is answered.
    await screen.findByTestId("cascade-close-dialog")
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    await answerCascadeClose("confirm")

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "done", undefined, { cascade: true }))
    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toBe("TSK-3 moved to Done"))
  })

  it("changes nothing when the menu is dismissed instead of choosing the close", async () => {
    withOpenSubTask()
    await openMenuOnTreeCard()
    expect(screen.getByRole("menuitem", { name: /Move to Done/ }).textContent).toContain("also closes 1 open sub-Todo")

    fireEvent.keyDown(screen.getByTestId("board-card-menu"), { key: "Escape" })

    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    expect(screen.getByTestId("board-column-executing").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true)
  })

  it("leaves the card and its sub-Todos untouched when the confirmation is cancelled", async () => {
    withOpenSubTask()
    await openMenuOnTreeCard()

    fireEvent.click(screen.getByRole("menuitem", { name: /Move to Done/ }))
    await answerCascadeClose("cancel")

    await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    expect(screen.getByTestId("board-column-executing").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true)
  })

  it("puts the card back and says why when the gateway refuses the cascade close", async () => {
    withOpenSubTask()
    setWorkItemStatus.mockRejectedValue(new ApiError(409, "Todo changed since you opened it"))
    await openMenuOnTreeCard()

    fireEvent.click(screen.getByRole("menuitem", { name: /Move to Done/ }))
    await answerCascadeClose("confirm")

    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toMatch(/Todo changed since you opened it/))
    expect(screen.getByTestId("board-column-executing").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true)
  })

  it("keeps Cancelled gated over open sub-tasks, there is no cascade for it", async () => {
    withOpenSubTask()
    await openMenuOnTreeCard()
    const cancelled = screen.getByRole("menuitem", { name: /Move to Cancelled/ })
    expect(cancelled.getAttribute("aria-disabled")).toBe("true")
    expect(cancelled.textContent).toContain("1 sub-Todo still open")
    fireEvent.click(cancelled)
    expect(setWorkItemStatus).not.toHaveBeenCalled()
  })

  it("leaves a card in Review without a way back to To do, as the drag does", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-4"))
    await menuOf()
    expect(screen.queryByTestId("board-card-move-backlog")).toBeNull()
    expect(screen.getByTestId("board-card-move-done")).toBeTruthy()
  })

  it("opens the task from Open", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-open"))
    await waitFor(() => expect(screen.getByTestId("task-probe").getAttribute("data-todo")).toBe("TSK-3"))
  })

  it("keeps a Todo on Home from Keep on Home", async () => {
    keepWorkItem.mockResolvedValue({ kept: true })
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-keep"))
    await waitFor(() => expect(keepWorkItem).toHaveBeenCalledWith("TSK-3", true))
  })

  it("moves the card between sprints from the same menu, offering open sprints only", async () => {
    sprintApi.setWorkItemSprint.mockResolvedValue({})
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()

    const sprintRow = await screen.findByTestId("sprint-card-move-spr_aaaaaaaaaaaa")
    expect(screen.queryByTestId("sprint-card-move-spr_cccccccccccc")).toBeNull()
    fireEvent.click(sprintRow)
    await waitFor(() => expect(sprintApi.setWorkItemSprint).toHaveBeenCalledWith("TSK-3", "spr_aaaaaaaaaaaa"))
  })

  it("opens from the keyboard on a focused card, with the first row focused", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    titleOf(card).focus()
    fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
    const menu = await menuOf()
    await waitFor(() => expect(menu.getByTestId("board-card-open")).toBe(document.activeElement))
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    // Focus is back on the card the menu was opened from, not lost to the page.
    await waitFor(() => expect(document.activeElement).toBe(titleOf(card)))
  })

  it("puts focus on the card in its new column after a move chosen from the keyboard", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: { ...compact("TSK-1", "executing"), version: 4 }, escalated: false })
    updateWorkItem.mockResolvedValue({ workItem: { ...compact("TSK-1", "executing"), version: 5 } })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-1")
    titleOf(card).focus()
    fireEvent.keyDown(titleOf(card), { key: "ContextMenu" })
    await menuOf()

    fireEvent.click(screen.getByTestId("board-card-move-executing"))

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-1", "executing"))
    await waitFor(() => {
      const moved = screen.getByTestId("board-card-TSK-1")
      expect(screen.getByTestId("board-column-executing").contains(moved)).toBe(true)
      expect(document.activeElement).toBe(titleOf(moved))
    })
  })

  it("closes when the card leaves the board under it, rather than offering moves for a card that is gone", async () => {
    const { client } = renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    await menuOf()

    rows.executing = []
    await act(async () => { await client.invalidateQueries() })

    await waitFor(() => expect(screen.queryByTestId("board-card-TSK-3")).toBeNull())
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
  })

  it("is on the phone's board too, without the sprint rows the phone has no way to use", async () => {
    setViewport(true)
    renderBoard()
    expect(rightClick(await screen.findByTestId("board-card-TSK-3"))).toBe(false)
    await menuOf()
    expect(screen.getByTestId("board-card-move-done")).toBeTruthy()
    expect(screen.queryByTestId("sprint-card-move-none")).toBeNull()
  })

  it("is not offered to a board member, who has none of the operator's board controls", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-3")
    await act(async () => {})
    expect(rightClick(card)).toBe(true)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })

  describe("View as board", () => {
    it("is a row of the menu for a Todo that has sub-Todos, and asks the chat route for that Todo's board tab", async () => {
      withSubTodos("TSK-3")
      renderBoard()
      const card = await screen.findByTestId("board-card-TSK-3")
      await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
      rightClick(card)
      const menu = await menuOf()
      // Next to Open (and the auto-dispatch row), before the moves.
      const labels = menu.getAllByRole("menuitem").map((row) => row.textContent)
      expect(labels.slice(0, 3)).toEqual(["Open", "Turn auto-dispatch off", "View as board"])

      fireEvent.click(menu.getByTestId("board-card-view-board"))

      // The routed board has no layout round it: the one-shot address opens the tab there, and it is never a pop-up.
      await waitFor(() => expect(screen.getByTestId("location").getAttribute("data-where")).toBe("/?open=todo-board:TSK-3"))
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(screen.queryByTestId("task-probe")).toBeNull()
      // A push: Back returns to the board.
      fireEvent.click(screen.getByTestId("history-back"))
      await waitFor(() => expect(screen.getByTestId("location").getAttribute("data-where")).toBe("/todos/b/platform"))
    })

    it("is not a row for a Todo with no sub-Todos", async () => {
      withSubTodos("TSK-3")
      renderBoard()
      const card = await screen.findByTestId("board-card-TSK-4")
      await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
      rightClick(card)
      const menu = await menuOf()
      expect(menu.getByTestId("board-card-open")).toBeTruthy()
      expect(menu.queryByTestId("board-card-view-board")).toBeNull()
      expect(screen.queryByText("View as board")).toBeNull()
    })

    it("opens from the keyboard the same way", async () => {
      withSubTodos("TSK-3")
      renderBoard()
      const card = await screen.findByTestId("board-card-TSK-3")
      await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
      titleOf(card).focus()
      fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
      fireEvent.click((await menuOf()).getByTestId("board-card-view-board"))
      await waitFor(() => expect(screen.getByTestId("location").getAttribute("data-where")).toBe("/?open=todo-board:TSK-3"))
      expect(screen.queryByRole("dialog")).toBeNull()
    })

    it("is not in the phone's Move to… menu for a Todo without sub-Todos, and is for one with: never a full-screen dialog", async () => {
      setViewport(true)
      withSubTodos("TSK-3")
      renderBoard()
      await screen.findByTestId("board-card-TSK-3")
      await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())

      await openMoveMenu("TSK-4")
      expect(screen.queryByTestId("board-view-board-TSK-4")).toBeNull()
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })

      await openMoveMenu("TSK-3")
      fireEvent.click(await screen.findByTestId("board-view-board-TSK-3"))
      await waitFor(() => expect(screen.getByTestId("location").getAttribute("data-where")).toBe("/?open=todo-board:TSK-3"))
      expect(screen.queryByRole("dialog")).toBeNull()
    })

    it("is not offered to a board member, even for a Todo with sub-Todos", async () => {
      principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }
      withSubTodos("TSK-3")
      renderBoard()
      const card = await screen.findByTestId("board-card-TSK-3")
      await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-3")).toBeTruthy())
      expect(rightClick(card)).toBe(true)
      expect(screen.queryByTestId("board-card-menu")).toBeNull()
      expect(screen.queryByTestId("board-view-board-TSK-3")).toBeNull()
    })
  })
})

async function openMoveMenu(id: string) {
  const trigger = await screen.findByTestId(`board-move-${id}`)
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  fireEvent.click(trigger)
  await screen.findByRole("menu")
}

describe("Dispatch later on a card's menu", () => {
  const openFlyout = async () => {
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = await menuOf()
    // A flyout opens from its entry with the Right key, as the assign entries' do (a bare click on it is a toggle React Aria may close again).
    const entry = menu.getByTestId("board-card-dispatch-later")
    act(() => entry.focus())
    fireEvent.keyDown(entry, { key: "ArrowRight" })
    const flyout = await screen.findByTestId("board-card-dispatch-later-flyout")
    await within(flyout).findByTestId("board-card-dispatch-later-pick")
    return flyout
  }

  it("opens a flyout of the picker's quick times, 1am among them, and schedules the one chosen", async () => {
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-1", at: "x" })
    renderBoard()
    const flyout = within(await openFlyout())
    for (const id of ["hour", "tomorrow", "midnight", "1am"]) expect(flyout.getByTestId(`board-card-dispatch-later-${id}`)).toBeTruthy()
    expect(flyout.getByTestId("board-card-dispatch-later-1am").textContent).toMatch(/^1am(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2}, 01:00$/)
    expect(flyout.getByTestId("board-card-dispatch-later-pick")).toBeTruthy()

    const row1am = flyout.getByTestId("board-card-dispatch-later-1am")
    fireEvent.click(row1am)
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
    const [id, at] = scheduleDispatch.mock.calls[0]
    expect(id).toBe("TSK-1")
    const when = new Date(at as string)
    expect([when.getHours(), when.getMinutes()]).toEqual([1, 0])
    expect(when.getTime()).toBeGreaterThan(Date.now())
    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toMatch(/^TSK-1: dispatch scheduled for /))
  })

  it("opens the date and time picker from Pick date & time…, and schedules what is confirmed", async () => {
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-1", at: "x" })
    renderBoard()
    fireEvent.click(within(await openFlyout()).getByTestId("board-card-dispatch-later-pick"))
    expect(await screen.findByTestId("board-card-dispatch-later-dialog", {}, { timeout: 8000 })).toBeTruthy()
    expect(screen.getByTestId("card-dispatch-time")).toBeTruthy()
    fireEvent.click(screen.getByTestId("card-dispatch-preset-1am"))
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
    expect(new Date(scheduleDispatch.mock.calls[0][1] as string).getHours()).toBe(1)
    await waitFor(() => expect(screen.queryByTestId("board-card-dispatch-later-dialog")).toBeNull())
  })

  it("is offered on a backlog Todo only", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    const menu = await menuOf()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    expect(menu.queryByTestId("board-card-dispatch-later")).toBeNull()
  })

  it("is not offered on a Todo on a personal board", async () => {
    rows = { backlog: [{ ...compact("TSK-1", "backlog"), personalBoard: true }] }
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = await menuOf()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    expect(menu.queryByTestId("board-card-dispatch-later")).toBeNull()
  })

  it("is one row that opens the picker on a phone, where there is no hover for a flyout", async () => {
    setViewport(true)
    scheduleDispatch.mockResolvedValue({ scheduled: true, workItemId: "TSK-1", at: "x" })
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    fireEvent.click((await menuOf()).getByTestId("board-card-dispatch-later"))
    expect(await screen.findByTestId("board-card-dispatch-later-dialog")).toBeTruthy()
    expect(screen.queryByTestId("board-card-dispatch-later-flyout")).toBeNull()
    fireEvent.click(screen.getByTestId("card-dispatch-preset-1am"))
    await waitFor(() => expect(scheduleDispatch).toHaveBeenCalledTimes(1))
  })
})

describe("Dispatch on a card's menu", () => {
  const dispatched = { workItemId: "TSK-1", sessionId: "ses-1", status: "running", reused: false }

  it("offers Dispatch right after Open on a Todo that can start, and starts it as the Todo page's button does", async () => {
    dispatchTodo.mockImplementation(async (id: string) => {
      // The gateway links the Dispatcher and the Todo moves to In progress; the board's refetch then shows it.
      rows = { backlog: [], executing: [compact(id, "executing"), ...(rows.executing ?? [])] }
      return dispatched
    })
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = await menuOf()
    const labels = menu.getAllByRole("menuitem").map((row) => row.textContent)
    expect(labels.slice(0, 5)).toEqual(["Open", "Dispatch", "Dispatch later", "Turn auto-dispatch off", "Keep on Home"])

    fireEvent.click(menu.getByTestId("board-card-dispatch"))

    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-1"))
    expect(dispatchTodo).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      const moved = screen.getByTestId("board-card-TSK-1")
      expect(screen.getByTestId("board-column-executing").contains(moved)).toBe(true)
    })
    expect(screen.getByTestId("board-callout").textContent).toBe("TSK-1: Dispatcher started")
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("offers it on a blocked and an in-review Todo too, as the Todo page does", async () => {
    rows = { blocked: [compact("TSK-2", "blocked")], in_review: [compact("TSK-4", "in_review")] }
    renderBoard()
    for (const id of ["TSK-2", "TSK-4"]) {
      rightClick(await screen.findByTestId(`board-card-${id}`))
      expect((await menuOf()).getByTestId("board-card-dispatch")).toBeTruthy()
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
      await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    }
  })

  it("offers none on a Todo that is already running", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-3"))
    const menu = await menuOf()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    expect(menu.queryByTestId("board-card-dispatch")).toBeNull()
  })

  it("offers none on a closed Todo, and shows one whose start date is ahead disabled, with when it starts", () => {
    const now = Date.parse("2026-11-20T12:00:00.000Z")
    expect(cardDispatchRow(compact("TSK-9", "done"), false, now)).toBeNull()
    expect(cardDispatchRow(compact("TSK-9", "cancelled"), false, now)).toBeNull()
    expect(cardDispatchRow(compact("TSK-9", "executing"), false, now)).toBeNull()
    expect(cardDispatchRow(compact("TSK-9", "backlog"), false, now)).toEqual({ disabled: false })
    expect(cardDispatchRow({ ...compact("TSK-9", "backlog"), startAt: "2026-11-19T00:00:00.000Z" }, false, now)).toEqual({ disabled: false })
    expect(cardDispatchRow({ ...compact("TSK-9", "backlog"), startAt: "2026-12-24T00:00:00.000Z", startDateOnly: true }, false, now)).toEqual({ disabled: true, reason: "Starts Dec 24" })
    expect(cardDispatchRow(compact("TSK-9", "backlog"), true, now)).toEqual({ disabled: true, reason: "Starting Dispatcher…" })
  })

  it("shows a Todo that starts later disabled, with the reason, and does not dispatch it", async () => {
    const later = new Date(Date.now() + 30 * 86_400_000).toISOString()
    rows = { backlog: [{ ...compact("TSK-1", "backlog"), startAt: later, startDateOnly: true }] }
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const row = (await menuOf()).getByTestId("board-card-dispatch")
    expect(row.getAttribute("aria-disabled") ?? row.getAttribute("data-disabled")).not.toBeNull()
    expect(row.textContent).toMatch(/^DispatchStarts [A-Z][a-z]{2} \d{1,2}$/)
    fireEvent.click(row)
    expect(dispatchTodo).not.toHaveBeenCalled()
  })

  it("is not offered to a board member, whose board has no card menu", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-1")
    await act(async () => {})
    expect(rightClick(card)).toBe(true)
    expect(screen.queryByTestId("board-card-dispatch")).toBeNull()
  })

  it("shows the gateway's refusal in the board's callout and leaves the card where it is", async () => {
    dispatchTodo.mockRejectedValue(new ApiError(409, "Todo TSK-1 is already being worked by someone"))
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-dispatch"))
    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toContain("already being worked"))
    expect(screen.getByTestId("board-column-backlog").contains(screen.getByTestId("board-card-TSK-1"))).toBe(true)
  })

  it("dispatches once from the keyboard, and returns focus to the card", async () => {
    dispatchTodo.mockImplementation(async (id: string) => {
      // The card changes column when the board next reads, a while after the menu has closed.
      await new Promise((resolve) => setTimeout(resolve, 80))
      rows = { backlog: [], executing: [compact(id, "executing"), ...(rows.executing ?? [])] }
      return dispatched
    })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-1")
    titleOf(card).focus()
    fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
    const menu = await menuOf()
    await waitFor(() => expect(menu.getByTestId("board-card-open")).toBe(document.activeElement))
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" })
    await waitFor(() => expect(menu.getByTestId("board-card-dispatch")).toBe(document.activeElement))
    fireEvent.keyDown(document.activeElement!, { key: "Enter" })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter" })

    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      const moved = screen.getByTestId("board-card-TSK-1")
      expect(screen.getByTestId("board-column-executing").contains(moved)).toBe(true)
      expect(document.activeElement).toBe(titleOf(moved))
    })
    expect(dispatchTodo).toHaveBeenCalledTimes(1)
  })

  it("returns focus to the card on this board when the same Todo is also on another board earlier in the page", async () => {
    dispatchTodo.mockImplementation(async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 80))
      rows = { backlog: [], executing: [compact(id, "executing"), ...(rows.executing ?? [])] }
      return dispatched
    })
    const other = document.createElement("div")
    other.innerHTML = '<button data-board-card="TSK-1">other copy</button>'
    document.body.prepend(other)
    try {
      renderBoard()
      const card = await screen.findByTestId("board-card-TSK-1")
      titleOf(card).focus()
      fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
      const menu = await menuOf()
      await waitFor(() => expect(menu.getByTestId("board-card-open")).toBe(document.activeElement))
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" })
      await waitFor(() => expect(menu.getByTestId("board-card-dispatch")).toBe(document.activeElement))
      fireEvent.keyDown(document.activeElement!, { key: "Enter" })

      await waitFor(() => {
        const moved = screen.getByTestId("board-card-TSK-1")
        expect(screen.getByTestId("board-column-executing").contains(moved)).toBe(true)
        expect(document.activeElement).toBe(titleOf(moved))
      })
    } finally {
      other.remove()
    }
  })

  it("shows the row disabled while the Todo's dispatch is still in flight", async () => {
    let finish: (value: typeof dispatched) => void = () => {}
    dispatchTodo.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-dispatch"))
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    rightClick(screen.getByTestId("board-card-TSK-1"))
    const row = (await menuOf()).getByTestId("board-card-dispatch")
    expect(row.textContent).toContain("Starting Dispatcher")
    fireEvent.click(row)
    expect(dispatchTodo).toHaveBeenCalledTimes(1)
    await act(async () => finish(dispatched))
  })
})

describe("useDispatchWorkItem", () => {
  it("dispatches a Todo once for two presses in the same tick, and again once the first has settled", async () => {
    const finishers = new Map<string, (value: { workItemId: string; sessionId: string; status: string; reused: boolean }) => void>()
    dispatchTodo.mockImplementation((id: string) => new Promise((resolve) => { finishers.set(id, resolve) }))
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useDispatchWorkItem(() => {}), { wrapper })

    act(() => {
      result.current.dispatch("TSK-1")
      result.current.dispatch("TSK-1")
    })
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledTimes(1))
    expect([...result.current.pending]).toEqual(["TSK-1"])
    // Another Todo is its own dispatch.
    act(() => result.current.dispatch("TSK-2"))
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledTimes(2))

    await act(async () => finishers.get("TSK-1")!({ workItemId: "TSK-1", sessionId: "s", status: "running", reused: false }))
    await waitFor(() => expect(result.current.pending.has("TSK-1")).toBe(false))
    act(() => result.current.dispatch("TSK-1"))
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledTimes(3))
  })
})
