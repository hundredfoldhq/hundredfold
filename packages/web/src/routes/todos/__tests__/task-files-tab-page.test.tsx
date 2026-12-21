import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import TaskPage from "../task-page/task-page"
import { comment, openTaskTab } from "./fixtures/task-wire"

/* A Todo whose files are all on comments: the Files tab badge and the panel agree, every file is there, and a file
 * leads back to the comment that carries it — on a desktop and on a phone. */

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div data-testid="page-layout">{children}</div>,
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const listWorkItemAttachments = vi.fn()
const listWorkItemComments = vi.fn()
const listWorkItemSessions = vi.fn()
const getOrg = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      listWorkItemComments: (...args: unknown[]) => listWorkItemComments(...args),
      workItemAttachmentUrl: (id: string, attachmentId: string) => `/api/work-items/${id}/attachments/${attachmentId}`,
      listWorkItemSessions: (...args: unknown[]) => listWorkItemSessions(...args),
      getDepartments: vi.fn().mockResolvedValue({
        departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }],
      }),
      getOrg: (...args: unknown[]) => getOrg(...args),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
    },
  }
})

const item: WorkItemFullWire = {
  id: "TSK-12", version: 3, title: "Item TSK-12", body: null, status: "executing", department: "platform", assignee: null,
  priority: 2, rank: null, source: "human", sourceRef: null, rounds: 1, budgetUsd: null, createdBy: "operator", parentId: null,
  rootId: "TSK-12", depth: 0, dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null,
}

function file(id: string, extra: Partial<WorkItemAttachmentWire>): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-12", commentId: "wic_aaaaaaaaaaaa", filename: "notes.md", mime: "text/markdown", bytes: 10, sha256: "abc",
    storagePath: "/tmp/x", uploadedBy: "mason", createdAt: "2026-07-20T09:00:00.000Z", supersededBy: null, ...extra,
  }
}

// Three current files and one superseded version, none on the Todo itself.
const files = [
  file("wia_000000000001", { filename: "plan.md", supersededBy: "wia_000000000002" }),
  file("wia_000000000002", { filename: "plan.md" }),
  file("wia_000000000003", { filename: "shot.png", mime: "image/png" }),
  file("wia_000000000004", { filename: "log.md", commentId: "wic_bbbbbbbbbbbb" }),
]
const comments = [
  comment("wic_aaaaaaaaaaaa", "Here is the plan", "2026-07-20T09:00:00.000Z"),
  comment("wic_bbbbbbbbbbbb", "And the log", "2026-07-20T10:00:00.000Z"),
]

function renderTask() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/TSK-12"]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function stubPhone() {
  const mql = (matches: boolean) => ({
    matches, media: "", onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })
  window.matchMedia = ((query: string) => mql(query === "(max-width: 700px)")) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkItemTree.mockResolvedValue({ tree: { root: { ...item, children: [] }, totals: {}, spendUsd: 0 } })
  getWorkItem.mockResolvedValue({ workItem: item, spendUsd: 0, events: [], comments: { comments, total: comments.length } } satisfies WorkItemDetailWire)
  listWorkItemAttachments.mockResolvedValue({ attachments: files })
  listWorkItemComments.mockResolvedValue({ comments, total: comments.length })
  listWorkItemSessions.mockResolvedValue([])
  getOrg.mockResolvedValue({ departments: ["platform"], employees: [], hierarchy: { root: null, sorted: [], warnings: [] } })
})

afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia
})

async function checkTab() {
  renderTask()
  await waitFor(() => expect(screen.getByRole("tab", { name: /^Files/ }).textContent).toContain("3"))
  await openTaskTab("Files")
  const panel = await screen.findByTestId("task-attachments")
  // The badge counts current files, and the panel lists exactly those: three chips or tiles, the older version apart.
  const group = within(panel).getByTestId("attachment-comment-files")
  expect(within(group).getByTestId("attachment-chip-wia_000000000003")).toBeTruthy()
  expect(within(panel).getByTestId("attachment-tile-wia_000000000003")).toBeTruthy()
  expect(within(group).getByTestId("attachment-chip-wia_000000000002")).toBeTruthy()
  expect(within(group).getByTestId("attachment-chip-wia_000000000004")).toBeTruthy()
  expect(within(group).queryByTestId("attachment-chip-wia_000000000001")).toBeNull()
  expect(within(panel).getByText("Earlier versions (1)")).toBeTruthy()

  // A comment file leads to its comment, which is brought into view and lit.
  fireEvent.click(within(panel).getByRole("button", { name: "Go to the comment that carries log.md" }))
  await waitFor(() => expect(screen.getByRole("tab", { name: /^Comments/ }).getAttribute("aria-selected")).toBe("true"))
  const target = await screen.findByTestId("activity-comment-wic_bbbbbbbbbbbb")
  await waitFor(() => expect(target.hasAttribute("data-flash")).toBe(true))
  expect(screen.getByTestId("activity-comment-wic_aaaaaaaaaaaa").hasAttribute("data-flash")).toBe(false)
}

describe("the task page's Files tab when every file is on a comment", () => {
  it("shows the badged files and leads each to its comment on a desktop", checkTab)
  it("does the same on a phone", async () => {
    stubPhone()
    await checkTab()
  })
})
