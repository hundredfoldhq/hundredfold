import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"
import TodoBoardPage, { TodoBoard } from "../board/board-page"
import { TodosTabLocationProvider, TODOS_TAB_LOCATION_KEY } from "../board/todos-tab-location"

/* A department board shows one department. Choosing another in its Department filter opens the Everything board with the
 * choice, keeping the other filters and whatever the reader had open. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [
        { slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 3 },
        { slug: "growth", prefix: "GRO", createdAt: "2026-07-01", todoCount: 1 },
      ] }),
      getOrg: async () => ({ departments: ["platform", "growth"], employees: [] }),
    },
  }
})

type ListCall = { status?: string; department?: string; match?: { field: string; values: string[]; not?: boolean }[] }
const columnCalls = () => listWorkItems.mock.calls.map(([params]) => params as ListCall).filter((params) => params.status)
const lastCall = () => columnCalls().at(-1)!

function Address() {
  const location = useLocation()
  return <span data-testid="address">{location.pathname + location.search}</span>
}

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function renderRoute(path: string) {
  return render(
    <QueryClientProvider client={client()}>
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const address = () => screen.getByTestId("address").textContent
const tick = async (name: string) => fireEvent.click(await screen.findByRole("checkbox", { name }))

beforeEach(() => {
  localStorage.clear()
  listWorkItems.mockReset()
  listWorkItems.mockResolvedValue({ workItems: [], total: 0, totals: {}, nextOffset: null })
})

afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia
})

describe("picking departments from a department board", () => {
  it("opens Everything with both and the other filters, the panel still open for the next pick", async () => {
    renderRoute("/todos/b/platform?label=infra")
    fireEvent.click(await screen.findByTestId("filter-chip-department"))
    await tick("Growth")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=infra&department=platform&department=growth"))
    await waitFor(() => expect(lastCall().match).toContainEqual({ field: "department", values: ["platform", "growth"] }))
    expect(lastCall().department).toBeUndefined()
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("label=infra&department=platform&department=growth")
    // Same panel: the board's own department can be unticked from where the reader is.
    await tick("Platform")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=infra&department=growth"))
  })

  it("unticking the board's own department opens Everything with none, whatever was stored", async () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "department=growth")
    renderRoute("/todos/b/platform")
    fireEvent.click(await screen.findByTestId("filter-chip-department"))
    // The other boards' rows arrive with the departments; the list is settled once one of them is there.
    await screen.findByRole("checkbox", { name: "Growth" })
    await tick("Platform")
    await waitFor(() => expect(address()).toBe("/todos/b/everything"))
    await waitFor(() => expect(lastCall().department).toBeUndefined())
    expect(lastCall().match).toBeUndefined()
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
  })

  it("keeps the phone's filter sheet open across the change of board", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 700px)", media: "", onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    renderRoute("/todos/b/platform")
    fireEvent.click(await screen.findByTestId("todo-mobile-filters"))
    fireEvent.click(await screen.findByTestId("filter-sheet-department"))
    await tick("Growth")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?department=platform&department=growth"))
    expect(screen.getByTestId("todo-filter-sheet")).toBeTruthy()
    expect((screen.getByRole("checkbox", { name: "Growth" }) as HTMLInputElement).checked).toBe(true)
  })

  it("moves the chat layout's Todos tab the same way, without touching the address", async () => {
    localStorage.setItem(TODOS_TAB_LOCATION_KEY, JSON.stringify({ version: 1, board: "platform", search: "" }))
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter initialEntries={["/"]}>
          <Address />
          <TodosTabLocationProvider>
            <TodoBoard embedded />
          </TodosTabLocationProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByTestId("filter-chip-department"))
    await tick("Growth")
    await waitFor(() => expect(JSON.parse(localStorage.getItem(TODOS_TAB_LOCATION_KEY)!)).toEqual({
      version: 1, board: "everything", search: "department=platform&department=growth",
    }))
    expect(address()).toBe("/")
  })
})
