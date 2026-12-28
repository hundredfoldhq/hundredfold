import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import TodoBoardPage from "../board/board-page"
import { CLOCK_REFETCH_MS, boardColumnQueryKey, boardMatch, boardScopeParams, clockRefetch } from "../board/use-board"
import { clearBoardScrollCache } from "../board/board-route"
import { useSetWorkItemStatus } from "../use-todos"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"
import { titleOf } from "@/test/board-card"

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
const cardGlyphRender = vi.hoisted(() => vi.fn())
vi.mock("../state-glyph", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state-glyph")>()
  // The 16px glyph is drawn once per card render and nowhere else on the board: it counts card renders.
  return { ...actual, StateCircle: (props: React.ComponentProps<typeof actual.StateCircle>) => { if (props.size === 16) cardGlyphRender(); return <actual.StateCircle {...props} /> } }
})

const listWorkItems = vi.fn()
const getWorkItemTree = vi.fn()
const getWorkItemTrees = vi.fn()
const getWorkItem = vi.fn()
const getWorkItems = vi.fn()
const getDepartments = vi.fn()
const getOrg = vi.fn()
const setWorkItemStatus = vi.fn()
const updateWorkItem = vi.fn()
const createWorkItem = vi.fn()
const assignWorkItem = vi.fn()
let gatewayListener: ((event: string, payload: unknown) => void) | undefined

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connectionSeq: 1,
    subscribe: (next: (event: string, payload: unknown) => void) => {
      const typedNext = next as unknown as GatewayEventListener
      gatewayListener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
      return () => { gatewayListener = undefined }
    },
  }),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItems: (...args: unknown[]) => getWorkItems(...args),
      getDepartments: (...args: unknown[]) => getDepartments(...args),
      getOrg: (...args: unknown[]) => getOrg(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      createWorkItem: (...args: unknown[]) => createWorkItem(...args),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
    },
  }
})

function compact(partial: Partial<WorkItemCompactWire> & { id: string; status: WorkItemStatusWire }): WorkItemCompactWire {
  return {
    version: 3,
    title: `Item ${partial.id}`,
    assignee: null,
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: partial.id,
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z",
    rank: null,
    ...partial,
  }
}

/** Per-status fixture store the list mock serves from. */
let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}
let totals: Partial<Record<WorkItemStatusWire, number>> = {}

function listResponse(params: { status?: WorkItemStatusWire }): WorkItemListWire {
  const status = params.status!
  const items = rows[status] ?? []
  return {
    workItems: items,
    total: totals[status] ?? items.length,
    totals: { [status]: totals[status] ?? items.length },
    nextOffset: null,
  }
}

function emptyTree(id: string, status: WorkItemStatusWire = "backlog", priority = 2): WorkItemTreeWire {
  return {
    root: {
      id,
      version: 3,
      title: `Item ${id}`,
      body: null,
      status,
      department: "platform",
      assignee: null,
      priority,
      rank: null,
      source: "human",
      sourceRef: null,

      rounds: 0,
      budgetUsd: null,
      createdAt: "2026-07-23T08:00:00.000Z",
      updatedAt: "2026-07-23T08:00:00.000Z",
      closedAt: null,
      children: [],
    },
    totals: { [status]: 1 },
    spendUsd: 0,
  }
}

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location" data-state={JSON.stringify(location.state ?? {})}>{location.pathname}</span>
}

function LiveInvalidation() {
  useQueryInvalidation()
  return null
}

function BoardNavigationProbe() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" data-testid="open-unloaded-todo" onClick={() => navigate("/todos/TSK-99", { state: { fromBoard: "my" } })}>
        Open unloaded Todo
      </button>
      <TodoBoardPage />
    </>
  )
}

function DetailNavigationProbe() {
  const { todoId } = useParams()
  const navigate = useNavigate()
  const setStatus = useSetWorkItemStatus()
  return (
    <>
      <button
        type="button"
        data-testid="detail-change-status"
        onClick={() => setStatus.mutate({ id: todoId!, status: "in_review" })}
      >
        Change status
      </button>
      <button type="button" data-testid="detail-browser-back" onClick={() => navigate(-1)}>Back</button>
      <button type="button" data-testid="detail-retired-home-link" onClick={() => navigate("/todos/b/my")}>Retired home link</button>{/* the retired alias still lands on Everything */}
    </>
  )
}

function renderBoardNavigation() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnMount: false },
      mutations: { retry: false },
    },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/b/my"]}>
        <Routes>
          <Route path="/todos/b/:board" element={<BoardNavigationProbe />} />
          <Route path="/todos/:todoId" element={<DetailNavigationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

/** Patch one backlog row in the query cache, the way a live payload would. */
function patchBacklogRow(
  client: QueryClient,
  id: string,
  patch: Partial<WorkItemCompactWire>,
): void {
  const key = boardColumnQueryKey({ kind: "department", slug: "platform" }, "backlog", { status: "open" })
  act(() => {
    client.setQueryData(key, (previous: { pages: Array<{ workItems: WorkItemCompactWire[] }> } | undefined) => {
      if (!previous) throw new Error("missing backlog query fixture")
      return {
        ...previous,
        pages: previous.pages.map((page, i) => i === 0
          ? { ...page, workItems: page.workItems.map((item) => item.id === id ? { ...item, ...patch } : item) }
          : page),
      }
    })
  })
}

/** jsdom lays nothing out, so the FLIP's offsetTop reads have to be stubbed.
 *  The FLIP measures layout, not the viewport, so that a scroll cannot read as
 *  movement. `grown` flips the lower card's position the way real growth would. */
function stubFlipLayout(cardId: string, grown: () => boolean): { animate: ReturnType<typeof vi.fn>; restore: () => void } {
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    configurable: true,
    get(this: HTMLElement) { return this.dataset.boardCard === cardId ? (grown() ? 112 : 80) : 0 },
  })
  const animate = vi.fn()
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate })
  return {
    animate,
    restore: () => {
      delete (HTMLElement.prototype as { offsetTop?: unknown }).offsetTop
      delete (HTMLElement.prototype as { animate?: unknown }).animate
    },
  }
}

function boardStatusRequestCount(): number {
  return listWorkItems.mock.calls.filter(([params]) => params?.status).length
}

function expectColumnCountMatchesCards(status: WorkItemStatusWire): void {
  const column = screen.getByTestId(`board-column-${status}`)
  const count = Number(column.getAttribute("aria-label")?.match(/, (\d+) items$/)?.[1])
  expect(column.querySelectorAll("[data-board-card]")).toHaveLength(count)
}

function renderBoard(path: string, live = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      {live && <LiveInvalidation />}
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  rows = {}
  totals = {}
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => Promise.resolve(listResponse(params)))
  getWorkItemTree.mockImplementation((id: string) => Promise.resolve({ tree: emptyTree(id) }))
  getWorkItemTrees.mockImplementation((ids: string[]) =>
    Promise.resolve({ trees: Object.fromEntries(ids.map((id) => [id, emptyTree(id)])) }),
  )
  getWorkItem.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }))
  getWorkItems.mockResolvedValue({ workItems: [] })
  getDepartments.mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3 }] })
  getOrg.mockResolvedValue({ departments: ["platform"], employees: [{ name: "scout", displayName: "Scout", department: "platform", rank: "senior" }] })
})

type ListCall = { status?: WorkItemStatusWire; match?: { field: string; values: string[]; not?: boolean }[]; start?: string; due?: string; zone?: string; limit?: number; department?: string; rootDepartment?: string; rootsOnly?: boolean }
/** One field's filter as a request carries it. */
const matchOf = (params: ListCall | undefined, field: string) => params?.match?.find((entry) => entry.field === field)

describe("boardScopeParams — the board data wiring", () => {
  it("a department board = department scope + roots only", () => {
    expect(boardScopeParams({ kind: "department", slug: "platform" })).toEqual({ rootDepartment: "platform", rootsOnly: true })
  })
  it("Everything = roots only, no board-scope filter", () => {
    expect(boardScopeParams({ kind: "everything" })).toEqual({ rootsOnly: true })
  })
  it("a sub-board reads one Todo's children, or every level below it, and is neither roots-only nor in a department", () => {
    expect(boardScopeParams({ kind: "subtree", rootId: "TSK-4", depth: "children" })).toEqual({ parent: "TSK-4" })
    expect(boardScopeParams({ kind: "subtree", rootId: "TSK-4", depth: "all" })).toEqual({ descendantOf: "TSK-4" })
  })
})

describe("the board surface", () => {
  it.each([
    ["browser Back", "detail-browser-back"],
    ["retired Home link", "detail-retired-home-link"],
  ])("resyncs invalidated columns after a detail status write via %s, but skips a fresh no-write return", async (_label, returnControl) => {
    const todo = compact({ id: "TSK-1", status: "backlog", version: 4 })
    rows.backlog = [todo]
    totals.backlog = 1
    setWorkItemStatus.mockImplementation(async () => {
      rows.backlog = []
      rows.in_review = [{ ...todo, status: "in_review", version: 5 }]
      totals.backlog = 0
      totals.in_review = 1
      return { workItem: { ...todo, status: "in_review", version: 5 }, escalated: false }
    })
    const { client } = renderBoardNavigation()

    fireEvent.click(titleOf(await screen.findByTestId("board-card-TSK-1")))
    await screen.findByTestId("detail-change-status")
    fireEvent.click(screen.getByTestId("detail-change-status"))
    await waitFor(() => {
      const key = boardColumnQueryKey({ kind: "everything" }, "backlog", { status: "open" })
      expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    })
    expect(boardStatusRequestCount()).toBe(6)

    fireEvent.click(screen.getByTestId(returnControl))
    expect(screen.queryByTestId("board-skeleton")).toBeNull()
    await waitFor(() => expect(boardStatusRequestCount()).toBe(12))
    const moved = screen.getByTestId("board-card-TSK-1")
    expect(screen.getByTestId("board-column-backlog").contains(moved)).toBe(false)
    expect(screen.getByTestId("board-column-in_review").contains(moved)).toBe(true)
    expectColumnCountMatchesCards("backlog")
    expectColumnCountMatchesCards("in_review")

    fireEvent.click(titleOf(moved))
    await screen.findByTestId("detail-browser-back")
    listWorkItems.mockClear()
    fireEvent.click(screen.getByTestId(returnControl))
    await screen.findByTestId("board-card-TSK-1")
    expect(boardStatusRequestCount()).toBe(0)
  })

  it("recovers a changed Todo that was outside every cached board page without flashing cached content", async () => {
    const cached = compact({ id: "TSK-1", status: "backlog" })
    const outsidePage = compact({ id: "TSK-99", status: "backlog", version: 4 })
    rows.backlog = [cached]
    totals.backlog = 2
    setWorkItemStatus.mockImplementation(async () => {
      rows.in_review = [{ ...outsidePage, status: "in_review", version: 5 }]
      totals.backlog = 1
      totals.in_review = 1
      return { workItem: { ...outsidePage, status: "in_review", version: 5 }, escalated: false }
    })
    const { client } = renderBoardNavigation()

    await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(screen.getByTestId("open-unloaded-todo"))
    fireEvent.click(await screen.findByTestId("detail-change-status"))
    await waitFor(() => {
      const key = boardColumnQueryKey({ kind: "everything" }, "backlog", { status: "open" })
      expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    })

    const pending: Array<{ status: WorkItemStatusWire | undefined; release: () => void }> = []
    listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => new Promise((resolve) => {
      pending.push({ status: params.status, release: () => resolve(listResponse(params)) })
    }))
    fireEvent.click(screen.getByTestId("detail-browser-back"))

    expect(screen.getByTestId("board-card-TSK-1")).toBeTruthy()
    expect(screen.queryByTestId("board-card-TSK-99")).toBeNull()
    expect(screen.queryByTestId("board-skeleton")).toBeNull()
    expect(screen.queryByTestId("board-filtered-empty")).toBeNull()
    await waitFor(() => expect(pending.filter(({ status }) => status)).toHaveLength(6))
    await act(async () => pending.splice(0).forEach(({ release }) => release()))

    const moved = await screen.findByTestId("board-card-TSK-99")
    expect(screen.getByTestId("board-column-backlog").contains(moved)).toBe(false)
    expect(screen.getByTestId("board-column-in_review").contains(moved)).toBe(true)
    expectColumnCountMatchesCards("backlog")
    expectColumnCountMatchesCards("in_review")
  })

  it("loads enrichment for 60 cards in at most two batch requests", async () => {
    rows.executing = Array.from({ length: 20 }, (_, index) =>
      compact({ id: `TSK-${index + 1}`, status: "executing" }),
    )
    rows.blocked = Array.from({ length: 20 }, (_, index) =>
      compact({ id: `TSK-${index + 21}`, status: "blocked" }),
    )
    rows.backlog = Array.from({ length: 20 }, (_, index) =>
      compact({ id: `TSK-${index + 41}`, status: "backlog" }),
    )

    renderBoard("/todos/b/platform")

    await waitFor(() => expect(screen.getByTestId("board-card-TSK-60")).toBeTruthy())
    await waitFor(() => {
      const enrichmentRequests =
        getWorkItemTrees.mock.calls.length
        + getWorkItems.mock.calls.length
        + getWorkItemTree.mock.calls.length
        + getWorkItem.mock.calls.length
      expect(enrichmentRequests).toBeLessThanOrEqual(2)
    })
    expect(getWorkItemTrees).toHaveBeenCalledTimes(1)
    expect(getWorkItems).toHaveBeenCalledTimes(1)
    expect(getWorkItemTree).not.toHaveBeenCalled()
    expect(getWorkItem).not.toHaveBeenCalled()
  })

  it("renders the three pipeline columns always, exception columns only when non-empty", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-card-TSK-1")).toBeTruthy())
    for (const status of ["backlog", "executing", "in_review"]) {
      expect(screen.getByTestId(`board-column-${status}`)).toBeTruthy()
    }
    expect(screen.queryByTestId("board-column-blocked")).toBeNull()
  })

  it("materializes the Blocked column when non-empty and shows the true count", async () => {
    rows.blocked = [compact({ id: "TSK-9", status: "blocked" })]
    totals.blocked = 7
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-column-blocked")).toBeTruthy())
    expect(screen.getByTestId("board-column-blocked").textContent).toContain("7")
  })

  it("queries with the department scope + rootsOnly on a department board", async () => {
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(listWorkItems).toHaveBeenCalled())
    const statusCalls = listWorkItems.mock.calls.map(([params]) => params).filter((p) => p?.status)
    expect(statusCalls.length).toBeGreaterThan(0)
    for (const params of statusCalls) {
      expect(params.rootDepartment).toBe("platform")
      expect(params.rootsOnly).toBe(true)
    }
  })

  it("passes the label and due filters to the wire, and the columns and their counts show what the gateway answers", async () => {
    // The gateway owns every filter, Due included: it answers only the Todo due in the window, with its own total.
    listWorkItems.mockImplementation((params: ListCall) => {
      const items = (rows[params.status!] ?? []).filter((item) => !params.due || item.id === "TSK-1")
      return Promise.resolve({ workItems: items, total: items.length, totals: { [params.status!]: items.length }, nextOffset: null })
    })
    rows.backlog = [
      compact({ id: "TSK-1", status: "backlog", dueAt: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString() }),
      compact({ id: "TSK-2", status: "backlog", dueAt: null }),
    ]
    renderBoard("/todos/b/platform?label=infra&due=week")
    await waitFor(() => expect(screen.getByTestId("board-card-TSK-1")).toBeTruthy())
    expect(screen.queryByTestId("board-card-TSK-2")).toBeNull()
    const calls = listWorkItems.mock.calls.map(([params]) => params as ListCall)
    const columnCalls = calls.filter((p) => p.status && p.limit !== 1)
    expect(columnCalls.length).toBeGreaterThan(0)
    for (const params of columnCalls) {
      expect(matchOf(params, "label")).toEqual({ field: "label", values: ["infra"] })
      expect(params.due).toBe("week")
      // A date filter always says where a day begins.
      expect(params.zone).toBeTruthy()
    }
    // The count and the header's "shown" read the same filter; the column's own count is the server's.
    expect(calls.some((p) => p.limit === 1 && p.due === "week")).toBe(true)
    expect(calls.some((p) => p.limit === 1 && !p.due)).toBe(true)
    expectColumnCountMatchesCards("backlog")
  })

  it("sends the start-date filter to the wire for every column and the count, and the column shows what the gateway answers", async () => {
    // The gateway owns the filter: it answers the startable Todo and a total that leaves the scheduled one out.
    listWorkItems.mockImplementation((params: ListCall) => {
      const hidden = params.start === "ready" ? 1 : 0
      const items = (rows[params.status!] ?? []).filter((item) => !(hidden && item.id === "TSK-2"))
      return Promise.resolve({ workItems: items, total: items.length, totals: { [params.status!]: items.length }, nextOffset: null })
    })
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" }), compact({ id: "TSK-2", status: "backlog", startAt: "2099-01-01T00:00:00.000Z" })]
    renderBoard("/todos/b/platform?start=ready")
    await waitFor(() => expect(screen.getByTestId("board-card-TSK-1")).toBeTruthy())
    expect(screen.queryByTestId("board-card-TSK-2")).toBeNull()
    const calls = listWorkItems.mock.calls.map(([params]) => params as ListCall)
    const columnCalls = calls.filter((p) => p.status && p.limit !== 1)
    expect(columnCalls.length).toBeGreaterThan(0)
    for (const params of columnCalls) expect(params.start).toBe("ready")
    // The "shown" count follows the filter; the board's own scope total deliberately does not.
    expect(calls.some((p) => p.limit === 1 && p.start === "ready")).toBe(true)
    expect(calls.some((p) => p.limit === 1 && !p.start)).toBe(true)
    expectColumnCountMatchesCards("backlog")
  })

  it("an old link with the on/off Start option still hides Todos that start later", async () => {
    renderBoard("/todos/b/platform?startable=true")
    await waitFor(() => expect(listWorkItems.mock.calls.some(([params]) => (params as ListCall).start === "ready")).toBe(true))
  })

  it("asks again every minute while a date filter follows the clock, and not for none or a range", () => {
    expect(CLOCK_REFETCH_MS).toBe(60_000)
    for (const filters of [{ start: "ready" }, { start: "later" }, { start: "today" }, { due: "overdue" }, { due: "week" }, { due: "none", start: "month" }]) {
      expect(clockRefetch({ status: "open", ...filters })).toBe(CLOCK_REFETCH_MS)
    }
    for (const filters of [{}, { start: "none" }, { due: "none" }, { due: "2026-12-20..2026-12-31" }, { start: "..2026-12-31", due: "none" }]) {
      expect(clockRefetch({ status: "open", ...filters })).toBe(false)
    }
  })

  it("sends no date filter, and no zone, when none is set", async () => {
    rows.backlog = [compact({ id: "TSK-2", status: "backlog", startAt: "2099-01-01T00:00:00.000Z" })]
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-card-TSK-2")).toBeTruthy())
    for (const [params] of listWorkItems.mock.calls) {
      expect(params.start).toBeUndefined()
      expect(params.due).toBeUndefined()
      expect(params.zone).toBeUndefined()
    }
  })

  it("sends a held department filter from Everything and a sub-board, never from a department board", () => {
    const filters = { status: "open" as const, fields: { department: { values: ["ops"], not: true }, label: { values: ["bug"] } } }
    expect(boardMatch({ kind: "everything" }, filters, undefined).map((entry) => entry.field)).toEqual(["label", "department"])
    expect(boardMatch({ kind: "department", slug: "platform" }, filters, undefined)).toEqual([{ field: "label", values: ["bug"] }])
    expect(boardMatch({ kind: "subtree", rootId: "TSK-1", depth: "children" }, filters, undefined).map((entry) => entry.field)).toEqual(["label", "department"])
  })

  it("never sends a stored department filter from a department board", async () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "department=ops&label=bug")
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(listWorkItems.mock.calls.some(([params]) => matchOf(params, "label"))).toBe(true))
    for (const [params] of listWorkItems.mock.calls.filter(([call]) => call?.status && call?.limit !== undefined)) {
      expect(matchOf(params, "department")).toBeUndefined()
      expect((params as ListCall).rootDepartment).toBe("platform")
    }
    // The held department filter is not an active filter on this board: the chip reads the board's own department.
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Platform")
  })

  it("keys a column by every filter, whatever order the fields or their values were chosen in", () => {
    const board = { kind: "everything" } as const
    const a = boardColumnQueryKey(board, "backlog", { status: "open", fields: { label: { values: ["a", "b"] }, agent: { values: ["x"] } } })
    const b = boardColumnQueryKey(board, "backlog", { status: "open", fields: { agent: { values: ["x"] }, label: { values: ["b", "a"] } } })
    expect(a).toEqual(b)
    const differs = [
      { status: "open", fields: { label: { values: ["a", "b"], not: true }, agent: { values: ["x"] } } },
      { status: "open", fields: { label: { values: ["a"] }, agent: { values: ["x"] } } },
      { status: "open", fields: { label: { values: ["a", "b"] }, agent: { values: ["x"] }, priority: { values: ["1"] } } },
      { status: "open", fields: { label: { values: ["a", "b"] }, agent: { values: ["x"] } }, start: "ready" },
      { status: "open", fields: { label: { values: ["a", "b"] }, agent: { values: ["x"] } }, due: "overdue" },
      { status: "open", fields: { label: { values: ["a", "b"] }, agent: { values: ["x"] } }, date: "week" },
    ] as const
    for (const filters of differs) expect(boardColumnQueryKey(board, "backlog", filters as never)).not.toEqual(a)
    // Start and Due are not the same filter, and a range is not its word.
    expect(boardColumnQueryKey(board, "backlog", { status: "open", start: "week" })).not.toEqual(boardColumnQueryKey(board, "backlog", { status: "open", due: "week" }))
    // A department filter a department board does not send is not in its key.
    expect(boardColumnQueryKey({ kind: "department", slug: "p" }, "backlog", { status: "open", fields: { department: { values: ["o"] } } }))
      .toEqual(boardColumnQueryKey({ kind: "department", slug: "p" }, "backlog", { status: "open" }))
    // The zone is part of a date filter's key, and not of any other.
    expect(boardColumnQueryKey(board, "backlog", { status: "open", due: "today" }, { personValues: undefined, zone: "Europe/London" }))
      .not.toEqual(boardColumnQueryKey(board, "backlog", { status: "open", due: "today" }, { personValues: undefined, zone: "Asia/Tokyo" }))
    expect(boardColumnQueryKey(board, "backlog", { status: "open" }, { personValues: undefined, zone: "Europe/London" }))
      .toEqual(boardColumnQueryKey(board, "backlog", { status: "open" }, { personValues: undefined, zone: "Asia/Tokyo" }))
  })

  it("folds Done and Cancelled into the Closed rail with the combined true count", async () => {
    rows.done = [compact({ id: "TSK-2", status: "done" })]
    totals.done = 12
    totals.cancelled = 2
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-closed-rail").textContent).toContain("14"))
    expect(screen.queryByTestId("board-column-done")).toBeNull()
    // Expanding shows the Done group.
    fireEvent.click(screen.getByTestId("board-closed-rail"))
    await waitFor(() => expect(screen.getByTestId("board-closed-column")).toBeTruthy())
    // One header, one count, no nested Done/Cancelled sub-header.
    expect(screen.getByTestId("board-closed-collapse").textContent).toContain("Closed14")
    expect(screen.getByTestId("board-closed-list").textContent).not.toMatch(/Done|Cancelled/)
  })

  describe("closed column order", () => {
    // The gateway owns the order; this stand-in applies it the way `order=closed` does.
    const closedAt: Record<string, string> = {}
    function serveClosedOrder() {
      listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire; order?: string }) => {
        const res = listResponse(params)
        if (params.order === "closed") {
          res.workItems = [...res.workItems].sort((a, b) => closedAt[b.id].localeCompare(closedAt[a.id]))
        }
        return Promise.resolve(res)
      })
    }
    const ids = (group: string) =>
      [...screen.getByTestId(group).querySelectorAll("[data-board-card]")].map((el) => el.getAttribute("data-testid"))

    it("asks for newest-closed first on Done and Cancelled, and pinned-first on the open columns", async () => {
      renderBoard("/todos/b/platform")
      await waitFor(() => expect(boardStatusRequestCount()).toBe(6))
      const orderOf = (status: WorkItemStatusWire) =>
        listWorkItems.mock.calls.map(([p]) => p).find((p) => p?.status === status)?.order
      expect(orderOf("done")).toBe("closed")
      expect(orderOf("cancelled")).toBe("closed")
      for (const status of ["backlog", "executing", "in_review", "blocked"] as const) expect(orderOf(status)).toBe("kept")
    })

    it("keeps the gateway's order in a closed column even when a card carries an old rank", async () => {
      Object.assign(closedAt, { "TSK-1": "2026-07-01", "TSK-2": "2026-07-03", "TSK-3": "2026-07-02" })
      rows.done = [
        compact({ id: "TSK-1", status: "done", rank: 1 }),
        compact({ id: "TSK-2", status: "done", updatedAt: "2026-06-01T00:00:00.000Z" }),
        compact({ id: "TSK-3", status: "done", updatedAt: "2026-08-01T00:00:00.000Z" }),
      ]
      serveClosedOrder()
      renderBoard("/todos/b/platform")
      fireEvent.click(await screen.findByTestId("board-closed-rail"))
      await screen.findByTestId("board-closed-list")
      expect(ids("board-closed-list")).toEqual(["board-card-TSK-2", "board-card-TSK-3", "board-card-TSK-1"])
    })

    it("does nothing when a closed card is reordered from the keyboard", async () => {
      Object.assign(closedAt, { "TSK-1": "2026-07-01", "TSK-2": "2026-07-03", "TSK-3": "2026-07-02" })
      rows.done = ["TSK-1", "TSK-2", "TSK-3"].map((id) => compact({ id, status: "done", version: 3 }))
      serveClosedOrder()
      renderBoard("/todos/b/platform")
      fireEvent.click(await screen.findByTestId("board-closed-rail"))
      await screen.findByTestId("board-closed-list")
      fireEvent.keyDown(screen.getByTestId("board-card-TSK-2"), { key: "ArrowDown", ctrlKey: true })
      expect(updateWorkItem).not.toHaveBeenCalled()
      expect(document.body.textContent).not.toContain("moved to position")
      expect(ids("board-closed-list")).toEqual(["board-card-TSK-2", "board-card-TSK-3", "board-card-TSK-1"])
    })

    it("lists Done and Cancelled cards in one newest-closed-first list, marks the cancelled ones, and puts a Todo moved to Done on top after a refresh", async () => {
      Object.assign(closedAt, {
        "TSK-1": "2026-07-01T00:00:00.000Z", "TSK-2": "2026-07-03T00:00:00.000Z", "TSK-3": "2026-07-02T00:00:00.000Z",
        "TSK-4": "2026-07-04T00:00:00.000Z", "TSK-5": "2026-06-30T00:00:00.000Z",
      })
      // TSK-2 got a comment long after TSK-4 closed, so its updatedAt is the newest of all: only closedAt orders them.
      const closedRow = (id: string, status: WorkItemStatusWire) =>
        compact({ id, status, closedAt: closedAt[id], updatedAt: id === "TSK-2" ? "2026-08-01T00:00:00.000Z" : closedAt[id] })
      rows.done = ["TSK-1", "TSK-2", "TSK-3"].map((id) => closedRow(id, "done"))
      rows.cancelled = ["TSK-4", "TSK-5"].map((id) => closedRow(id, "cancelled"))
      serveClosedOrder()
      const { client } = renderBoard("/todos/b/platform")
      fireEvent.click(await screen.findByTestId("board-closed-rail"))
      await screen.findByTestId("board-closed-list")
      await waitFor(() => expect(ids("board-closed-list")).toHaveLength(5))
      // Cancelled cards sit among the done ones by when they closed, not in a second group under them.
      expect(ids("board-closed-list")).toEqual(
        ["board-card-TSK-4", "board-card-TSK-2", "board-card-TSK-3", "board-card-TSK-1", "board-card-TSK-5"],
      )
      // The marker is on the card: its state circle, a button on this board, names the state.
      const marked = (id: string, state: string) => within(screen.getByTestId(`board-card-${id}`)).queryByRole("button", { name: new RegExp(`^${state}\\.`) })
      expect(marked("TSK-4", "Cancelled")).toBeTruthy()
      expect(marked("TSK-4", "Done")).toBeNull()
      expect(marked("TSK-2", "Done")).toBeTruthy()

      // A Todo finishes: the next refresh lists it first.
      closedAt["TSK-6"] = "2026-07-09T00:00:00.000Z"
      rows.done = [...(rows.done ?? []), closedRow("TSK-6", "done")]
      await client.invalidateQueries({ queryKey: ["work-items"] })
      await waitFor(() => expect(ids("board-closed-list")[0]).toBe("board-card-TSK-6"))
    })
  })

  it("shows the department prefix and open count in the sub-line", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    totals.backlog = 4
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByText("TSK")).toBeTruthy())
    expect(screen.getByText("4 open")).toBeTruthy()
  })

  it("opens a card by navigating to its todo route (the board records scroll for POP return)", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    renderBoard("/todos/b/platform")
    const card = await screen.findByTestId("board-card-TSK-1")
    fireEvent.click(titleOf(card))
    const location = await screen.findByTestId("location")
    expect(location.textContent).toBe("/todos/TSK-1")
    expect(JSON.parse(location.dataset.state!)).toEqual({ fromBoard: "platform" })
  })

  it("opens a blocked card the same way: no banner hint, no composer focus", async () => {
    rows.blocked = [compact({ id: "TSK-9", status: "blocked" })]
    renderBoard("/todos/b/platform")
    fireEvent.click(titleOf(await screen.findByTestId("board-card-TSK-9")))

    const location = await screen.findByTestId("location")
    expect(JSON.parse(location.dataset.state!)).toEqual({ fromBoard: "platform" })
  })

  it("re-renders only the card whose board row changed", async () => {
    rows.backlog = [
      compact({ id: "TSK-1", status: "backlog", assignee: "scout" }),
      compact({ id: "TSK-2", status: "backlog", assignee: "scout" }),
    ]
    const { client } = renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-2")
    await waitFor(() => expect(getWorkItemTrees).toHaveBeenCalledTimes(1))
    cardGlyphRender.mockClear()

    patchBacklogRow(client, "TSK-1", { title: "Changed title" })

    await waitFor(() => expect(screen.getByTestId("board-card-TSK-1").textContent).toContain("Changed title"))
    // Only the changed card drew again; its sibling kept its render.
    expect(cardGlyphRender).toHaveBeenCalledTimes(1)
  })

  it("relocates a live Todo payload once and updates both column counts before refetch", async () => {
    rows.executing = [compact({ id: "TSK-3", status: "executing", version: 4 })]
    totals.executing = 1
    totals.in_review = 0
    renderBoard("/todos/b/platform", true)

    await screen.findByTestId("board-card-TSK-3")
    await waitFor(() => {
      const boardCalls = listWorkItems.mock.calls.filter(([params]) => params?.status)
      expect(boardCalls).toHaveLength(6)
    })
    listWorkItems.mockImplementation(() => new Promise(() => {}))

    act(() => gatewayListener?.("company:changed", {
      entity: "todo",
      action: "status-transitioned",
      id: "TSK-3",
      version: 5,
      value: { id: "TSK-3", version: 5, status: "in_review" },
    }))

    await waitFor(() => {
      const cards = screen.getAllByTestId("board-card-TSK-3")
      expect(cards).toHaveLength(1)
      expect(screen.getByTestId("board-column-executing").contains(cards[0])).toBe(false)
      expect(screen.getByTestId("board-column-in_review").contains(cards[0])).toBe(true)
      expect(screen.getByTestId("board-column-executing").getAttribute("aria-label")).toBe("In progress column, 0 items")
      expect(screen.getByTestId("board-column-in_review").getAttribute("aria-label")).toBe("In review column, 1 items")
    })
  })

  it("moves a live completed Todo into Closed with updated counts before refetch", async () => {
    rows.in_review = [compact({ id: "TSK-4", status: "in_review", version: 4 })]
    totals.in_review = 1
    totals.done = 0
    renderBoard("/todos/b/platform", true)

    await screen.findByTestId("board-card-TSK-4")
    await waitFor(() => {
      const boardCalls = listWorkItems.mock.calls.filter(([params]) => params?.status)
      expect(boardCalls).toHaveLength(6)
    })
    listWorkItems.mockImplementation(() => new Promise(() => {}))

    act(() => gatewayListener?.("company:changed", {
      entity: "todo",
      action: "status-transitioned",
      id: "TSK-4",
      version: 5,
      value: { id: "TSK-4", version: 5, status: "done" },
    }))

    await waitFor(() => {
      expect(screen.queryByTestId("board-card-TSK-4")).toBeNull()
      expect(screen.getByTestId("board-column-in_review").getAttribute("aria-label")).toBe("In review column, 0 items")
      expect(screen.getByTestId("board-closed-rail").getAttribute("aria-label")).toBe("Closed, 1 items — expand")
    })

    fireEvent.click(screen.getByTestId("board-closed-rail"))

    await waitFor(() => {
      const cards = screen.getAllByTestId("board-card-TSK-4")
      expect(cards).toHaveLength(1)
      expect(screen.getByTestId("board-closed-list").contains(cards[0])).toBe(true)
      expect(screen.getByTestId("board-closed-list").textContent).not.toContain("Done")
      expect(screen.getByTestId("board-closed-collapse").textContent).toContain("Closed1")
    })
  })
})

describe("card anatomy", () => {
  it("never repeats the status as text on the card — the column says it", async () => {
    rows.executing = [compact({ id: "TSK-3", status: "executing" })]
    renderBoard("/todos/b/platform")
    const card = await screen.findByTestId("board-card-TSK-3")
    expect(card.textContent).not.toMatch(/Executing/)
  })

  it("renders label chips and the overdue due date", async () => {
    rows.backlog = [
      compact({
        id: "TSK-4",
        status: "backlog",
        dueAt: "2026-07-01T00:00:00.000Z",
        labels: [{ id: "lbl_1", name: "infra", color: "#5B9BD5", department: null, createdAt: "2026-07-01" }],
      }),
    ]
    renderBoard("/todos/b/platform")
    const card = await screen.findByTestId("board-card-TSK-4")
    expect(card.textContent).toContain("infra")
    expect(card.textContent).toContain("Jul 1")
    // Skipping is desktop-only, at a fixed intrinsic size: a remembered one is revised mid-scroll and takes the reader's place with it.
    expect(card.className).toContain("[content-visibility:auto] [contain-intrinsic-size:137px] max-[700px]:[content-visibility:visible]")
  })

  it("keeps the Todo body off the card entirely", async () => {
    rows.backlog = [compact({ id: "TSK-15", status: "backlog" })]
    const tree = emptyTree("TSK-15")
    tree.root.body = "## Plan\n\nShip the **quiet** card preview with `one renderer`."
    getWorkItemTrees.mockResolvedValue({ trees: { "TSK-15": tree } })
    renderBoard("/todos/b/platform")

    const card = await screen.findByTestId("board-card-TSK-15")
    expect(card.textContent).not.toContain("Ship the quiet card preview")
    expect(card.textContent).not.toContain("Plan")
  })

  it("FLIPs cards below an item when a stop lead grows its card", async () => {
    rows.backlog = [compact({ id: "TSK-15", status: "backlog" }), compact({ id: "TSK-16", status: "backlog" })]
    let grown = false
    const flip = stubFlipLayout("TSK-16", () => grown)

    const { client } = renderBoard("/todos/b/platform")
    const lowerCard = await screen.findByTestId("board-card-TSK-16")
    await waitFor(() => expect(getWorkItemTrees).toHaveBeenCalled())

    // The four-row face grows for one reason only: a stop lead, which rides the
    // compact row rather than arriving with enrichment.
    grown = true
    patchBacklogRow(client, "TSK-15", { unblockHint: { what: "sign the renewal", who: "the operator" } })

    // The phone list renders the same lead under the same id, so scope the wait to the card.
    await waitFor(() =>
      expect(screen.getByTestId("board-card-TSK-15").querySelector('[data-testid="stop-lead-TSK-15"]')).toBeTruthy(),
    )
    expect(flip.animate).toHaveBeenCalledWith(
      [{ transform: "translateY(-32px)" }, { transform: "translateY(0)" }],
      { duration: 200, easing: "cubic-bezier(.34,1.3,.64,1)" },
    )
    expect(flip.animate.mock.instances).toContain(lowerCard)
    flip.restore()
  })

  it("does not FLIP when delayed enrichment lands — the four-row face cannot grow", async () => {
    rows.backlog = [compact({ id: "TSK-15", status: "backlog" }), compact({ id: "TSK-16", status: "backlog" })]
    const rich = emptyTree("TSK-15")
    rich.root.body = "A body the card no longer shows"
    rich.root.priority = 3
    rich.root.children = [{ ...emptyTree("TSK-17", "done").root, children: [] }]
    rich.totals = { backlog: 1, done: 1 }
    rich.spendUsd = 12.5
    getWorkItemTrees.mockImplementation((ids: string[]) =>
      Promise.resolve({ trees: Object.fromEntries(ids.map((id) => [id, id === "TSK-15" ? rich : emptyTree(id)])) }),
    )
    const flip = stubFlipLayout("TSK-16", () => false)

    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-16")

    // The enrichment did land after first paint — the roll-up and the cost prove it.
    await waitFor(() => expect(screen.getByTestId("board-rollup-TSK-15").textContent).toContain("1/1"))
    expect(screen.getByTestId("board-card-TSK-15").textContent).toContain("$12.50")
    expect(flip.animate).not.toHaveBeenCalled()
    flip.restore()
  })

  it("renders the roll-up pill from the tree and expands the in-place tray", async () => {
    rows.executing = [compact({ id: "TSK-6", status: "executing" })]
    const tree = emptyTree("TSK-6", "executing")
    tree.root.children = [
      { ...emptyTree("TSK-7", "done").root, children: [] },
      {
        ...emptyTree("TSK-8", "executing").root,
        children: [{ ...emptyTree("TSK-10", "backlog").root, children: [] }],
      },
    ]
    tree.totals = { executing: 2, done: 1, backlog: 1 }
    getWorkItemTrees.mockImplementation((ids: string[]) =>
      Promise.resolve({
        trees: Object.fromEntries(ids.map((id) => [id, id === "TSK-6" ? tree : emptyTree(id)])),
      }),
    )
    renderBoard("/todos/b/platform")
    const pill = await screen.findByTestId("board-rollup-TSK-6")
    expect(pill.textContent).toContain("1/3")
    fireEvent.click(pill)
    await waitFor(() => expect(screen.getByTestId("board-card-tree")).toBeTruthy())
    expect(screen.getByTestId("tree-row-TSK-7")).toBeTruthy()
    // Depth-2 children indent under their parent row.
    expect((screen.getByTestId("tree-row-TSK-10") as HTMLElement).style.marginLeft).toBe("22px")
    expect(screen.getByTestId("tree-add-subtask")).toBeTruthy()
  })

  it("adds a sub-task through the tray quick add", async () => {
    rows.executing = [compact({ id: "TSK-6", status: "executing" })]
    const tree = emptyTree("TSK-6", "executing")
    tree.root.children = [{ ...emptyTree("TSK-7", "backlog").root, children: [] }]
    tree.totals = { executing: 1, backlog: 1 }
    getWorkItemTrees.mockImplementation((ids: string[]) =>
      Promise.resolve({
        trees: Object.fromEntries(ids.map((id) => [id, id === "TSK-6" ? tree : emptyTree(id)])),
      }),
    )
    createWorkItem.mockResolvedValue({ workItem: emptyTree("TSK-11").root })
    renderBoard("/todos/b/platform")
    fireEvent.click(await screen.findByTestId("board-rollup-TSK-6"))
    fireEvent.click(await screen.findByTestId("tree-add-subtask"))
    const input = screen.getByLabelText("New sub-Todo title")
    fireEvent.change(input, { target: { value: "Postal-code validation" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() =>
      expect(createWorkItem).toHaveBeenCalledWith({ title: "Postal-code validation", parentId: "TSK-6" }),
    )
  })

  it("leaves the blocked transition note off the card — it has no row on the face", async () => {
    rows.blocked = [compact({ id: "TSK-9", status: "blocked" })]
    const note = {
      id: "wie_1", workItemId: "TSK-9", kind: "status_change", fromStatus: "executing", toStatus: "blocked",
      actor: "operator", detail: { note: "Waiting on vendor keys" }, createdAt: "2026-07-23T09:00:00.000Z",
    }
    getWorkItems.mockImplementation((ids: string[]) =>
      Promise.resolve({ workItems: ids.map((id) => ({ workItem: { ...emptyTree(id, "blocked").root }, events: [note] })) }),
    )
    renderBoard("/todos/b/platform")
    const card = await screen.findByTestId("board-card-TSK-9")
    await waitFor(() => expect(getWorkItems).toHaveBeenCalled())
    expect(card.textContent).not.toContain("Waiting on vendor keys")
  })
})

describe("in-column reorder", () => {
  it("writes a sibling rank on a board whose column holds one sibling group", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" }), compact({ id: "TSK-2", status: "backlog" })]
    updateWorkItem.mockResolvedValue({ workItem: compact({ id: "TSK-1", status: "backlog", rank: 0 }) })
    renderBoard("/todos/b/platform")
    fireEvent.keyDown(await screen.findByTestId("board-card-TSK-1"), { key: "ArrowDown", metaKey: true })
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0][0]).toBe("TSK-1")
    const written = updateWorkItem.mock.calls[0][1] as { patch: { rank: unknown }; expectedVersion: number }
    expect(written.expectedVersion).toBe(3)
    expect(typeof written.patch.rank).toBe("number")
  })
})

describe("the switcher-in-title", () => {
  it("renders the board title as the menu trigger and lists attention, departments, everything", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    renderBoard("/todos/b/platform")
    const trigger = await screen.findByTestId("board-switcher")
    expect(trigger.textContent).toContain("Platform")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByTestId("board-menu-attention")).toBeTruthy())
    expect(screen.queryByTestId("board-menu-home")).toBeNull()
    expect(screen.getByTestId("board-menu-platform").textContent).toContain("TSK")
    expect(screen.getByTestId("board-menu-everything")).toBeTruthy()
  })

  it("titles a department board, and lists it in the menu, by its display name", async () => {
    getDepartments.mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3, displayName: "Platform engineering" }] })
    renderBoard("/todos/b/platform")
    const trigger = await screen.findByTestId("board-switcher")
    await waitFor(() => expect(trigger.textContent).toContain("Platform engineering"))
    expect(trigger.getAttribute("aria-label")).toBe("Board: Platform engineering — switch board")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByTestId("board-menu-platform").textContent).toContain("Platform engineering"))
  })

  it("switches boards through the menu", async () => {
    renderBoard("/todos/b/platform")
    const trigger = await screen.findByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    const everything = await screen.findByTestId("board-menu-everything")
    fireEvent.click(everything)
    await waitFor(() => expect(screen.getByTestId("board-switcher").textContent).toContain("Everything"))
  })
})

describe("quick add", () => {
  it("offers + on To do only", async () => {
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    rows.blocked = [compact({ id: "TSK-9", status: "blocked" })]
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-TSK-1")
    expect(screen.getByTestId("board-quick-add-backlog")).toBeTruthy()
    expect(screen.queryByTestId("board-quick-add-assigned")).toBeNull()
    expect(screen.queryByTestId("board-quick-add-executing")).toBeNull()
    expect(screen.queryByTestId("board-quick-add-in_review")).toBeNull()
    expect(screen.queryByTestId("board-quick-add-blocked")).toBeNull()
  })

  it("creates in the board's department from the To do column, assigning nobody", async () => {
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-quick-add-backlog")).toBeTruthy())
    createWorkItem.mockResolvedValue({ workItem: { ...emptyTree("TSK-20").root } })
    fireEvent.click(screen.getByTestId("board-quick-add-backlog"))
    // The dialog is its own chunk: it arrives when the import settles.
    fireEvent.change(await screen.findByTestId("todo-new-title"), { target: { value: "Draft the launch note" } })
    fireEvent.click(screen.getByTestId("todo-new-create"))
    await waitFor(() =>
      expect(createWorkItem).toHaveBeenCalledWith({ title: "Draft the launch note", department: "platform" }),
    )
    expect(assignWorkItem).not.toHaveBeenCalled()
  })
})

describe("the Todos dash on a phone", () => {
  /** jsdom has no matchMedia; the board's ONE mobile breakpoint is 700px. */
  function stubMobileViewport() {
    const mql = (matches: boolean) => ({
      matches,
      media: "",
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })
    window.matchMedia = ((query: string) => mql(query === "(max-width: 700px)")) as unknown as typeof window.matchMedia
  }

  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia
  })

  it("the Filters pill opens the filter sheet, scoped to this board", async () => {
    stubMobileViewport()
    rows.backlog = [compact({ id: "TSK-1", status: "backlog" })]
    renderBoard("/todos/b/platform")
    fireEvent.click(await screen.findByTestId("todo-mobile-filters"))
    await waitFor(() => expect(screen.getByTestId("todo-filter-sheet")).toBeTruthy())
    // Board scoping: the groups own status, and Department reads the board's own.
    expect(screen.queryByLabelText("Status")).toBeNull()
    expect(screen.getByLabelText("Department").textContent).toContain("Platform")
    expect(screen.getByLabelText("Person")).toBeTruthy()
  })
})

describe("the department filter on the Everything board", () => {
  it("names the set department by its display name on the filter chip", async () => {
    getDepartments.mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3, displayName: "Platform engineering" }] })
    renderBoard("/todos/b/everything?department=platform")
    await waitFor(() => expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Platform engineering"))
  })

  it("names it by its display name in the phone filter sheet", async () => {
    getDepartments.mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3, displayName: "Platform engineering" }] })
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 700px)", media: "", onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      renderBoard("/todos/b/everything?department=platform")
      fireEvent.click(await screen.findByTestId("todo-mobile-filters"))
      await waitFor(() => expect(screen.getByTestId("todo-filter-sheet")).toBeTruthy())
      await waitFor(() => expect(screen.getByRole("button", { name: "Department" }).textContent).toContain("Platform engineering"))
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })
})

describe("board states (states mock §6 — stage C)", () => {
  it("filtered-empty offers the way back: No todos match + Clear filters", async () => {
    rows = {}
    renderBoard("/todos/b/platform?assignee=scout&due=week")
    const empty = await screen.findByTestId("board-filtered-empty")
    expect(empty.textContent).toContain("No todos match.")
    expect(empty.textContent).toContain("Two filters are set on this board.")
    fireEvent.click(screen.getByTestId("board-clear-filters"))
    await waitFor(() => expect(screen.queryByTestId("board-filtered-empty")).toBeNull())
    expect(screen.getByTestId("board-column-backlog")).toBeTruthy()
  })

  it("an unfiltered empty board celebrates quietly — the columns and quick-adds ARE the empty state", async () => {
    rows = {}
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-column-backlog")).toBeTruthy())
    expect(screen.queryByTestId("board-filtered-empty")).toBeNull()
  })

  it("loading keeps exact card geometry (the skeleton board)", async () => {
    listWorkItems.mockImplementation(() => new Promise(() => {}))
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-skeleton")).toBeTruthy())
    expect(screen.getByTestId("board-skeleton-closed-rail")).toBeTruthy()
    expect(screen.getByTestId("board-skeleton").children).toHaveLength(6)
  })

  it("every state under the filter bar takes 12px off its top padding, so nothing shifts when data lands", async () => {
    // The filter bar leaves a 12px gap below it (so the sticky column heads clear it); the loaded board, the
    // skeleton, the error card and the filtered-empty card each give those 12px back.
    rows = {}
    const loaded = renderBoard("/todos/b/platform")
    await waitFor(() => expect(screen.getByTestId("board-column-backlog")).toBeTruthy())
    expect(screen.getByTestId("board-column-backlog").parentElement?.className).toContain("pt-2")
    loaded.unmount()

    listWorkItems.mockImplementation(() => new Promise(() => {}))
    const loading = renderBoard("/todos/b/platform")
    expect((await screen.findByTestId("board-skeleton")).className).toContain("pt-2")
    loading.unmount()

    listWorkItems.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }))
    const failed = renderBoard("/todos/b/platform")
    expect((await screen.findByTestId("board-error")).parentElement?.className).toContain("pt-2")
    failed.unmount()

    listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => Promise.resolve(listResponse(params)))
    renderBoard("/todos/b/platform?assignee=scout&due=week")
    expect((await screen.findByTestId("board-filtered-empty")).className).toContain("pt-11")
  })

  it("a board load failure surfaces the calm error card, not a blank surface", async () => {
    listWorkItems.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }))
    renderBoard("/todos/b/platform")
    const error = await screen.findByTestId("board-error")
    expect(error.textContent).toBeTruthy()
  })
})

describe("board filter persistence (survives a return, a board switch and a new tab)", () => {
  it("restores a stored sprint filter on a fresh mount with no query string (a new tab)", async () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "sprint=active")
    renderBoard("/todos/b/home")
    await waitFor(() =>
      expect(listWorkItems.mock.calls.some(([params]) => matchOf(params, "sprint")?.values[0] === "active")).toBe(true),
    )
  })

  it("asks the gateway for every sprint in a multi-sprint link", async () => {
    renderBoard("/todos/b/home?sprint=none&sprint=active")
    await waitFor(() =>
      expect(
        listWorkItems.mock.calls.some(([params]) => params?.status && JSON.stringify(matchOf(params, "sprint")?.values) === JSON.stringify(["none", "active"])),
      ).toBe(true),
    )
  })

  it("asks the gateway for both slots: the person as humanAssignee and the agent as assignee", async () => {
    renderBoard("/todos/b/platform?person=user%3Au1&agent=scout")
    await waitFor(() =>
      expect(
        listWorkItems.mock.calls.some(([params]) => params?.status && matchOf(params, "humanAssignee")?.values[0] === "user:u1" && matchOf(params, "assignee")?.values[0] === "scout"),
      ).toBe(true),
    )
    // Every column's request carries both; none carries only one.
    const statusCalls = listWorkItems.mock.calls.map(([params]) => params).filter((p) => p?.status)
    expect(statusCalls.every((p) => matchOf(p, "humanAssignee")?.values[0] === "user:u1" && matchOf(p, "assignee")?.values[0] === "scout")).toBe(true)
  })

  it("an old link with the Assignee filter asks for the agent slot only, as it always did", async () => {
    renderBoard("/todos/b/platform?assignee=%40operator")
    await waitFor(() =>
      expect(listWorkItems.mock.calls.some(([params]) => params?.status && matchOf(params, "assignee")?.values[0] === "@operator")).toBe(true),
    )
    const statusCalls = listWorkItems.mock.calls.map(([params]) => params).filter((p) => p?.status)
    expect(statusCalls.every((p) => matchOf(p, "humanAssignee") === undefined)).toBe(true)
  })

  it("remembers a filter set that arrived in the URL", async () => {
    renderBoard("/todos/b/home?sprint=active&assignee=scout")
    await waitFor(() =>
      expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("agent=scout&sprint=active"),
    )
  })

  it("keeps the filters when the operator switches to another board", async () => {
    renderBoard("/todos/b/platform?sprint=active")
    // The initial department board load carries its own scope. Only Everything
    // drops `department`, so the assertion after the switch cannot pass on the
    // initial request.
    await waitFor(() =>
      expect(
        listWorkItems.mock.calls.some(([params]) => params?.rootDepartment === "platform" && matchOf(params, "sprint")?.values[0] === "active"),
      ).toBe(true),
    )

    // Switching boards re-renders the page with an empty query string, so this
    // exercises the stored-set restore on a route change, not just first mount.
    const trigger = await screen.findByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByTestId("board-menu-everything"))
    await waitFor(() =>
      expect(
        listWorkItems.mock.calls.some(
          ([params]) => params?.department === undefined && params?.rootsOnly === true && matchOf(params, "sprint")?.values[0] === "active",
        ),
      ).toBe(true),
    )
  })

  it("clears the stored set with the filters, so a return does not resurrect them", async () => {
    rows = {}
    renderBoard("/todos/b/platform?sprint=active")
    await waitFor(() => expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("sprint=active"))
    fireEvent.click(await screen.findByTestId("board-clear-filters"))
    await waitFor(() => {
      expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
      expect(screen.queryByTestId("board-filtered-empty")).toBeNull()
    })
  })
})
