import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import TaskPage, { TaskView } from "../task-page/task-page"
import { clearComposerFocusRequests, requestComposerFocus } from "../task-page/composer-focus"
import { forgetSection } from "../task-page/kept-section"
import { openTaskTab } from "./fixtures/task-wire"
import "@/test/preload-menus"

/* Changing a property beside a Todo leaves the page beside it alone. Its text built anew, or its scroll container a query
 * container, and WebKit (the Linux desktop app) lays the page out short for a moment and drops its scroll offset. */

const assignWorkItem = vi.fn()
const getWorkItem = vi.fn()

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: async () => ({ roots: [], detached: [], dispatch: { allowed: true }, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } }),
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: async () => ({ tree: { root: { ...item(null), children: [] } } }),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
      listWorkItemAttachments: async () => ({ attachments: [] }),
      listWorkItemComments: async () => ({ comments: [], total: 0 }),
      listWorkItemSessions: async () => [],
      getDepartments: async () => ({ departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 1 }] }),
      getOrg: async () => ({ departments: ["platform"], employees: [{ name: "writer", displayName: "Writer", department: "platform", rank: "senior" }], hierarchy: { root: null, sorted: ["writer"], warnings: [] }, virtualRoot: { name: "Portal", mention: "portal" } }),
      getFeatures: async () => ({}),
      listWorkItems: async () => ({ workItems: [], total: 0, nextOffset: null }),
      listProjects: async () => ({ projects: [] }),
    },
  }
})

const item = (assignee: string | null) => ({
  id: "TSK-12", version: 3, title: "A long Todo", body: "First paragraph.\n\nSecond paragraph.\n\n- a point", status: "backlog", department: "platform",
  assignee, priority: 2, rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null,
  rootId: "TSK-12", depth: 0, dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null,
})
const detail = (assignee: string | null) => ({
  workItem: item(assignee), spendUsd: 0, events: [],
  comments: { total: 1, comments: [{ id: "wic_000000000001", workItemId: "TSK-12", parentCommentId: null, authorKind: "operator", author: "operator", body: "A comment with *words* in it.", createdAt: "2026-07-21T08:00:00.000Z", editedAt: null, deletedAt: null }] },
}) as unknown as WorkItemDetailWire

const textOf = (root: HTMLElement) => [...root.querySelectorAll(".hundredfold-markdown *")]

describe("a Todo's page while its properties change", () => {
  beforeEach(() => {
    getWorkItem.mockResolvedValue(detail(null))
    assignWorkItem.mockImplementation(async () => { getWorkItem.mockResolvedValue(detail("writer")); return {} })
  })

  it("keeps the description and the comments in place when the agent is changed", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
        <MemoryRouter initialEntries={["/todos/TSK-12"]}><Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes></MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText("words")
    const scroller = screen.getByTestId("task-page-scroll")
    await act(async () => { await Promise.resolve() })
    const before = textOf(scroller)
    expect(before.length).toBeGreaterThan(5)

    fireEvent.click(await screen.findByTestId("rail-assignee"))
    const picker = await screen.findByTestId("picker-assignee")
    fireEvent.click(await within(picker).findByText("Writer"))
    await waitFor(() => expect(screen.getByTestId("rail-assignee").textContent).toContain("Writer"))
    await waitFor(() => expect(getWorkItem.mock.calls.length).toBeGreaterThan(1))

    expect(assignWorkItem).toHaveBeenCalledWith("TSK-12", "writer")
    expect(screen.getByTestId("task-page-scroll")).toBe(scroller)
    expect(textOf(scroller)).toEqual(before)
    before.forEach((element) => expect(element.isConnected).toBe(true))
  })

  it("does not make its scroll container a query container", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/todos/TSK-12"]}><Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes></MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText("words")
    expect(screen.getByTestId("task-page-scroll").className).not.toContain("@container")
  })
})

describe("a Todo's tab that comes back", () => {
  const tab = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><TaskView todoId="TSK-12" embedded /></MemoryRouter>
    </QueryClientProvider>,
  )
  const selected = async (name: RegExp) => expect((await screen.findByRole("tab", { name })).getAttribute("aria-selected")).toBe("true")

  beforeEach(() => {
    getWorkItem.mockResolvedValue(detail(null))
    forgetSection("TSK-12")
    clearComposerFocusRequests()
  })

  it("is on the section it was left on, until the tab is closed", async () => {
    const first = tab()
    await selected(/Comments/)
    await openTaskTab("Activity")
    await selected(/Activity/)
    first.unmount()
    const second = tab()
    await selected(/Activity/)
    second.unmount()
    forgetSection("TSK-12")
    tab()
    await selected(/Comments/)
  })

  it("is on Comments when it opens for a comment to be written", async () => {
    const first = tab()
    await selected(/Comments/)
    await openTaskTab("Activity")
    await selected(/Activity/)
    first.unmount()
    requestComposerFocus("TSK-12")
    tab()
    await selected(/Comments/)
  })
})
