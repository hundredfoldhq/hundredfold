import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectWire, WorkItemCompactWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"

/* Where projects are made and managed from: the title menu and a project's board, and who is offered each. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))

type Principal = null | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: "viewer" | "collaborator" | "owner" }[] }
let principal: Principal = null
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, principal } }) }))
const peopleOf = vi.fn()
const memberBoards = vi.fn()
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listMemberBoards: () => memberBoards() } }
})
vi.mock("@/hooks/use-person-choices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-person-choices")>()),
  usePersonChoices: (board: string | null | undefined) => { peopleOf(board); return { people: [] } },
}))

const project = (department: string, slug: string, name: string, extra: Partial<ProjectWire> = {}): ProjectWire => ({
  id: `prj_${department}${slug}`, ref: `${department}:${slug}`, department, slug, name, description: null, archived: false, ...extra,
})
const PROJECTS = [
  project("growth", "launch", "Launch"),
  project("platform", "billing", "Billing"),
  project("platform", "old", "Old site", { archived: true }),
  project("platform", "website", "Website"),
]

const listWorkItems = vi.fn()
const listProjects = vi.fn()
const createProject = vi.fn()
/** Departments a test adds to the three every test has. */
const extraDepartments: { slug: string; prefix: string; createdAt: string; todoCount: number }[] = []
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listProjects: () => listProjects(),
      createProject: (...args: unknown[]) => createProject(...args),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => ({ departments: [
        { slug: "platform", prefix: "PLT", createdAt: "", todoCount: 3 },
        { slug: "growth", prefix: "GRO", createdAt: "", todoCount: 1 },
        { slug: "research", prefix: "RSH", createdAt: "", todoCount: 0 },
        ...extraDepartments,
      ] }),
      getOrg: async () => ({ departments: ["platform", "growth", "research"], employees: [] }),
    },
  }
})

const card = (id: string, department: string, ref: string | null): WorkItemCompactWire => {
  const found = PROJECTS.find((entry) => entry.ref === ref)
  return {
    id, version: 1, title: `Item ${id}`, status: "backlog", assignee: null, department, source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z", rank: null,
    project: found ? { id: found.id, ref: found.ref, name: found.name, archived: found.archived } : null,
  } as WorkItemCompactWire
}
const CARDS = [card("PLT-1", "platform", "platform:website"), card("PLT-2", "platform", null), card("GRO-1", "growth", "growth:launch")]

type Call = { status?: string; department?: string; rootDepartment?: string; rootsOnly?: boolean; limit?: number; match?: { field: string; values: string[]; not?: boolean }[] }
function Address() {
  const location = useLocation()
  return <span data-testid="address">{decodeURIComponent(location.pathname + location.search)}</span>
}

function renderBoard(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <Routes>
          <Route path="/todos/b/:board" element={<TodoBoardPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  principal = null
  extraDepartments.length = 0
  peopleOf.mockClear()
  clearBoardScrollCache()
  localStorage.clear()
  sessionStorage.clear()
  listProjects.mockReset()
  listProjects.mockResolvedValue({ projects: PROJECTS })
  listWorkItems.mockReset()
  listWorkItems.mockImplementation(async (params: Call) => {
    const items = params.status === "backlog" ? CARDS : []
    return { workItems: items, total: items.length, totals: { backlog: items.length }, nextOffset: null }
  })
})

const member = (role: "collaborator" | "owner"): Principal => {
  const boards = [{ department: "platform", role }]
  memberBoards.mockResolvedValue(boards)
  return { kind: "member", user: { id: "u1", email: "pat@example.test", displayName: "Pat" }, boards }
}

async function openMenu() {
  const trigger = await screen.findByTestId("board-switcher")
  await waitFor(() => expect(listProjects).toHaveBeenCalled())
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
  fireEvent.click(trigger)
}

beforeEach(() => createProject.mockResolvedValue(project("platform", "launch-2", "Launch two")))

describe("the title menu on an instance with no projects", () => {
  beforeEach(() => listProjects.mockResolvedValue({ projects: [] }))

  it("offers the operator the way to make one, starting in the board's department", async () => {
    renderBoard("/todos/b/platform")
    await openMenu()
    fireEvent.click(await screen.findByTestId("board-new-project"))
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Platform"))
  })

  it("offers it to a member who owns a board", async () => {
    principal = member("owner")
    renderBoard("/todos/b/platform")
    await openMenu()
    expect(await screen.findByTestId("board-new-project")).toBeTruthy()
  })

  it("offers it to nobody else", async () => {
    principal = member("collaborator")
    renderBoard("/todos/b/platform")
    await openMenu()
    await screen.findByRole("menu")
    expect(screen.queryByTestId("board-new-project")).toBeNull()
  })
})

describe("the title menu as a tree", () => {
  async function openTree(path: string) {
    renderBoard(path)
    await waitFor(() => expect(screen.getByTestId("board-switcher").getAttribute("aria-haspopup")).toBe("dialog"))
    fireEvent.click(screen.getByTestId("board-switcher"))
  }

  it("offers New project under an unfolded department the reader manages", async () => {
    await openTree("/todos/b/platform")
    expect(await screen.findByTestId("board-menu-new-project-platform")).toBeTruthy()
    fireEvent.click(screen.getByTestId("board-menu-fold-growth"))
    fireEvent.click(await screen.findByTestId("board-menu-new-project-growth"))
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Growth"))
  })

  it("offers it under a managed department that has no project and is not the one shown", async () => {
    await openTree("/todos/b/platform")
    fireEvent.click(await screen.findByTestId("board-menu-fold-research"))
    expect(await screen.findByTestId("board-menu-new-project-research")).toBeTruthy()
  })

  it("offers it in the department being shown though it has no project yet", async () => {
    await openTree("/todos/b/research")
    fireEvent.click(await screen.findByTestId("board-menu-new-project-research"))
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Research"))
  })

  it("offers none to a member who does not own the board", async () => {
    principal = member("collaborator")
    await openTree("/todos/b/platform")
    await screen.findByTestId("board-menu-project-platform:website")
    expect(screen.queryByTestId("board-menu-new-project-platform")).toBeNull()
  })

  it("shows archived projects when archived ones are asked for, so one can be reached and brought back", async () => {
    await openTree("/todos/b/platform")
    await screen.findByTestId("board-menu-project-platform:website")
    expect(screen.queryByTestId("board-menu-project-platform:old")).toBeNull()
    fireEvent.click(screen.getByTestId("board-menu-show-archived"))
    expect(await screen.findByTestId("board-menu-project-platform:old")).toBeTruthy()
  })

  it("unfolds the departments that have archived projects when they are asked for", async () => {
    await openTree("/todos/b/everything")
    const toggle = await screen.findByTestId("board-menu-show-archived")
    expect(screen.queryByTestId("board-menu-project-platform:old")).toBeNull()
    fireEvent.click(toggle)
    expect(await screen.findByTestId("board-menu-project-platform:old")).toBeTruthy()
  })
})

describe("an archived project's board", () => {
  it("has no New Todo, since the project takes none", async () => {
    renderBoard("/todos/b/platform:old")
    await screen.findByTestId("project-board-menu")
    await screen.findByTestId("board-column-backlog")
    expect(screen.queryByTestId("todo-new")).toBeNull()
    expect(screen.queryByTestId("board-quick-add-backlog")).toBeNull()
  })

  it("has them on an open project's board", async () => {
    renderBoard("/todos/b/platform:website")
    expect(await screen.findByTestId("todo-new")).toBeTruthy()
    expect(await screen.findByTestId("board-quick-add-backlog")).toBeTruthy()
  })
})

describe("a project's board's menu", () => {
  const openActions = async () => {
    const button = await screen.findByTestId("project-board-menu")
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" })
    fireEvent.click(button)
  }

  it("lets whoever manages the department edit and archive the project", async () => {
    renderBoard("/todos/b/platform:website")
    await openActions()
    expect(await screen.findByTestId("project-edit")).toBeTruthy()
    fireEvent.click(screen.getByTestId("project-archive"))
    expect(await screen.findByRole("heading", { name: "Archive Website?" })).toBeTruthy()
  })

  it("offers to bring an archived one back", async () => {
    renderBoard("/todos/b/platform:old")
    await openActions()
    expect(await screen.findByTestId("project-unarchive")).toBeTruthy()
    expect(screen.queryByTestId("project-archive")).toBeNull()
  })

  it("is not there for a member who does not own the board", async () => {
    principal = member("collaborator")
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("project-board-menu")).toBeNull()
  })
})
