import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemFullWire, WorkItemTreeNodeWire } from "@/lib/api"
import TaskPage from "../task-page"

/* "Cancel this one too", from the page to the status write: the gateway cascades a Done alone. */

vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: { kind: "operator" }, authState: { accountsEnabled: false } }) }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/lib/todo-schedule-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/todo-schedule-api")>()),
  getTodoSchedule: async () => ({
    todoId: "TSK-1", version: 3, repeat: null, blocks: [], sessions: [],
    orders: { held: true, before: [], after: [{ id: "ord_1", kind: "must_after", state: "held", earlier: { type: "todo", id: "TSK-2", title: "Write", status: "cancelled" } }] },
  }),
}))

const calls = vi.hoisted(() => ({ getWorkItem: vi.fn(), getWorkItemTree: vi.fn(), setWorkItemStatus: vi.fn() }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api, ...calls,
      getFeatures: async () => ({ calendarEnabled: true }),
      listWorkItemAttachments: async () => ({ attachments: [] }),
      listWorkItemComments: async () => ({ comments: [], total: 0 }),
      listWorkItemSessions: async () => [],
      getDepartments: async () => ({ departments: [] }),
      getOrg: async () => ({ departments: [], employees: [], hierarchy: { root: null, sorted: [], warnings: [] } }),
      listWorkItems: async () => ({ workItems: [], total: 0, nextOffset: null }),
    },
  }
})

const item: WorkItemFullWire = {
  id: "TSK-1", version: 3, title: "Send", body: null, status: "backlog", department: "ops", assignee: null, priority: 2, rank: null,
  source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: "TSK-1", depth: 0, dueAt: null,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", closedAt: null,
}

function open(children: WorkItemTreeNodeWire[] = []) {
  calls.getWorkItem.mockResolvedValue({ workItem: item, spendUsd: 0, events: [], relations: [] })
  calls.getWorkItemTree.mockResolvedValue({ tree: { root: { ...item, children } as WorkItemTreeNodeWire, totals: { backlog: 1 }, spendUsd: 0 } })
  calls.setWorkItemStatus.mockResolvedValue({ workItem: { ...item, status: "cancelled", version: 4 } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/TSK-1"]}>
        <Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => vi.clearAllMocks())

describe("cancelling a held Todo from its page", () => {
  it("sends a plain cancel, which the gateway takes", async () => {
    open()
    fireEvent.click(await screen.findByRole("button", { name: "Cancel this one too" }))
    await waitFor(() => expect(calls.setWorkItemStatus).toHaveBeenCalled())
    const [id, status, , options] = calls.setWorkItemStatus.mock.calls[0]
    expect([id, status, options?.cascade ?? false]).toEqual(["TSK-1", "cancelled", false])
  })

  it("is not offered over an open sub-Todo, which the gateway would refuse", async () => {
    open([{ ...item, id: "TSK-3", parentId: "TSK-1", depth: 1, children: [] } as WorkItemTreeNodeWire])
    await screen.findByText("1 sub-Todo still open")
    expect(screen.getByRole("button", { name: "Cancel this one too" })).toHaveProperty("disabled", true)
    expect(calls.setWorkItemStatus).not.toHaveBeenCalled()
  })
})
