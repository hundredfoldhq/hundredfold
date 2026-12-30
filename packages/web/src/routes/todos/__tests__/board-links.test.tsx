import { findNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { BoardTabHostContext, type BoardTabHost } from "@/components/chat/file-open-context"
import type { WorkItemCompactWire } from "@/lib/api"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"

/* "Copy link" and "Open in its own tab" on every board, and the board's own address: both hold only what the board
 * applies (specs/018-todo-projects/contracts/board-link.md), while what it ignores stays remembered. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: null, authState: { accountsEnabled: true, principal: null } }) }))

const copyText = vi.fn()
vi.mock("@/platform", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/platform")>()), copyText: (text: string) => copyText(text) }))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  const project = (department: string, slug: string, name: string) => ({ id: `prj_${slug}`, ref: `${department}:${slug}`, department, slug, name, description: null, archived: false })
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listProjects: async () => ({ projects: [project("growth", "launch", "Launch"), project("platform", "website", "Website")] }),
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

function Address() {
  const location = useLocation()
  return <span data-testid="address">{decodeURIComponent(location.pathname + location.search)}</span>
}
const address = () => screen.getByTestId("address").textContent
const remembered = () => decodeURIComponent(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY) ?? "")

function renderBoard(path: string, host: BoardTabHost | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <BoardTabHostContext.Provider value={host}>
          <Routes>
            <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          </Routes>
        </BoardTabHostContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openBoardMenu() {
  const trigger = await screen.findByTestId("department-board-menu")
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
  fireEvent.click(trigger)
}

/** The path and query of the link put on the clipboard. */
const copied = () => {
  const link = new URL(copyText.mock.calls.at(-1)![0] as string)
  expect(link.origin).toBe(window.location.origin)
  return decodeURIComponent(link.pathname + link.search)
}

beforeEach(() => {
  clearBoardScrollCache()
  localStorage.clear()
  sessionStorage.clear()
  copyText.mockReset()
  copyText.mockResolvedValue({ status: "performed" })
  listWorkItems.mockReset()
  listWorkItems.mockImplementation(async (params: { status?: string }) => {
    const items = params.status === "backlog" ? [CARD] : []
    return { workItems: items, total: items.length, totals: { backlog: items.length }, nextOffset: null }
  })
})

describe("a department's board with another department's project remembered", () => {
  beforeEach(() => localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "label=bug&project=growth:launch"))

  it("leaves it out of its address and keeps it remembered", async () => {
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-1")
    await waitFor(() => expect(address()).toBe("/todos/b/platform?label=bug"))
    expect(remembered()).toBe("label=bug&project=growth:launch")
  })

  it("leaves it out of the copied link, which is in the board's menu", async () => {
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("board-copy-link")).toBeNull()
    await openBoardMenu()
    fireEvent.click(await screen.findByTestId("board-copy-link"))
    expect(copied()).toBe("/todos/b/platform?label=bug")
    expect(await findNotice()).toBe("Link copied")
  })

  it("still has it on Everything afterwards", async () => {
    const first = renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-1")
    fireEvent.click(await screen.findByTestId("filter-chip-label"))
    fireEvent.click(await screen.findByRole("checkbox", { name: "bug" }))
    await waitFor(() => expect(address()).toBe("/todos/b/platform"))
    first.unmount()
    renderBoard("/todos/b/everything")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?project=growth:launch"))
  })
})

describe("a project's board with a project remembered", () => {
  beforeEach(() => localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "label=bug&department=growth&project=growth:launch"))

  it("leaves it and the department out of its address and copied link, and keeps them remembered", async () => {
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    await waitFor(() => expect(address()).toBe("/todos/b/platform:website?label=bug"))
    fireEvent.click(screen.getByTestId("board-copy-link"))
    expect(copied()).toBe("/todos/b/platform:website?label=bug")
    expect(remembered()).toBe("label=bug&department=growth&project=growth:launch")
  })

  it("takes them off a link that carries them", async () => {
    renderBoard("/todos/b/platform:website?label=bug&project=growth:launch")
    await screen.findByTestId("board-card-PLT-1")
    await waitFor(() => expect(address()).toBe("/todos/b/platform:website?label=bug"))
  })
})

describe("the controls", () => {
  it("are buttons on every board that is no department's, and say when the copy failed", async () => {
    copyText.mockResolvedValue({ status: "failed" })
    renderBoard("/todos/b/everything")
    fireEvent.click(await screen.findByTestId("board-copy-link"))
    expect(copied()).toBe("/todos/b/everything")
    expect(await findNotice()).toBe("Couldn't copy the link")
    // Outside the chat layout there is no tab to open.
    expect(screen.queryByTestId("board-open-tab")).toBeNull()
    expect(screen.queryByTestId("department-board-menu")).toBeNull()
  })

  it("sit before the project's own menu on a project's board", async () => {
    renderBoard("/todos/b/platform:website", { open: vi.fn(), replace: vi.fn() })
    const menu = await screen.findByTestId("project-board-menu")
    for (const control of ["board-copy-link", "board-open-tab"]) {
      expect(screen.getByTestId(control).compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it("leave a phone's project header two buttons, with the tab in the project's menu", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 700px)", media: "", onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    const host = { open: vi.fn(), replace: vi.fn() }
    try {
      renderBoard("/todos/b/platform:website", host)
      const menu = await screen.findByTestId("project-board-menu")
      expect(screen.getByTestId("board-copy-link")).toBeTruthy()
      expect(screen.queryByTestId("board-open-tab")).toBeNull()
      fireEvent.pointerDown(menu, { button: 0, pointerType: "mouse" })
      fireEvent.click(menu)
      fireEvent.click(await screen.findByTestId("board-open-tab"))
      expect(host.open).toHaveBeenCalledWith("board:platform:website", "")
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })

  it("open a board's own tab with what it shows", async () => {
    const host = { open: vi.fn(), replace: vi.fn() }
    renderBoard("/todos/b/everything?status=all&project=platform:website&project=growth:launch", host)
    fireEvent.click(await screen.findByTestId("board-open-tab"))
    expect(host.open).toHaveBeenCalledWith("board:everything?project=growth:launch&project=platform:website", "status=all")
  })

  it("open a department board's from its menu", async () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "project=growth:launch")
    const host = { open: vi.fn(), replace: vi.fn() }
    renderBoard("/todos/b/platform", host)
    await screen.findByTestId("board-card-PLT-1")
    await openBoardMenu()
    fireEvent.click(await screen.findByTestId("board-open-tab"))
    expect(host.open).toHaveBeenCalledWith("board:platform", "")
  })
})
