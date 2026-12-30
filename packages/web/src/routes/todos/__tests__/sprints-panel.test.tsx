import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useMemo, useState } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemListWire, WorkItemStatusWire } from "@/lib/api"
import type { SprintWire } from "@/lib/sprint-api"
import { filtersToSearchParams } from "@/lib/todo-filters"
import { guardHeldKeys } from "@/lib/held-key"
import { TabHostContext, TabStateContext } from "@/components/shell/tabs/tab-state"
import { TODOS_TAB_ID, todoBoardTabId } from "@/routes/chat/layout/core-tab-ids"
import { clearBoardScrollCache } from "../board/board-route"
import { clearTodosTabLocationMemory, seedTodosTabLocation } from "../board/todos-tab-location"

/* The sprint planner is a panel of the Todos board tab, not a pop-up: it takes the board's body with a way back, and
 * whether it is open (and which sprint it is completing) is the tab's own state, so a tab switch and a reload keep it. */

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: vi.fn().mockResolvedValue({ trees: {} }),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({ departments: [], employees: [] }),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
      setWorkItemStatus: vi.fn(),
      updateWorkItem: vi.fn(),
    },
  }
})

function sprint(over: Partial<SprintWire> & { id: string; name: string }): SprintWire {
  return { status: "planned", goal: null, startsAt: null, endsAt: null, createdAt: "2026-10-01T09:00:00.000Z", startedAt: null, closedAt: null, open: 0, total: 0, ...over }
}
const ACTIVE = sprint({ id: "spr_aaaaaaaaaaaa", name: "Sprint 1", status: "active", open: 3, total: 5 })
const NEXT = sprint({ id: "spr_bbbbbbbbbbbb", name: "Sprint 2" })

vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: vi.fn().mockResolvedValue({ sprints: [ACTIVE, NEXT] }) } }
})

const { default: TodosTabView } = await import("../board/todos-tab-view")
const { default: SubBoardTabView } = await import("../board/sub-board-tab-view")

beforeAll(async () => {
  await import("../sprints/sprints-panel")
})

let tabState: Record<string, unknown> = {}

/** The workspace's side of a tab: its state by id, the setter, and whether the Todos tab is the one drawn. */
function Workspace({ client }: { client: QueryClient }) {
  const [state, setState] = useState<Record<string, unknown>>(tabState)
  const [shown, setShown] = useState<"todos" | "chat">("todos")
  const host = useMemo(() => ({
    focusedTabId: shown === "todos" ? TODOS_TAB_ID : "chat",
    setTabState: (tabId: string, next: unknown) => setState((current) => {
      const copy = { ...current }
      if (next && typeof next === "object" && Object.keys(next).length) copy[tabId] = next
      else delete copy[tabId]
      tabState = copy
      return copy
    }),
  }), [shown])
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos"]}>
        <TabHostContext.Provider value={host}>
          <TabStateContext.Provider value={state}>
            <button type="button" data-testid="show-chat" onClick={() => setShown("chat")} />
            <button type="button" data-testid="show-todos" onClick={() => setShown("todos")} />
            {shown === "todos" ? <TodosTabView /> : <span data-testid="chat-tab" />}
          </TabStateContext.Provider>
        </TabHostContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<Workspace client={client} />)
}

async function manageSprints() {
  const chip = await screen.findByTestId("filter-chip-sprint")
  fireEvent.pointerDown(chip, { button: 0, pointerType: "mouse" })
  fireEvent.click(chip)
  fireEvent.click(await screen.findByTestId("filter-panel-manage"))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  tabState = {}
  clearBoardScrollCache()
  clearTodosTabLocationMemory()
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }) =>
    Promise.resolve({ workItems: [], total: 0, nextOffset: null, totals: { [params.status!]: 0 } } as WorkItemListWire))
})

describe("the sprint planner in the Todos tab", () => {
  it("opens from Manage sprints inside the board tab, as a panel with a way back, never a dialog", async () => {
    mount()
    await manageSprints()
    const panel = await screen.findByTestId("sprints-panel")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(panel.closest("[role=dialog]")).toBeNull()
    expect(await within(panel).findByTestId(`sprint-row-${ACTIVE.id}`)).toBeTruthy()
    // It takes the board's body: the columns are not on screen while it is.
    expect(screen.queryByTestId("todo-board-scroll")?.closest("[hidden]") ?? null).not.toBeNull()

    fireEvent.click(within(panel).getByTestId("sprints-panel-close"))
    await waitFor(() => expect(screen.queryByTestId("sprints-panel")).toBeNull())
    expect(tabState[TODOS_TAB_ID]).toBeUndefined()
  })

  it("keeps the planner open across a tab switch, as the tab's own state", async () => {
    mount()
    await manageSprints()
    await screen.findByTestId("sprints-panel")
    expect(tabState[TODOS_TAB_ID]).toMatchObject({ planner: {} })

    act(() => { fireEvent.click(screen.getByTestId("show-chat")) })
    expect(screen.queryByTestId("sprints-panel")).toBeNull()
    act(() => { fireEvent.click(screen.getByTestId("show-todos")) })
    expect(await screen.findByTestId("sprints-panel")).toBeTruthy()
  })

  it("opens from a stored tab state alone, as a reload brings it back", async () => {
    tabState = { [TODOS_TAB_ID]: { planner: { completing: ACTIVE.id } } }
    mount()
    const panel = await screen.findByTestId("sprints-panel")
    expect(await within(panel).findByTestId("sprint-complete-panel")).toBeTruthy()
  })

  it("is not closed by the repeats of the Enter that opened it", async () => {
    const stop = guardHeldKeys()
    seedTodosTabLocation({ kind: "everything" }, filtersToSearchParams({ status: "open", fields: { sprint: { values: [ACTIVE.id] } } }).toString())
    mount()
    const actions = await screen.findByTestId("sprint-strip-actions")
    fireEvent.pointerDown(actions, { button: 0, pointerType: "mouse" })
    fireEvent.click(actions)
    const complete = await screen.findByTestId("sprint-strip-complete")
    fireEvent.keyDown(complete, { key: "Enter" })
    fireEvent.click(complete)
    // In a browser the panel takes focus on its way back, under the key still held.
    const back = await screen.findByTestId("sprints-panel-close")

    expect(fireEvent.keyDown(back, { key: "Enter", repeat: true })).toBe(false)
    expect(fireEvent.keyDown(back, { key: "Enter" })).toBe(true)
    stop()
  })

  it("Complete sprint on the strip opens the planner on that sprint's complete step", async () => {
    seedTodosTabLocation({ kind: "everything" }, filtersToSearchParams({ status: "open", fields: { sprint: { values: [ACTIVE.id] } } }).toString())
    mount()
    const actions = await screen.findByTestId("sprint-strip-actions")
    fireEvent.pointerDown(actions, { button: 0, pointerType: "mouse" })
    fireEvent.click(actions)
    fireEvent.click(await screen.findByTestId("sprint-strip-complete"))
    const panel = await screen.findByTestId("sprints-panel")
    expect(await within(panel).findByTestId("sprint-complete-panel")).toBeTruthy()
    expect(within(panel).getByTestId("sprint-complete-panel").textContent).toContain("3 unfinished Todos")
    expect(tabState[TODOS_TAB_ID]).toMatchObject({ planner: { completing: ACTIVE.id } })
    expect(screen.queryByRole("dialog")).toBeNull()

    // Back from the complete step goes to the list, still in the panel.
    fireEvent.click(within(panel).getByRole("button", { name: "Back" }))
    await waitFor(() => expect(within(screen.getByTestId("sprints-panel")).queryByTestId("sprint-complete-panel")).toBeNull())
    expect(tabState[TODOS_TAB_ID]).toMatchObject({ planner: {} })
  })
})

describe("the sprint planner in a sub-board tab", () => {
  it("is that tab's own: opening it keeps it in the todo-board tab's state, never the Todos tab's, and draws no dialog", async () => {
    const setTabState = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const boardTab = todoBoardTabId("TSK-1")
    const root = {
      id: "TSK-1", version: 1, title: "Ship the importer", status: "executing", assignee: null, department: "platform", source: "human",
      sourceRef: null, createdBy: "operator", parentId: null, rootId: "TSK-1", depth: 0, dueAt: null, labels: [], blocked: false,
      updatedAt: "2026-10-01T09:00:00.000Z", rank: null, body: null, priority: 2, rounds: 0, budgetUsd: null,
      createdAt: "2026-10-01T09:00:00.000Z", closedAt: null, children: [],
    }
    const { api } = await import("@/lib/api")
    vi.mocked(api.getWorkItemTrees).mockResolvedValue({ trees: { "TSK-1": { root, totals: {}, spendUsd: 0 } } } as never)
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <TabHostContext.Provider value={{ focusedTabId: boardTab, setTabState }}>
            <TabStateContext.Provider value={{}}>
              <SubBoardTabView todoId="TSK-1" />
            </TabStateContext.Provider>
          </TabHostContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const view = await screen.findByTestId("sub-board-tab-view")
    const chip = await within(view).findByTestId("filter-chip-sprint")
    fireEvent.pointerDown(chip, { button: 0, pointerType: "mouse" })
    fireEvent.click(chip)
    fireEvent.click(await screen.findByTestId("filter-panel-manage"))
    await waitFor(() => expect(setTabState).toHaveBeenCalledWith(boardTab, expect.objectContaining({ planner: {} })))
    expect(setTabState.mock.calls.every(([tabId]) => tabId === boardTab)).toBe(true)
    expect(screen.queryByRole("dialog")).toBeNull()
    vi.mocked(api.getWorkItemTrees).mockResolvedValue({ trees: {} })
  })
})
