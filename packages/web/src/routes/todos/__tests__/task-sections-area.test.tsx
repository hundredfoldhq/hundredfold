import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { WorkItemFullWire, WorkItemRunWire } from "@/lib/api"
import { AREAS } from "@/contrib/types"
import { contributeProbes, describeHostedArea } from "@/contrib/__tests__/hosted-area"
import TaskPage from "../task-page/task-page"
import { openTaskTab } from "./fixtures/task-wire"

/* The task page hosts `todo.detail.sections`. Contributed sections
 * close the document, after the app's own sections and before the properties
 * rail and Activity. */

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const getOrg = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      getOrg: (...args: unknown[]) => getOrg(...args),
      setWorkItemStatus: vi.fn(),
      dispatchTodo: vi.fn(),
      workItemAttachmentUrl: (id: string, attachmentId: string) =>
        `/api/work-items/${id}/attachments/${attachmentId}`,
      listWorkItemAttachments: vi.fn().mockResolvedValue({ attachments: [] }),
      listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }),
      listWorkItemSessions: vi.fn().mockResolvedValue([]),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
    },
  }
})

const ITEM = {
  id: "TSK-12",
  version: 3,
  title: "A Todo",
  body: null,
  status: "executing",
  department: "platform",
  assignee: null,
  priority: 2,
  rank: null,
  source: "human",
  sourceRef: null,

  rounds: 1,
  budgetUsd: null,
  createdBy: "operator",
  parentId: null,
  rootId: "TSK-12",
  depth: 0,
  dueAt: null,
  createdAt: "2026-07-20T08:00:00.000Z",
  updatedAt: "2026-07-23T08:00:00.000Z",
  closedAt: null,
} as unknown as WorkItemFullWire

/** One attempt, so the page has history on its Activity tab beside the contributed section on Overview. */
const RUN = {
  id: "wir_000000000001",
  workItemId: "TSK-12",
  sessionId: "session-1",
  startedAt: "2026-07-22T08:00:00.000Z",
  endedAt: "2026-07-22T08:40:00.000Z",
  outcome: "completed",
  summary: null,
  handoff: {},
  error: null,
} as unknown as WorkItemRunWire

beforeEach(() => {
  vi.clearAllMocks()
  getWorkItem.mockResolvedValue({ workItem: ITEM, spendUsd: 0, events: [], runs: [RUN] })
  getWorkItemTree.mockResolvedValue({ tree: { root: { ...ITEM, children: [] }, totals: {}, spendUsd: 0 } })
  getOrg.mockResolvedValue({
    departments: ["platform"],
    employees: [],
    hierarchy: { root: null, sorted: [], warnings: [] },
  })
})

/** The page waits on its Todo query, so every assertion runs after the document
 *  itself has arrived — a contribution asserted against the skeleton would pass
 *  without the page ever having rendered. */
async function renderTaskPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/TSK-12"]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByTestId("task-body")
}

describeHostedArea("the task page", {
  area: AREAS.todoDetailSections,
  variant: "pane",
  renderHost: renderTaskPage,
  findHostContent: async () => screen.findByTestId("task-body"),
})

let dispose: (() => void) | null = null

afterEach(() => {
  dispose?.()
  dispose = null
})

it("puts a contributed section on Overview, after the description", async () => {
  dispose = contributeProbes(AREAS.todoDetailSections, [{ id: "widget" }])

  await renderTaskPage()

  const contributed = screen.getByTestId("probe-widget")
  const body = screen.getByTestId("task-body")
  expect(screen.getByTestId("task-tab-overview").contains(contributed)).toBe(true)
  expect(body.compareDocumentPosition(contributed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  // It belongs to Overview: the other tabs do not carry it.
  await openTaskTab("Activity")
  expect(screen.queryByTestId("probe-widget")).toBeNull()
})
