import { latestNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { AutoDispatchOffMark, autoDispatchApplies, autoDispatchOff } from "../auto-dispatch-mark"
import { titleOf } from "@/test/board-card"

/* Auto-dispatch on the Todo list and the board's card menu: a Todo that opted out of the board walk is marked on its
 * list row (and only that one, and only while the walk could start it), and the same right-click / Shift+F10 menu a
 * board card has turns it on or off through the Todo page's own write, `{ autoStart }` and nothing else. */

type Principal = { kind: "operator" } | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: string }[] }
let principal: Principal = { kind: "operator" }
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, hasAccounts: true, principal } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const authFetch = vi.fn()
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authFetch: (...args: unknown[]) => authFetch(...args),
}))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      setWorkItemStatus: vi.fn(),
      updateWorkItem: vi.fn(),
      setWorkItemKept: vi.fn(),
      dispatchTodo: vi.fn(),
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

vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: vi.fn().mockResolvedValue({ sprints: [] }) } }
})

function compact(id: string, status: WorkItemStatusWire, autoStart?: boolean): WorkItemCompactWire {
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
    ...(autoStart === undefined ? {} : { autoStart }),
    updatedAt: "2026-07-23T08:00:00.000Z",
    rank: null,
  }
}

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={["/todos/b/platform"]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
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
const rightClick = (element: Element) => fireEvent.contextMenu(element, { clientX: 120, clientY: 90 })
/** The marks in the Todo list: the board's cards are mounted beside it and carry the same marks. */
const listMarks = () => within(screen.getByTestId("todo-list-scroll"))
const menuOf = async () => within(await screen.findByTestId("board-card-menu"))

/** The gateway: a write sticks, so the next read of the list carries it. */
function gatewayKeepsWrites() {
  authFetch.mockImplementation(async (url: string, init: RequestInit) => {
    const id = /work-items\/([^/]+)\/dispatch-config/.exec(url)![1]
    const { autoStart } = JSON.parse(init.body as string) as { autoStart: boolean }
    for (const list of Object.values(rows)) for (const item of list ?? []) if (item.id === id) item.autoStart = autoStart
    return { ok: true, json: async () => ({ dispatchConfig: { autoStart } }) }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  principal = { kind: "operator" }
  setViewport(false)
  rows = {
    backlog: [compact("TSK-1", "backlog"), compact("TSK-2", "backlog", false)],
    executing: [compact("TSK-3", "executing", true)],
    blocked: [compact("TSK-5", "blocked", false)],
    in_review: [compact("TSK-4", "in_review", false)],
    done: [compact("TSK-6", "done", false)],
  }
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) => {
    const items = rows[params.status!] ?? []
    return Promise.resolve({ workItems: items.map((item) => ({ ...item })), total: items.length, nextOffset: null } satisfies WorkItemListWire)
  })
  gatewayKeepsWrites()
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

/** The phone's list view, which is where the Todo list is drawn. */
async function renderList() {
  setViewport(true)
  localStorage.setItem("hundredfold-board-phone-view", "list")
  const view = renderBoard()
  await screen.findByTestId("todo-list-row-TSK-1")
  return view
}

describe("the auto-dispatch mark", () => {
  it("reads only an explicit false as off, and only where the board walk could start the Todo", () => {
    expect(autoDispatchOff({ autoStart: false })).toBe(true)
    expect(autoDispatchOff({ autoStart: true })).toBe(false)
    expect(autoDispatchOff({})).toBe(false)
    expect(["backlog", "executing", "blocked"].map((status) => autoDispatchApplies({ status } as never))).toEqual([true, true, true])
    expect(["in_review", "done", "cancelled"].map((status) => autoDispatchApplies({ status } as never))).toEqual([false, false, false])
  })

  it("draws nothing for a default Todo, and says what off means for an opted-out one", () => {
    const { container, rerender } = render(<AutoDispatchOffMark item={{ id: "TSK-1", status: "backlog" }} />)
    expect(container.firstChild).toBeNull()
    rerender(<AutoDispatchOffMark item={{ id: "TSK-1", status: "backlog", autoStart: true }} />)
    expect(container.firstChild).toBeNull()
    rerender(<AutoDispatchOffMark item={{ id: "TSK-1", status: "backlog", autoStart: false }} />)
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Auto-dispatch off: the board walk never starts this Todo")
    expect(screen.getByRole("img").getAttribute("title")).toBe("Auto-dispatch off: the board walk never starts this Todo")
  })

  it("is hidden for a Todo the walk never starts: in review, done, cancelled", () => {
    for (const status of ["in_review", "done", "cancelled"] as const) {
      const { container, unmount } = render(<AutoDispatchOffMark item={{ id: "TSK-9", status, autoStart: false }} />)
      expect(container.firstChild).toBeNull()
      unmount()
    }
  })
})

describe("the Todo list", () => {
  it("marks the Todos that opted out and leaves the default ones, and the ones the walk never starts, unmarked", async () => {
    await renderList()
    expect(listMarks().getByTestId("auto-dispatch-off-TSK-2")).toBeTruthy()
    expect(listMarks().getByTestId("auto-dispatch-off-TSK-5")).toBeTruthy()
    expect(listMarks().queryByTestId("auto-dispatch-off-TSK-1")).toBeNull()
    expect(listMarks().queryByTestId("auto-dispatch-off-TSK-3")).toBeNull()
    // In review: off, but the walk would not start it either way.
    expect(listMarks().queryByTestId("auto-dispatch-off-TSK-4")).toBeNull()
  })

  it("turns auto-dispatch off from a right-click on a row, and the row shows it", async () => {
    await renderList()
    const row = screen.getByTestId("todo-list-row-TSK-1")
    expect(rightClick(row)).toBe(false)
    const menu = await menuOf()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    fireEvent.click(menu.getByRole("menuitem", { name: "Turn auto-dispatch off" }))

    await waitFor(() => expect(listMarks().getByTestId("auto-dispatch-off-TSK-1")).toBeTruthy())
    // The Todo page's own write: { autoStart } and nothing else, so the engine, model and skills stay.
    expect(authFetch).toHaveBeenCalledTimes(1)
    const [url, init] = authFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/work-items/TSK-1/dispatch-config")
    expect(init.method).toBe("PUT")
    expect(JSON.parse(init.body as string)).toEqual({ autoStart: false })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
  })

  it("shows the change before the gateway has answered the write", async () => {
    authFetch.mockReturnValue(new Promise(() => {})) // a write that never settles
    await renderList()
    rightClick(screen.getByTestId("todo-list-row-TSK-1"))
    await menuOf()
    fireEvent.click(screen.getByRole("menuitem", { name: "Turn auto-dispatch off" }))
    await waitFor(() => expect(listMarks().getByTestId("auto-dispatch-off-TSK-1")).toBeTruthy())
  })

  it("turns it back on for a Todo that is off, and the mark goes", async () => {
    await renderList()
    rightClick(screen.getByTestId("todo-list-row-TSK-2"))
    const menu = await menuOf()
    expect(menu.queryByRole("menuitem", { name: "Turn auto-dispatch off" })).toBeNull()
    fireEvent.click(menu.getByRole("menuitem", { name: "Turn auto-dispatch on" }))

    await waitFor(() => expect(listMarks().queryByTestId("auto-dispatch-off-TSK-2")).toBeNull())
    expect(JSON.parse((authFetch.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({ autoStart: true })
  })

  it("opens the same menu from the keyboard on a focused row, and puts focus back on it", async () => {
    await renderList()
    const row = screen.getByTestId("todo-list-row-TSK-1")
    row.focus()
    fireEvent.keyDown(row, { key: "F10", shiftKey: true })
    const menu = await menuOf()
    await waitFor(() => expect(menu.getByTestId("board-card-open")).toBe(document.activeElement))
    expect(menu.getByTestId("board-card-auto-dispatch").textContent).toBe("Turn auto-dispatch off")
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(row))

    row.focus()
    fireEvent.keyDown(row, { key: "ContextMenu" })
    await menuOf()
  })

  it("offers no auto-dispatch row on a Todo the walk never starts", async () => {
    await renderList()
    rightClick(screen.getByTestId("todo-list-row-TSK-4"))
    const menu = await menuOf()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    expect(menu.queryByTestId("board-card-auto-dispatch")).toBeNull()
  })

  it("says so, and leaves the row as it was, when the gateway refuses the change", async () => {
    authFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "setting a Todo's dispatch config requires the operator" }) })
    await renderList()
    rightClick(screen.getByTestId("todo-list-row-TSK-1"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-auto-dispatch"))

    await waitFor(() => expect(latestNotice()).toBe("TSK-1: you can't change auto-dispatch for this Todo"))
    expect(listMarks().queryByTestId("auto-dispatch-off-TSK-1")).toBeNull()
  })

  it("says so when the write fails for any other reason", async () => {
    authFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "boom" }) })
    await renderList()
    rightClick(screen.getByTestId("todo-list-row-TSK-1"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-auto-dispatch"))
    await waitFor(() => expect(latestNotice()).toBe("TSK-1: couldn't change auto-dispatch"))
  })

  it("has no row menu for a board member, who cannot change a Todo's dispatch config", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }
    await renderList()
    await act(async () => {})
    expect(rightClick(screen.getByTestId("todo-list-row-TSK-1"))).toBe(true)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })
})

describe("the board card's menu", () => {
  it("has the same row, reading the card's state, and writes the same way", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    await menuOf()
    expect(screen.getByTestId("board-card-auto-dispatch").textContent).toBe("Turn auto-dispatch off")
    fireEvent.click(screen.getByTestId("board-card-auto-dispatch"))
    await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1))
    expect(authFetch.mock.calls[0][0]).toBe("/api/work-items/TSK-1/dispatch-config")
    expect(JSON.parse((authFetch.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({ autoStart: false })

    await waitFor(() => expect(rows.backlog![0].autoStart).toBe(false))
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    rightClick(screen.getByTestId("board-card-TSK-1"))
    await menuOf()
    await waitFor(() => expect(screen.getByTestId("board-card-auto-dispatch").textContent).toBe("Turn auto-dispatch on"))
  })

  it("opens from the keyboard on a card with the row in it, and shows a refusal in the board's callout", async () => {
    authFetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "no" }) })
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-2")
    titleOf(card).focus()
    fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
    await menuOf()
    expect(screen.getByTestId("board-card-auto-dispatch").textContent).toBe("Turn auto-dispatch on")
    fireEvent.click(screen.getByTestId("board-card-auto-dispatch"))
    await waitFor(() => expect(latestNotice()).toMatch(/you can't change auto-dispatch/))
  })

  it("marks the cards that opted out, like the list's rows, and leaves the rest and the ones the walk never starts", async () => {
    renderBoard()
    const card = (id: string) => within(screen.getByTestId(`board-card-${id}`))
    await screen.findByTestId("board-card-TSK-1")
    expect(card("TSK-2").getByTestId("auto-dispatch-off-TSK-2").getAttribute("title")).toBe("Auto-dispatch off: the board walk never starts this Todo")
    expect(card("TSK-5").getByTestId("auto-dispatch-off-TSK-5")).toBeTruthy()
    expect(card("TSK-1").queryByTestId("auto-dispatch-off-TSK-1")).toBeNull()
    expect(card("TSK-4").queryByTestId("auto-dispatch-off-TSK-4")).toBeNull()
  })

  it("shows a play glyph on the cards the walk may start, beside the cost on the bottom row", async () => {
    renderBoard()
    const card = (id: string) => within(screen.getByTestId(`board-card-${id}`))
    await screen.findByTestId("board-card-TSK-1")
    const on = card("TSK-1").getByTestId("auto-dispatch-on-TSK-1")
    expect(on.getAttribute("title")).toBe("Auto-dispatch on: the board walk starts this Todo when it is ready")
    const bottom = screen.getByTestId("board-card-TSK-1").lastElementChild as HTMLElement
    expect(bottom.contains(on)).toBe(true)
    expect(bottom.querySelector('[data-testid="prio-bars"]')).toBeTruthy()
    expect(card("TSK-2").queryByTestId("auto-dispatch-on-TSK-2")).toBeNull()
    expect(card("TSK-4").queryByTestId("auto-dispatch-on-TSK-4")).toBeNull()
  })

  it("leaves it out for a Todo in review", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-4"))
    await menuOf()
    expect(screen.queryByTestId("board-card-auto-dispatch")).toBeNull()
  })
})
