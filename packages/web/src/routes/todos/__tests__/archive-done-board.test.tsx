import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"
import type { BoardRole } from "@/lib/accounts-api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"

/* "Archive all" in the board's Done group: the operator's, on a department board and on the all-boards view,
 * never in the Cancelled group, never for a board member, never on a Todo's sub-board. */

type Principal = { kind: "operator" } | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: BoardRole }[] }
let principal: Principal = { kind: "operator" }
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, hasAccounts: true, principal } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))
vi.mock("@/components/people/share-board-button", () => ({ ShareBoardButton: () => null }))

const archiveDoneSessions = vi.fn()
vi.mock("@/lib/archive-done-api", () => ({ archiveDoneSessions: (...args: unknown[]) => archiveDoneSessions(...args) }))

const listWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listMovedOffBoard: async () => ({ workItems: [], total: 0, nextOffset: null }),
      getWorkItemTree: async (id: string) => ({ tree: { root: { id, children: [], status: "done" }, totals: { done: 1 }, spendUsd: 0 } }),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [{ slug: "platform", prefix: "PLT", createdAt: "", todoCount: 2 }] }),
      getOrg: async () => ({ departments: ["platform"], employees: [] }),
    },
  }
})

const done = (id: string, status: "done" | "cancelled"): WorkItemCompactWire => ({
  id, version: 2, title: `Closed ${id}`, status, assignee: null, department: "platform", source: "human", sourceRef: null,
  createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false, updatedAt: "2026-07-23T08:00:00.000Z", rank: null,
} as WorkItemCompactWire)

function renderBoard(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/b/:board/:rest" element={<TodoBoardPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function expandClosed() {
  fireEvent.click(await screen.findByTestId("board-closed-rail"))
  await screen.findByTestId("board-closed-group-done")
}

beforeEach(() => {
  vi.clearAllMocks()
  principal = { kind: "operator" }
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  archiveDoneSessions.mockResolvedValue({ todos: 1, sessions: 3, deferred: 0 })
  listWorkItems.mockImplementation(async (params: { status?: string }) => {
    if (params.status === "done") return { workItems: [done("PLT-1", "done")], total: 1, nextOffset: null }
    if (params.status === "cancelled") return { workItems: [done("PLT-2", "cancelled")], total: 1, nextOffset: null }
    return { workItems: [], total: 0, nextOffset: null }
  })
})

describe("Archive all on the board's Done group", () => {
  it("is in the Done group of a department board, and archives that board", async () => {
    renderBoard("/todos/b/platform")
    await expandClosed()
    const group = screen.getByTestId("board-closed-group-done")
    const button = within(group).getByTestId("archive-done-button")
    expect(button.getAttribute("aria-label")).toBe("Archive the sessions of all done Todos")
    fireEvent.click(button)
    await waitFor(() => expect(archiveDoneSessions).toHaveBeenCalledWith({ department: "platform", dryRun: true }))
    await waitFor(() => expect((screen.getByTestId("archive-done-confirm") as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByTestId("archive-done-message").textContent).toContain("Archive 3 sessions from 1 done Todo?")
  })

  it("is not in the Cancelled group", async () => {
    renderBoard("/todos/b/platform")
    await expandClosed()
    const cancelled = await screen.findByTestId("board-closed-group-cancelled")
    expect(within(cancelled).queryByTestId("archive-done-button")).toBeNull()
  })

  it("covers every board on the all-boards view", async () => {
    renderBoard("/todos/b/my")
    await expandClosed()
    fireEvent.click(within(screen.getByTestId("board-closed-group-done")).getByTestId("archive-done-button"))
    await waitFor(() => expect(archiveDoneSessions).toHaveBeenCalledWith({ dryRun: true }))
  })

  it("is not offered to a board member, who is refused it by the gateway", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "owner" }] }
    renderBoard("/todos/b/platform")
    await expandClosed()
    expect(screen.queryByTestId("archive-done-button")).toBeNull()
  })
})
