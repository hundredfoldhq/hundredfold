import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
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

const { ApiError } = await import("@/lib/api")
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

  it("keeps the press to itself, so it does not lift the card", () => {
    const lift = vi.fn()
    render(
      <AssignTriggersContext.Provider value>
        <QueryClientProvider client={new QueryClient()}>
          <BoardCard item={ALL[1]} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} onLiftPointerDown={lift} flat parentChipId="TSK-1" />
        </QueryClientProvider>
      </AssignTriggersContext.Provider>,
    )
    fireEvent.pointerDown(screen.getByTestId("board-parent-TSK-2"))
    expect(lift).not.toHaveBeenCalled()
    fireEvent.pointerDown(screen.getByTestId("board-card-TSK-2"))
    expect(lift).toHaveBeenCalledTimes(1)
  })

  it("brings a refusal into view in the picker", async () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    onTestFinished(() => { Element.prototype.scrollIntoView = original })
    Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this) }
    reparentWorkItem.mockRejectedValue(new ApiError(400, "TSK-2 cannot become a sub-task of TSK-3"))
    fireEvent.click(await chip())

    fireEvent.click(await screen.findByTestId("parent-result-TSK-3"))
    const alert = await screen.findByTestId("rail-parent-error")
    expect(scrolled).toContain(alert)
  })

  it("gives focus back without scrolling, so the scroll that closes the picker is kept", async () => {
    const trigger = await chip()
    fireEvent.click(trigger)
    await screen.findByTestId("parent-picker")
    const focus = vi.spyOn(trigger, "focus")

    fireEvent.scroll(screen.getByTestId("todo-board-scroll"))

    expect(screen.queryByTestId("parent-picker")).toBeNull()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it("anchors a chip low in the window higher, with room for the list", async () => {
    const trigger = await chip()
    trigger.getBoundingClientRect = () => ({ left: 40, top: window.innerHeight - 30, bottom: window.innerHeight - 10 }) as DOMRect
    fireEvent.click(trigger)

    const anchor = (await screen.findByTestId("parent-picker")).parentElement!
    expect(anchor.style.top).toBe(`${window.innerHeight - 410}px`)
  })

  it("puts focus on the card after a keyboard move, as the chip leaves it", async () => {
    const trigger = await chip()
    fireEvent.click(trigger) // detail 0: the keyboard's click
    fireEvent.click(await screen.findByTestId("parent-detach"))

    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("board-card-open-TSK-2")))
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
