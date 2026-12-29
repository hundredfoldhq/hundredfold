import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { boardScopeParams } from "../board/use-board"
import { loadShowSubTodos } from "../board/show-sub-todos"
import { titleOf } from "@/test/board-card"

/* The main board's "Show sub-Todos" switch: off it lists roots only (today's board); on, the same query drops its
 * roots-only limit, so sub-Todos at every depth are cards of their own in the column their status names, each with a crumb
 * naming its parent. The choice is a per-device view preference that survives a reload, and every filter still applies. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

// A member's session (the restricted board view) is switched on per test.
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
const setWorkItemStatus = vi.fn()
const getWorkItemTrees = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 4 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [] }),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      updateWorkItem: vi.fn(),
    },
  }
})

function todo(id: string, status: WorkItemStatusWire, parentId: string | null, title: string, extra: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire {
  return {
    id, version: 1, title, status, assignee: null, department: "platform", source: "human", sourceRef: null, createdBy: "operator",
    parentId, rootId: "TSK-1", depth: parentId === null ? 0 : parentId === "TSK-1" ? 1 : 2, dueAt: null, labels: [], blocked: status === "blocked",
    updatedAt: "2026-07-31T08:00:00.000Z", rank: null, ...extra,
  } as WorkItemCompactWire
}

const label = [{ id: "lbl_1", name: "api", color: null }] as unknown as WorkItemCompactWire["labels"]
// TSK-1 (root) → TSK-2 → TSK-4 (grandchild, in review), TSK-3; TSK-5 is another root. Roots TSK-1, TSK-2 and TSK-4 carry the "api" label.
const ROOT = todo("TSK-1", "executing", null, "Ship the importer", { labels: label })
const CHILD = todo("TSK-2", "backlog", "TSK-1", "Design the schema", { labels: label })
const SIBLING = todo("TSK-3", "executing", "TSK-1", "Write the migration")
const GRANDCHILD = todo("TSK-4", "in_review", "TSK-2", "Pick the column types", { labels: label })
const OTHER_ROOT = todo("TSK-5", "backlog", null, "Tidy the docs")
const ALL = [ROOT, CHILD, SIBLING, GRANDCHILD, OTHER_ROOT]

type Params = { status?: WorkItemStatusWire; rootsOnly?: boolean; rootDepartment?: string; match?: { field: string; values: string[] }[] }
const labelOf = (params: Params) => params.match?.find((entry) => entry.field === "label")?.values[0]
function serve(params: Params): WorkItemListWire {
  const items = ALL
    .filter((item) => item.status === params.status)
    .filter((item) => !params.rootsOnly || item.parentId === null)
    .filter((item) => !params.rootDepartment || item.department === params.rootDepartment)
    .filter((item) => !labelOf(params) || item.labels?.some((l) => l.name === labelOf(params)))
  return { workItems: items, total: items.length, nextOffset: null }
}

function TaskProbe() {
  const { todoId } = useParams()
  return <div data-testid="task-probe" data-todo={todoId} />
}

function renderBoard(path = "/todos/b/everything") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<TaskProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function setViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 700px)" ? mobile : false,
      media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })
}
const originalMatchMedia = window.matchMedia

/** The params of every board read since the last clear, for one status. */
const callsFor = (status: WorkItemStatusWire) =>
  listWorkItems.mock.calls.map((call) => call[0] as Params).filter((params) => params.status === status)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  memberSession = false
  sessionStorage.clear()
  clearBoardScrollCache()
  setViewport(false)
  listWorkItems.mockImplementation((params: Params) => Promise.resolve(serve(params)))
  getWorkItemTrees.mockResolvedValue({ trees: {} })
})
afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

const toggle = () => screen.getByTestId("show-sub-todos")
const cardIds = () => Array.from(document.querySelectorAll("[data-board-card]")).map((card) => card.getAttribute("data-board-card"))

describe("the data path", () => {
  it("asks for roots only by default, and for every level when sub-Todos are shown", () => {
    expect(boardScopeParams({ kind: "everything" })).toEqual({ rootsOnly: true })
    expect(boardScopeParams({ kind: "everything" }, true)).toEqual({})
    expect(boardScopeParams({ kind: "department", slug: "platform" })).toEqual({ rootDepartment: "platform", rootsOnly: true })
    expect(boardScopeParams({ kind: "department", slug: "platform" }, true)).toEqual({ rootDepartment: "platform" })
  })

  it("leaves a sub-board's own scope alone", () => {
    expect(boardScopeParams({ kind: "subtree", rootId: "TSK-1", depth: "children" }, true)).toEqual({ parent: "TSK-1" })
    expect(boardScopeParams({ kind: "subtree", rootId: "TSK-1", depth: "all" }, true)).toEqual({ descendantOf: "TSK-1" })
  })
})

describe("the Show sub-Todos switch on the main board", () => {
  it("is off by default: roots only, today's board", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")

    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(cardIds().sort()).toEqual(["TSK-1", "TSK-5"])
    expect(callsFor("executing").every((params) => params.rootsOnly === true)).toBe(true)
    expect(screen.queryByTestId("board-parent-TSK-3")).toBeNull()
  })

  it("on, shows sub-Todos at any depth as cards in their own status columns beside the roots", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    await screen.findByTestId("board-card-TSK-4")
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(cardIds().sort()).toEqual(["TSK-1", "TSK-2", "TSK-3", "TSK-4", "TSK-5"])
    const column = (status: string) => within(document.querySelector(`[data-board-column="${status}"]`) as HTMLElement)
    expect(column("executing").getByTestId("board-card-TSK-3")).toBeTruthy()
    expect(column("in_review").getByTestId("board-card-TSK-4")).toBeTruthy()
    expect(column("backlog").getByTestId("board-card-TSK-2")).toBeTruthy()
    // The same query: the roots-only limit is gone, nothing else asked for.
    expect(callsFor("executing").at(-1)?.rootsOnly).toBeUndefined()
  })

  it("marks a sub-Todo with a crumb naming its parent, and a root with none", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())
    await screen.findByTestId("board-card-TSK-4")

    expect(within(screen.getByTestId("board-parent-TSK-2")).getByText("TSK-1")).toBeTruthy()
    // The parent's card is on the board, so the crumb carries its title too.
    expect(screen.getByTestId("board-parent-TSK-4").textContent).toContain("TSK-2")
    expect(screen.getByTestId("board-parent-TSK-4").textContent).toContain("Design the schema")
    expect(screen.queryByTestId("board-parent-TSK-1")).toBeNull()
    expect(screen.queryByTestId("board-parent-TSK-5")).toBeNull()
  })

  it("counts the sub-Todos in each column's total", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    expect(screen.getByTestId("board-column-executing").getAttribute("aria-label")).toBe("In progress column, 1 items")
    fireEvent.click(toggle())
    await screen.findByTestId("board-card-TSK-3")

    expect(screen.getByTestId("board-column-executing").getAttribute("aria-label")).toBe("In progress column, 2 items")
  })

  it("is remembered: a reload opens with it on, and turning it off again is remembered too", async () => {
    const first = renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())
    await screen.findByTestId("board-card-TSK-4")
    expect(loadShowSubTodos()).toBe(true)
    first.unmount()

    const second = renderBoard()
    await screen.findByTestId("board-card-TSK-4")
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    fireEvent.click(toggle())
    await waitFor(() => expect(screen.queryByTestId("board-card-TSK-4")).toBeNull())
    expect(loadShowSubTodos()).toBe(false)
    second.unmount()

    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
  })

  it("survives storage that throws", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied") })
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied") })
    try {
      renderBoard()
      await screen.findByTestId("board-card-TSK-1")
      fireEvent.click(toggle())
      await screen.findByTestId("board-card-TSK-4")
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })

  it("keeps every filter applying to the sub-Todos it shows", async () => {
    renderBoard("/todos/b/everything?label=api")
    await screen.findByTestId("board-card-TSK-1")
    expect(cardIds()).toEqual(["TSK-1"])
    fireEvent.click(toggle())

    await screen.findByTestId("board-card-TSK-4")
    expect(cardIds().sort()).toEqual(["TSK-1", "TSK-2", "TSK-4"])
    expect(callsFor("in_review").at(-1)).toMatchObject({ match: [{ field: "label", values: ["api"] }] })
    expect(callsFor("in_review").at(-1)?.rootsOnly).toBeUndefined()
  })

  it("keeps a department board to its department's Todos", async () => {
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    await screen.findByTestId("board-card-TSK-4")
    expect(callsFor("in_review").at(-1)).toMatchObject({ rootDepartment: "platform" })
    expect(callsFor("in_review").at(-1)?.rootsOnly).toBeUndefined()
  })

  it("opens a sub-Todo's card like any other", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    fireEvent.click(titleOf(await screen.findByTestId("board-card-TSK-3")))
    await waitFor(() => expect(screen.getByTestId("task-probe").getAttribute("data-todo")).toBe("TSK-3"))
  })

  it("gives a sub-Todo's card the right-click menu", async () => {
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    const card = await screen.findByTestId("board-card-TSK-3")
    expect(fireEvent.contextMenu(card, { clientX: 120, clientY: 90 })).toBe(false)
    const menu = within(await screen.findByTestId("board-card-menu"))
    expect(menu.getByText("TSK-3")).toBeTruthy()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
  })

  it("has no tray on a card that shares the board with its own sub-Todos", async () => {
    getWorkItemTrees.mockImplementation((ids: string[]) =>
      Promise.resolve({
        trees: Object.fromEntries(ids.map((id) => [id, {
          root: { ...(ALL.find((item) => item.id === id) ?? ROOT), body: null, priority: 2, rounds: 0, budgetUsd: null, createdAt: "", closedAt: null, children: [] },
          totals: id === "TSK-1" ? { executing: 2, backlog: 2 } : { backlog: 1 },
          spendUsd: 0,
        }])),
      }),
    )
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-1").tagName).toBe("BUTTON"))
    fireEvent.click(toggle())

    await screen.findByTestId("board-card-TSK-4")
    // A plain count now: the sub-Todos are cards of their own.
    await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-1").tagName).toBe("SPAN"))
  })

  it("is on the phone's toolbar too, and shows the sub-Todos there", async () => {
    setViewport(true)
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    await act(async () => { fireEvent.click(toggle()) })

    await screen.findByTestId("board-card-TSK-4")
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(screen.getByTestId("board-parent-TSK-4")).toBeTruthy()
  })

  it("draws no sub-Todo card on the roots-only board when the switch goes off while its move is in flight", async () => {
    let finish: (value: unknown) => void = () => {}
    setWorkItemStatus.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    fireEvent.contextMenu(await screen.findByTestId("board-card-TSK-3"), { clientX: 120, clientY: 90 })
    await screen.findByTestId("board-card-menu")
    fireEvent.click(screen.getByTestId("board-card-move-in_review"))
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-3", "in_review"))
    await waitFor(() => expect(screen.getByTestId("board-column-in_review").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true))

    fireEvent.click(toggle())
    await waitFor(() => expect(cardIds().sort()).toEqual(["TSK-1", "TSK-5"]))
    await act(async () => { finish({ workItem: { ...SIBLING, status: "in_review", version: 2 }, escalated: false }) })
    await waitFor(() => expect(cardIds().sort()).toEqual(["TSK-1", "TSK-5"]))
    expect(screen.queryByTestId("board-card-TSK-3")).toBeNull()
  })

  it("keeps the sub-Todo move drawn while the switch stays on", async () => {
    setWorkItemStatus.mockReturnValue(new Promise(() => {}))
    renderBoard()
    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(toggle())

    fireEvent.contextMenu(await screen.findByTestId("board-card-TSK-3"), { clientX: 120, clientY: 90 })
    await screen.findByTestId("board-card-menu")
    fireEvent.click(screen.getByTestId("board-card-move-in_review"))
    await waitFor(() => expect(screen.getByTestId("board-column-in_review").contains(screen.getByTestId("board-card-TSK-3"))).toBe(true))
  })

  it("is a board preference: the phone's List view has no switch and lists roots only", async () => {
    localStorage.setItem("hundredfold-board-show-sub-todos", "1")
    setViewport(true)
    renderBoard()
    await screen.findByTestId("board-card-TSK-4")

    fireEvent.click(screen.getByRole("radio", { name: /list/i }))
    await waitFor(() => expect(screen.queryByTestId("show-sub-todos")).toBeNull())
    await waitFor(() => expect(within(screen.getByTestId("todo-list-scroll")).queryByText("Pick the column types")).toBeNull())
    expect(within(screen.getByTestId("todo-list-scroll")).getByText("Ship the importer")).toBeTruthy()

    fireEvent.click(screen.getByRole("radio", { name: /board/i }))
    await screen.findByTestId("board-card-TSK-4")
    expect(toggle().getAttribute("aria-checked")).toBe("true")
  })

  it("is off the member's board, whatever the device remembers", async () => {
    memberSession = true
    localStorage.setItem("hundredfold-board-show-sub-todos", "1")
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-1")

    expect(screen.queryByTestId("show-sub-todos")).toBeNull()
    expect(cardIds().sort()).toEqual(["TSK-1", "TSK-5"])
    expect(callsFor("executing").every((params) => params.rootsOnly === true)).toBe(true)
  })

  it("is off the member's phone toolbar too", async () => {
    memberSession = true
    setViewport(true)
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-1")
    expect(screen.queryByTestId("show-sub-todos")).toBeNull()
  })
})
