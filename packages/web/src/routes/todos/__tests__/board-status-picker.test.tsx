import { Notices } from "@/components/ui/notices"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { AssignTriggersContext } from "../board/assign-triggers"
import { BoardCard } from "../board/card"
import { CascadeCloseHost } from "../cascade-close-host"

/* A board card's status circle opens the Todo page's status picker, so a Todo can be moved (to done, say) without leaving
 * the board. The press is the circle's own: it neither opens the Todo nor lifts the card. */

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

const { ApiError } = await import("@/lib/api")
const listWorkItems = vi.fn()
const setWorkItemStatus = vi.fn()
const getWorkItemTrees = vi.fn()
const getWorkItemTree = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 1 }] }),
      getOrg: vi.fn().mockResolvedValue({ departments: ["platform"], employees: [] }),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
    },
  }
})

function todo(status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id: "TSK-1", version: 1, title: "Ship the importer", status, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: "TSK-1", depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-31T08:00:00.000Z", rank: null,
  } as WorkItemCompactWire
}

let row = todo("in_review")

/** TSK-1's own tree, as the gateway gives it, with these sub-Todos. */
function treeWith(...children: Array<{ id: string; status: WorkItemStatusWire }>) {
  return { tree: { root: { id: "TSK-1", children: children.map((child) => ({ ...child, title: "Write the parser", children: [] })) } } }
}

function serve(params: { status?: WorkItemStatusWire }): WorkItemListWire {
  const items = [row].filter((item) => !params.status || item.status === params.status)
  return { workItems: items, total: items.length, nextOffset: null }
}

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={["/todos/b/everything"]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<div data-testid="task-probe" />} />
        </Routes>
      </MemoryRouter>
      <CascadeCloseHost />
    </QueryClientProvider>,
  )
}

/** The status circle on TSK-1's card. */
async function circle() {
  renderBoard()
  return screen.findByTestId("status-trigger-TSK-1")
}

const originalMatchMedia = window.matchMedia

function usePhoneViewport() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 700px)",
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
  memberSession = false
  row = todo("in_review")
  listWorkItems.mockImplementation((params) => Promise.resolve(serve(params)))
  getWorkItemTrees.mockResolvedValue({ trees: {} })
  getWorkItemTree.mockResolvedValue(treeWith())
  setWorkItemStatus.mockImplementation((_id: string, status: WorkItemStatusWire) => {
    row = { ...row, status, version: 2 }
    return Promise.resolve({ workItem: row, escalated: false })
  })
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

describe("a board card's status circle", () => {
  it("names the status, and opens the status picker without opening the Todo", async () => {
    const trigger = await circle()
    expect(trigger.getAttribute("aria-label")).toBe("In review. Change status of TSK-1")

    fireEvent.click(trigger)

    expect(await screen.findByTestId("status-option-done")).toBeTruthy()
    expect(within(screen.getByTestId("status-picker")).getByTestId("status-option-in_review")).toBeTruthy()
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("moves the Todo to done, and the card leaves In review without a reload", async () => {
    fireEvent.click(await circle())

    fireEvent.click(await screen.findByTestId("status-option-done"))

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-1", "done"))
    await waitFor(() => expect(screen.queryByTestId("status-picker")).toBeNull())
    await waitFor(() => expect(screen.queryByTestId("board-card-TSK-1")).toBeNull())
    expect(await screen.findByText("TSK-1 moved to Done")).toBeTruthy()
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("puts the card back and says why when the move is refused", async () => {
    setWorkItemStatus.mockRejectedValue(new ApiError(409, "TSK-1 is still running"))
    fireEvent.click(await circle())

    fireEvent.click(await screen.findByTestId("status-option-done"))

    expect(await screen.findByText("TSK-1 is still running")).toBeTruthy()
    expect(screen.getByTestId("board-card-TSK-1")).toBeTruthy()
  })

  it.each([["Enter", "{Enter}"], ["Space", " "]])("opens from the keyboard with %s, and Escape gives the circle its focus back", async (_name, key) => {
    const user = userEvent.setup()
    const trigger = await circle()
    trigger.focus()

    await user.keyboard(key)
    const picker = await screen.findByTestId("status-picker")
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true))

    await user.keyboard("{Escape}")
    expect(screen.queryByTestId("status-picker")).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("puts focus on the card's title after a keyboard move to another column", async () => {
    fireEvent.click(await circle()) // detail 0: the keyboard's click

    fireEvent.click(await screen.findByTestId("status-option-executing"))

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-1", "executing"))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("board-card-open-TSK-1")))
  })

  it("closes on a second press", async () => {
    const trigger = await circle()

    fireEvent.click(trigger, { detail: 1 })
    await screen.findByTestId("status-option-done")
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger, { detail: 1 })

    expect(screen.queryByTestId("status-picker")).toBeNull()
  })

  // The board holds sub-Todo counts for only its first cards, so this Todo has none here: the picker reads its own tree.
  it("closes open sub-Todos with it, asking first, on a card the board has no tree for", async () => {
    getWorkItemTree.mockResolvedValue(treeWith({ id: "TSK-2", status: "backlog" }))
    fireEvent.click(await circle())

    const done = await screen.findByTestId("status-option-done")
    expect(done.textContent).toContain("also closes 1 open sub-Todo")
    fireEvent.click(done)

    const confirm = await screen.findByTestId("cascade-close-confirm")
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false))
    fireEvent.click(confirm)

    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-1", "done", undefined, { cascade: true }))
  })

  it("offers no moves until the sub-Todos are read, and says when they cannot be", async () => {
    let fail: (cause: Error) => void = () => {}
    getWorkItemTree.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    fireEvent.click(await circle())

    const picker = await screen.findByTestId("status-picker")
    expect(picker.textContent).toContain("Checking sub-Todos")
    expect(within(picker).queryByTestId("status-option-done")).toBeNull()

    fail(new Error("offline"))
    await waitFor(() => expect(screen.getByTestId("status-picker").textContent).toContain("could not be read"))
    expect(screen.queryByTestId("status-option-done")).toBeNull()
  })

  it("leaves the card's title opening the Todo", async () => {
    await circle()

    fireEvent.click(screen.getByTestId("board-card-open-TSK-1"))

    expect(await screen.findByTestId("task-probe")).toBeTruthy()
    expect(screen.queryByTestId("status-picker")).toBeNull()
  })

  it("opens the picker as a sheet on a phone", async () => {
    usePhoneViewport()

    fireEvent.click(await circle())

    const sheet = await screen.findByRole("dialog", { name: "Status" })
    expect(await within(sheet).findByTestId("status-option-done")).toBeTruthy()
  })

  it("keeps the press to itself, so it does not lift the card", () => {
    const lift = vi.fn()
    render(
      <AssignTriggersContext.Provider value>
        <QueryClientProvider client={new QueryClient()}>
          <Notices />
          <BoardCard item={row} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} onLiftPointerDown={lift} />
        </QueryClientProvider>
      </AssignTriggersContext.Provider>,
    )
    fireEvent.pointerDown(screen.getByTestId("status-trigger-TSK-1"))
    expect(lift).not.toHaveBeenCalled()
  })

  it("only shows the status to a board member", () => {
    memberSession = true
    render(
      <AssignTriggersContext.Provider value>
        <QueryClientProvider client={new QueryClient()}>
          <Notices />
          <BoardCard item={row} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} />
        </QueryClientProvider>
      </AssignTriggersContext.Provider>,
    )
    expect(screen.queryByTestId("status-trigger-TSK-1")).toBeNull()
    expect(screen.getByRole("img", { name: "In review" })).toBeTruthy()
  })
})
