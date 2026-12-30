import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type Employee, type WorkItemCompactWire, type WorkItemListWire, type WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"

/* File a Todo in a project from the board without opening it: "Move to project" on a card's or a row's menu, and on a
 * phone the same choice in a sheet. The harness is the assign menu's: right-click a card or a list row (two separate entries, Employee and Person, each
 * opening a flyout of its own; a bottom sheet of two rows on a phone), or press one of its two assignee circles, which opens that slot's
 * picker directly. A choice goes through the Todo page's own assign lanes and shows on the card at once. */

type Principal = { kind: "operator" } | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: string }[] }
let principal: Principal = { kind: "operator" }
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, hasAccounts: true, principal } }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const listWorkItems = vi.fn()
const updateWorkItem = vi.fn()
const assignWorkItem = vi.fn()
const dispatchTodo = vi.fn()
const setWorkItemStatus = vi.fn()
const getDepartments = vi.fn()
const getOrg = vi.fn()
const listPeople = vi.fn()
const listProjects = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      updateWorkItem: (...args: unknown[]) => updateWorkItem(...args),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
      dispatchTodo: (...args: unknown[]) => dispatchTodo(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      getOrg: (...args: unknown[]) => getOrg(...args),
      getWorkItemTree: vi.fn().mockRejectedValue(new Error("no tree")),
      getWorkItemTrees: vi.fn().mockResolvedValue({ trees: {} }),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: (...args: unknown[]) => getDepartments(...args),
      createWorkItem: vi.fn(),
      listProjects: () => listProjects(),
    },
  }
})
vi.mock("@/lib/accounts-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/accounts-api")>()),
  accountsApi: { listPeople: (...args: unknown[]) => listPeople(...args), getMemberPeople: vi.fn() },
}))
const sprintApi = vi.hoisted(() => ({ listSprints: vi.fn(), setWorkItemSprint: vi.fn() }))
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, ...sprintApi } }
})

function compact(id: string, status: WorkItemStatusWire, over: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire {
  return {
    id, version: 3, title: `Item ${id}`, status, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z", rank: null, ...over,
  }
}
const employee = (name: string, displayName: string, rank: Employee["rank"], over: Partial<Employee> = {}): Employee =>
  ({ name, displayName, department: "platform", rank, engine: "claude", model: "sonnet", persona: "", ...over })

const EMPLOYEES = [
  employee("ada-dev", "Ada Developer", "senior"),
  employee("max-lead", "Max Lead", "manager", { department: "ops" }),
  employee("router", "Dispatcher", "employee", { system: true }),
]
const PEOPLE = [
  { id: "own1", email: "own@example.test", displayName: "Olive Owner", initials: "OO", instanceRole: "owner", status: "active", boards: [] },
  { id: "pat1", email: "pat@example.test", displayName: "Pat Person", initials: "PP", instanceRole: "member", status: "active", boards: [{ department: "platform", role: "collaborator" }] },
]

const project = (ref: string, name: string, archived = false) => {
  const [department, slug] = ref.split(":") as [string, string]
  return { id: `prj_${slug}`, ref, department, slug, name, description: null, archived, openTodos: 1 }
}

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function renderBoard(board = "platform") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={[`/todos/b/${board}`]}>
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          <Route path="/todos/:todoId" element={<span data-testid="task-probe" />} />
          <Route path="/" element={<span />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function setViewport(mobile: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 700px)" ? mobile : false,
      media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })
}
const originalMatchMedia = window.matchMedia
const rightClick = (element: Element) => fireEvent.contextMenu(element, { clientX: 120, clientY: 90 })


/** The gateway keeps what it was told: the board's next read of the Todo has it. */
function saved(id: string, patch: Partial<WorkItemCompactWire>): WorkItemCompactWire {
  for (const items of Object.values(rows)) {
    const index = items?.findIndex((item) => item.id === id) ?? -1
    if (items && index >= 0) {
      items[index] = { ...items[index]!, ...patch, version: 4 }
      return items[index]!
    }
  }
  throw new Error(`no Todo ${id}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
  localStorage.clear()
  principal = { kind: "operator" }
  setViewport(false)
  rows = {
    backlog: [compact("TSK-1", "backlog")],
    executing: [compact("TSK-3", "executing", { assignee: "ada-dev", humanAssignee: "@operator" })],
    done: [compact("TSK-9", "done")],
  }
  listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }): Promise<WorkItemListWire> => {
    const items = rows[params.status!] ?? []
    return Promise.resolve({ workItems: items, total: items.length, nextOffset: null })
  })
  getOrg.mockResolvedValue({ departments: [], employees: EMPLOYEES })
  getDepartments.mockResolvedValue({ departments: [] })
  listPeople.mockResolvedValue(PEOPLE)
  sprintApi.listSprints.mockResolvedValue({ sprints: [] })
  assignWorkItem.mockImplementation((id: string, assignee: string) => Promise.resolve({ workItem: saved(id, { assignee, ...(assignee === "@operator" ? { humanAssignee: "@operator" } : {}) }) }))
  listProjects.mockResolvedValue({ projects: [project("platform:website", "Website"), project("platform:billing", "Billing"), project("platform:old", "Old", true), project("growth:launch", "Launch")] })
  updateWorkItem.mockImplementation((id: string, request: { patch: Partial<WorkItemCompactWire> }) => Promise.resolve({ workItem: saved(id, request.patch) }))
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

async function openMenu(id: string) {
  rightClick(await screen.findByTestId(`board-card-${id}`))
  return within(await screen.findByTestId("board-card-menu"))
}

async function openProjects(id: string) {
  const menu = await openMenu(id)
  fireEvent.click(await menu.findByTestId("card-project"))
  return within(await screen.findByTestId("card-project-flyout"))
}

const sent = () => (updateWorkItem.mock.calls[0] as [string, { patch: unknown; expectedVersion: number }])

describe("Move to project, from a card's right-click menu", () => {
  it("lists its department's projects and sends the chosen one as a ref", async () => {
    renderBoard()
    const flyout = await openProjects("TSK-1")
    expect(flyout.getByTestId("card-project-none")).toBeTruthy()
    expect(flyout.queryByTestId("card-project-platform:old")).toBeNull()
    expect(flyout.queryByTestId("card-project-growth:launch")).toBeNull()
    fireEvent.click(flyout.getByTestId("card-project-platform:billing"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sent()[0]).toBe("TSK-1")
    expect(sent()[1]).toMatchObject({ patch: { department: "platform:billing" }, expectedVersion: 3 })
  })

  it("takes a Todo out of its project with department:-", async () => {
    rows.backlog = [compact("TSK-1", "backlog", { project: { id: "prj_website", ref: "platform:website", name: "Website", archived: false } })]
    renderBoard()
    const flyout = await openProjects("TSK-1")
    fireEvent.click(flyout.getByTestId("card-project-none"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sent()[1]).toMatchObject({ patch: { department: "platform:-" } })
  })

  it("puts an archived project the Todo is in first, where choosing it changes nothing", async () => {
    rows.backlog = [compact("TSK-1", "backlog", { project: { id: "prj_old", ref: "platform:old", name: "Old", archived: true } })]
    renderBoard()
    const flyout = await openProjects("TSK-1")
    const first = flyout.getAllByRole("menuitem")[0]!
    expect(first.getAttribute("data-testid")).toBe("card-project-platform:old")
    expect(first.textContent).toContain("Archived")
    fireEvent.click(first)
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("says the gateway's refusal", async () => {
    updateWorkItem.mockRejectedValue(new ApiError(409, "archived", "project_archived"))
    renderBoard()
    const flyout = await openProjects("TSK-1")
    fireEvent.click(flyout.getByTestId("card-project-platform:billing"))
    await waitFor(() => expect(screen.getByText("That project is archived and takes no new Todos.")).toBeTruthy())
  })

  it("is not offered where the department has no project", async () => {
    listProjects.mockResolvedValue({ projects: [] })
    renderBoard()
    const menu = await openMenu("TSK-1")
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    expect(menu.queryByTestId("card-project")).toBeNull()
  })

  it("is not offered for a sub-Todo, which follows its top-level Todo", async () => {
    rows.backlog = [compact("TSK-2", "backlog", { parentId: "TSK-1", rootId: "TSK-1", depth: 1 })]
    renderBoard()
    const menu = await openMenu("TSK-2")
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    expect(menu.queryByTestId("card-project")).toBeNull()
  })

  it("is a sheet on a phone", async () => {
    setViewport(true)
    renderBoard()
    const card = (await screen.findAllByTestId("board-card-TSK-1"))[0]!
    rightClick(card)
    fireEvent.click(await screen.findByTestId("card-project-sheet-open"))
    fireEvent.click(await screen.findByTestId("card-project-platform:website"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(sent()[1]).toMatchObject({ patch: { department: "platform:website" } })
  })
})
