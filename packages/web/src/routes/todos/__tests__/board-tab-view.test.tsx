import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { BoardTabHostContext } from "@/components/chat/file-open-context"
import type { WorkItemCompactWire } from "@/lib/api"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"
import { clearBoardScrollCache } from "../board/board-route"
import { clearBoardTabState, readBoardTabSearch, writeBoardTabSearch } from "../board/board-tab-state"
import BoardTabView from "../board/board-tab-view"

/* A board in a tab of its own (specs/018-todo-projects/contracts/board-link.md, Tabs): its filters are the tab's, a
 * reload brings them back, and a change of board, departments or projects swaps the tab for the one that names it. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: null, authState: { accountsEnabled: true, principal: null } }) }))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  const project = (department: string, slug: string, name: string) => ({ id: `prj_${slug}`, ref: `${department}:${slug}`, department, slug, name, description: null, archived: false })
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listProjects: async () => ({ projects: [project("growth", "launch", "Launch"), project("platform", "billing", "Billing"), project("platform", "website", "Website")] }),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [
        { slug: "platform", prefix: "PLT", createdAt: "", todoCount: 1 },
        { slug: "growth", prefix: "GRO", createdAt: "", todoCount: 0 },
      ] }),
      getOrg: async () => ({ departments: ["platform", "growth"], employees: [] }),
    },
  }
})

const CARD = {
  id: "PLT-1", version: 1, title: "Item", status: "backlog", assignee: null, department: "platform", source: "human", sourceRef: null,
  createdBy: "operator", parentId: null, rootId: "PLT-1", depth: 0, dueAt: null, labels: [], blocked: false,
  updatedAt: "2026-07-23T08:00:00.000Z", rank: null, project: null,
} as unknown as WorkItemCompactWire

type Call = { status?: string; rootDepartment?: string; match?: { field: string; values: string[] }[] }
const sent = (): Call | undefined => listWorkItems.mock.calls.map(([params]) => params as Call).filter((params) => params.status === "backlog").at(-1)
const matched = (field: string) => sent()?.match?.find((entry) => entry.field === field)?.values

const replaced = vi.fn()
/** The layout's part: the tab on screen, swapped as the view asks. */
function Tab({ first }: { first: string }) {
  const [tabId, setTabId] = useState(first)
  const host = {
    open: () => {},
    replace: (fromId: string, toId: string, search: string) => {
      replaced(fromId, toId, search)
      writeBoardTabSearch(toId, search)
      setTabId(toId)
    },
  }
  return (
    <BoardTabHostContext.Provider value={host}>
      <span data-testid="tab">{tabId}</span>
      <BoardTabView tabId={tabId} />
    </BoardTabHostContext.Provider>
  )
}

function renderTab(tabId: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Tab first={tabId} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const chip = async (field: string) => fireEvent.click(await screen.findByTestId(`filter-chip-${field}`))
const tick = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("checkbox", { name }))

const SEVERAL = "board:everything?project=growth:launch&project=platform:website"
const REMEMBERED = "label=chore&department=growth"

beforeEach(() => {
  clearBoardScrollCache()
  localStorage.clear()
  sessionStorage.clear()
  clearBoardTabState(SEVERAL)
  localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, REMEMBERED)
  replaced.mockClear()
  listWorkItems.mockReset()
  listWorkItems.mockImplementation(async (params: Call) => {
    const items = params.status === "backlog" ? [CARD] : []
    return { workItems: items, total: items.length, totals: { backlog: items.length }, nextOffset: null }
  })
})

describe("a board's own tab", () => {
  it("shows its id's projects and its own filters, not the remembered ones, again after a reload", async () => {
    writeBoardTabSearch(SEVERAL, "label=bug")
    const first = renderTab(SEVERAL)
    await waitFor(() => expect(matched("project")).toEqual(["growth:launch", "platform:website"]))
    expect(matched("label")).toEqual(["bug"])
    expect(matched("department")).toBeUndefined()
    first.unmount()
    listWorkItems.mockClear()
    renderTab(SEVERAL)
    await waitFor(() => expect(matched("label")).toEqual(["bug"]))
    expect(matched("project")).toEqual(["growth:launch", "platform:website"])
  })

  it("keeps a filter that is no part of its key in its own record", async () => {
    writeBoardTabSearch(SEVERAL, "label=bug")
    renderTab(SEVERAL)
    await chip("label")
    await tick("bug")
    await waitFor(() => expect(readBoardTabSearch(SEVERAL)).toBe(""))
    expect(replaced).not.toHaveBeenCalled()
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe(REMEMBERED)
  })

  it("is swapped for another when its projects change", async () => {
    writeBoardTabSearch(SEVERAL, "label=bug")
    renderTab(SEVERAL)
    await chip("project")
    await tick("Billing")
    const next = "board:everything?project=growth:launch&project=platform:billing&project=platform:website"
    await waitFor(() => expect(screen.getByTestId("tab").textContent).toBe(next))
    expect(replaced).toHaveBeenCalledWith(SEVERAL, next, "label=bug")
    await waitFor(() => expect(matched("project")).toContain("platform:billing"))
    // The panel stays for the next tick.
    expect(screen.getByRole("checkbox", { name: /^Billing/ })).toBeTruthy()
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe(REMEMBERED)
  })

  it("is swapped when a chip leaves the board, dropping what the next one does not apply", async () => {
    renderTab("board:platform?project=platform:website")
    await chip("department")
    await tick("Growth")
    await waitFor(() => expect(screen.getByTestId("tab").textContent).toBe("board:everything?department=growth&department=platform&project=platform:website"))
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe(REMEMBERED)
  })

  it("is swapped when the title menu changes board, with its filters", async () => {
    writeBoardTabSearch("board:platform", "label=bug")
    renderTab("board:platform")
    await waitFor(() => expect(screen.getByTestId("board-switcher").getAttribute("aria-haspopup")).toBe("dialog"))
    fireEvent.click(screen.getByTestId("board-switcher"))
    fireEvent.click(await screen.findByTestId("board-menu-everything"))
    await waitFor(() => expect(replaced).toHaveBeenCalledWith("board:platform", "board:everything", "label=bug"))
  })

  it("says a project that is not there is not available, with a way to Everything in the same tab", async () => {
    renderTab("board:platform:gone")
    expect(await screen.findByTestId("board-unavailable")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Go to Everything" }))
    await waitFor(() => expect(screen.getByTestId("tab").textContent).toBe("board:everything"))
  })

  it("shows an empty board that says so for a project filter that names nothing", async () => {
    listWorkItems.mockResolvedValue({ workItems: [], total: 0, nextOffset: null, unavailable: 1 })
    renderTab("board:platform?project=platform:gone")
    expect((await screen.findAllByTestId("board-projects-unavailable"))[0]).toBeTruthy()
  })

  it("has Copy link and no way to open itself in another tab", async () => {
    renderTab(SEVERAL)
    expect(await screen.findByTestId("board-copy-link")).toBeTruthy()
    expect(screen.queryByTestId("board-open-tab")).toBeNull()
  })
})
