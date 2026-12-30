import { latestNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire, WorkItemTreeNodeWire } from "@/lib/api"
import TaskPage from "../task-page/task-page"
import "@/test/preload-dialogs"
import "@/test/preload-menus"
import userEvent from "@testing-library/user-event"
import { guardHeldKeys } from "@/lib/held-key"

/* A Todo's project on its page: what is offered, what is sent, and what a department move says. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ todoId: "TSK-12", repeat: null, version: 3 }),
  patchTodoSchedule: vi.fn(),
  getCalendarSchedules: async () => [],
}))
vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: async () => ({ roots: [], detached: [], dispatch: { allowed: true }, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } }),
}))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const updateWorkItem = vi.fn()
const listProjects = vi.fn()
const createProject = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    getWorkItem: (...args: unknown[]) => getWorkItem(...args),
    getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
    updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
    listProjects: () => listProjects(),
    createProject: (...args: unknown[]) => createProject(...args),
    listWorkItemAttachments: async () => ({ attachments: [] }),
    listWorkItemComments: async () => ({ comments: [], total: 0 }),
    listWorkItemSessions: async () => [],
    getDepartments: async () => ({
      departments: [
        { slug: "platform", prefix: "PLT", createdAt: "", todoCount: 4 },
        { slug: "growth", prefix: "GRW", createdAt: "", todoCount: 1 },
        { slug: "support", prefix: "SUP", createdAt: "", todoCount: 1 },
      ],
    }),
    getOrg: async () => ({ departments: ["platform"], employees: [], hierarchy: { root: null, sorted: [], warnings: [] } }),
    getFeatures: async () => ({ calendarEnabled: false }),
    listWorkItems: async () => ({ workItems: [], total: 0, nextOffset: null }),
  },
}))

const project = (ref: string, name: string, extra: object = {}) => {
  const [department, slug] = ref.split(":") as [string, string]
  return { id: `prj_${slug}`, ref, department, slug, name, description: null, archived: false, openTodos: 2, ...extra }
}
const WEBSITE = { id: "prj_website", ref: "platform:website", name: "Website", archived: false }
const PROJECTS = [project("platform:website", "Website"), project("platform:billing", "Billing"), project("platform:old", "Old", { archived: true }), project("growth:launch", "Launch")]

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id, version: 3, title: `Item ${id}`, body: null, status: "backlog", department: "platform", assignee: null, priority: 2, rank: null,
    source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null, project: WEBSITE, ...overrides,
  }
}

function renderTodo(item: WorkItemFullWire, root: WorkItemFullWire = item) {
  getWorkItem.mockResolvedValue({ workItem: item, spendUsd: 0, events: [] } satisfies WorkItemDetailWire)
  const tree: WorkItemTreeNodeWire = root.id === item.id ? { ...item, children: [] } : { ...root, children: [{ ...item, children: [] }] }
  getWorkItemTree.mockResolvedValue({ tree: { root: tree, totals: {}, spendUsd: 0 } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={[`/todos/${item.id}`]}>
        <Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const sentPatch = () => {
  const [id, request] = updateWorkItem.mock.calls[0] as [string, { patch: unknown; expectedVersion: number }]
  return { id, patch: request.patch, expectedVersion: request.expectedVersion }
}
const openRow = async (testId: string) => fireEvent.click(await screen.findByTestId(testId))

beforeEach(() => {
  vi.clearAllMocks()
  listProjects.mockResolvedValue({ projects: PROJECTS })
  updateWorkItem.mockImplementation(async (id: string) => ({ workItem: full(id, { version: 4 }), replayed: false }))
})
afterEach(cleanup)

describe("the Project row", () => {
  it("names the Todo's project and offers its department's, without archived ones", async () => {
    renderTodo(full("TSK-12"))
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-project")
    const picker = await screen.findByTestId("picker-project")
    expect(within(picker).getByTestId("project-option-none")).toBeTruthy()
    expect(within(picker).getByTestId("project-option-platform:billing")).toBeTruthy()
    expect(within(picker).queryByTestId("project-option-platform:old")).toBeNull()
    expect(within(picker).queryByTestId("project-option-growth:launch")).toBeNull()
  })

  it.each([
    ["platform:billing", "platform:billing"],
    ["none", "platform:-"],
  ])("files the Todo by a ref in department (%s)", async (option, ref) => {
    renderTodo(full("TSK-12"))
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-project")
    fireEvent.click(await screen.findByTestId(`project-option-${option}`))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sentPatch()).toEqual({ id: "TSK-12", patch: { department: ref }, expectedVersion: 3 })
  })

  it("keeps showing a project that has been archived, marked so", async () => {
    renderTodo(full("TSK-12", { project: { id: "prj_old", ref: "platform:old", name: "Old", archived: true } }))
    const row = await screen.findByTestId("rail-project")
    expect(row.textContent).toContain("Old")
    expect(row.textContent).toContain("Archived")
  })

  it("on a sub-Todo names the root's project, links to the root and cannot be changed", async () => {
    renderTodo(full("TSK-13", { parentId: "TSK-12", rootId: "TSK-12", depth: 1 }), full("TSK-12"))
    const row = await screen.findByTestId("rail-project")
    expect(row.textContent).toContain("Website")
    expect(within(row).getByRole("link", { name: /TSK-12/ }).getAttribute("href")).toBe("/todos/TSK-12")
    fireEvent.click(row)
    expect(screen.queryByTestId("picker-project")).toBeNull()
  })

  it("is not there where there are no projects", async () => {
    listProjects.mockResolvedValue({ projects: [] })
    renderTodo(full("TSK-12", { project: null }))
    await screen.findByTestId("rail-department")
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    expect(screen.queryByTestId("rail-project")).toBeNull()
  })

  it("leaves a Todo in an archived project alone when Enter is pressed on opening the picker", async () => {
    const user = userEvent.setup()
    renderTodo(full("TSK-12", { project: { id: "prj_old", ref: "platform:old", name: "Old", archived: true } }))
    await openRow("rail-project")
    const kept = await screen.findByTestId("project-option-platform:old")
    await waitFor(() => expect(document.activeElement).toBe(kept))
    await user.keyboard("{Enter}")
    await waitFor(() => expect(screen.queryByTestId("picker-project")).toBeNull())
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("makes a new project from a Todo in the Todo's own department, and files it there", async () => {
    createProject.mockResolvedValue(project("platform:docs", "Docs"))
    const user = userEvent.setup()
    renderTodo(full("TSK-12"))
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-project")
    fireEvent.click(await screen.findByTestId("project-new"))
    const department = (await screen.findByTestId("project-department")) as HTMLButtonElement
    await waitFor(() => expect(department.textContent).toContain("Platform"))
    expect(department.disabled).toBe(true)
    await user.type(screen.getByLabelText("Name"), "Docs")
    await user.click(screen.getByTestId("project-submit"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(createProject.mock.calls[0]?.[0]).toBe("platform")
    expect(sentPatch().patch).toEqual({ department: "platform:docs" })
  })

  it("says what the gateway said when it refuses", async () => {
    const { TodoApiError } = await import("@/lib/api")
    updateWorkItem.mockRejectedValue(new TodoApiError(409, "project platform:billing is archived and takes no new Todos", "project_archived"))
    renderTodo(full("TSK-12"))
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-project")
    fireEvent.click(await screen.findByTestId("project-option-platform:billing"))
    await waitFor(() => expect(latestNotice()).toContain("is archived and takes no new Todos"))
  })
})

describe("moving to another department", () => {
  const moveTo = async (slug: string) => {
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-department")
    fireEvent.click(await screen.findByTestId(`department-option-${slug}`))
  }

  it("says which project the Todo leaves and offers the destination's, in one request", async () => {
    renderTodo(full("TSK-12"))
    await moveTo("growth")
    expect((await screen.findByTestId("department-move-leaving")).textContent).toContain("leaves Website")
    expect(updateWorkItem).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("move-project-growth:launch"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sentPatch().patch).toEqual({ department: "growth:launch" })
  })

  it("does not answer the second step with the repeats of the Enter that opened it", async () => {
    const stop = guardHeldKeys()
    renderTodo(full("TSK-12"))
    await waitFor(() => expect(screen.getByTestId("rail-project").textContent).toContain("Website"))
    await openRow("rail-department")
    const row = await screen.findByTestId("department-option-support")
    fireEvent.keyDown(row, { key: "Enter" })
    fireEvent.click(row)
    const commits = await screen.findByTestId("move-project-none")
    await waitFor(() => expect(document.activeElement).toBe(commits))

    expect(fireEvent.keyDown(commits, { key: "Enter", repeat: true })).toBe(false)
    expect(fireEvent.keyDown(commits, { key: "Enter" })).toBe(true)
    stop()
  })

  it("moves into no project by the plain department", async () => {
    renderTodo(full("TSK-12"))
    await moveTo("support")
    fireEvent.click(await screen.findByTestId("move-project-none"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sentPatch().patch).toEqual({ department: "support" })
  })

  it("moves at once where neither side has a project to say", async () => {
    renderTodo(full("TSK-12", { project: null }))
    await openRow("rail-department")
    fireEvent.click(await screen.findByTestId("department-option-support"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sentPatch().patch).toEqual({ department: "support" })
  })
})
