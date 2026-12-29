import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectWire, WorkItemCompactWire } from "@/lib/api"
import { runCommand } from "@/lib/commands"
import { BOARD_FILTERS_STORAGE_KEY } from "@/lib/todo-filters"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"

/* Project boards and the Project filter in the board itself: every row of the link table of
 * specs/018-todo-projects/contracts/board-link.md, the chips that leave a board, and the title menu as a tree. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, subscribe: () => () => {} }) }))

type Principal = null | { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: "viewer" | "collaborator" }[] }
let principal: Principal = null
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, principal } }) }))
const peopleOf = vi.fn()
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
/** What the departments list waits on before it answers, where a test holds it back or fails it. */
let departmentsRead: () => Promise<void> = async () => {}
/** Departments a test adds to the three every test has. */
const extraDepartments: { slug: string; prefix: string; createdAt: string; todoCount: number }[] = []
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      listProjects: () => listProjects(),
      getWorkItemTrees: async () => ({ trees: {} }),
      getWorkItems: async () => ({ workItems: [] }),
      getDepartments: async () => {
        await departmentsRead()
        return { departments: [
          { slug: "platform", prefix: "PLT", createdAt: "", todoCount: 3 },
          { slug: "growth", prefix: "GRO", createdAt: "", todoCount: 1 },
          { slug: "research", prefix: "RSH", createdAt: "", todoCount: 0 },
          ...extraDepartments,
        ] }
      },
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
/** The last read of the backlog column: the query a board sends. */
const sent = (): Call => listWorkItems.mock.calls.map(([params]) => params as Call).filter((params) => params.status === "backlog").at(-1)!
const matched = (field: string) => sent().match?.find((entry) => entry.field === field)?.values

function Address() {
  const location = useLocation()
  return <span data-testid="address">{decodeURIComponent(location.pathname + location.search)}</span>
}
const address = () => screen.getByTestId("address").textContent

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

const title = () => screen.getByTestId("board-switcher").querySelector("h1")!.textContent
const chip = (field: string) => screen.getByTestId(`filter-chip-${field}`).textContent
const openChip = async (field: string) => fireEvent.click(await screen.findByTestId(`filter-chip-${field}`))
const tick = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("checkbox", { name }))
/** The project a board card names, or null. (The phone's list, mounted and hidden beside it, draws its own.) */
const line = (id: string) => {
  const found = screen.queryByTestId(`board-card-${id}`)
  return found ? within(found).queryByTestId(`project-line-${id}`)?.textContent ?? null : undefined
}

beforeEach(() => {
  principal = null
  extraDepartments.length = 0
  departmentsRead = async () => {}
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

describe("what a link shows", () => {
  it("Everything: every board's Todos, each card in a project naming it and its department", async () => {
    renderBoard("/todos/b/everything")
    await waitFor(() => expect(line("PLT-1")).toBe("Platform · Website"))
    expect(within(screen.getByTestId("todo-list-row-PLT-1").parentElement!).getByTestId("project-line-PLT-1").textContent).toBe("Platform · Website")
    expect(line("GRO-1")).toBe("Growth · Launch")
    expect(line("PLT-2")).toBeNull()
    expect(sent()).toMatchObject({ rootsOnly: true })
    expect(sent().department ?? sent().rootDepartment).toBeUndefined()
  })

  it("Attention: as today, whatever projects are remembered", async () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "project=platform:website")
    renderBoard("/todos/b/attention")
    await waitFor(() => expect(screen.getByTestId("board-switcher")).toBeTruthy())
    expect(title()).toBe("Attention")
    expect(screen.queryByTestId("filter-chip-project")).toBeNull()
  })

  it("one department: by its root, its cards naming their project alone", async () => {
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(line("PLT-1")).toBe("Website"))
    expect(sent()).toMatchObject({ rootDepartment: "platform", rootsOnly: true })
    expect(sent().department).toBeUndefined()
  })

  it("several departments: a filter on Everything", async () => {
    renderBoard("/todos/b/everything?department=growth&department=platform")
    await waitFor(() => expect(matched("department")).toEqual(["growth", "platform"]))
  })

  it("one project: its own board, named after it and its department, with no project lines", async () => {
    renderBoard("/todos/b/platform:website")
    await waitFor(() => expect(sent()).toMatchObject({ department: "platform:website", rootsOnly: true }))
    expect(title()).toBe("Website")
    expect(screen.getByTestId("board-project-department").textContent).toBe("PlatformPLT")
    await waitFor(() => expect(chip("project")).toBe("Project: Website"))
    expect(chip("department")).toBe("Department: Platform")
    await screen.findByTestId("board-card-PLT-1")
    expect(line("PLT-1")).toBeNull()
    expect(screen.queryByTestId("filter-clear-all")).toBeNull()
  })

  it("one archived project: its board still works, and says it is archived", async () => {
    renderBoard("/todos/b/platform:old")
    await waitFor(() => expect(sent()).toMatchObject({ department: "platform:old" }))
    expect(title()).toBe("Old site")
    expect(screen.getByTestId("department-archived-tag")).toBeTruthy()
  })

  it("several projects of one department", async () => {
    renderBoard("/todos/b/platform?project=platform:billing&project=platform:website")
    await waitFor(() => expect(matched("project")).toEqual(["platform:billing", "platform:website"]))
    expect(sent()).toMatchObject({ rootDepartment: "platform" })
    await waitFor(() => expect(chip("project")).toBe("Project: Billing +1"))
  })

  it("several projects of any department", async () => {
    renderBoard("/todos/b/everything?project=growth:launch&project=platform:website")
    await waitFor(() => expect(matched("project")).toEqual(["growth:launch", "platform:website"]))
    expect(title()).toBe("Everything")
  })

  it("Todos in no project", async () => {
    renderBoard("/todos/b/platform?project=platform:-")
    await waitFor(() => expect(matched("project")).toEqual(["platform:-"]))
    await waitFor(() => expect(chip("project")).toBe("Project: No project"))
  })

  it("a project there is none of, or that may not be read, says the board is not available and shows nothing", async () => {
    renderBoard("/todos/b/platform:nowhere")
    expect(await screen.findByTestId("board-unavailable")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Go to Everything" }).getAttribute("href")).toBe("/todos/b/everything")
    expect(listWorkItems.mock.calls.filter(([params]) => (params as Call).status)).toHaveLength(0)
    expect(screen.queryByTestId("board-switcher")).toBeNull()
  })

  it("takes a department's exact spelling before the lower-cased one", async () => {
    listProjects.mockResolvedValue({ projects: [project("Ops", "website", "Ops site")] })
    renderBoard("/todos/b/Ops:website")
    await waitFor(() => expect(sent()).toMatchObject({ department: "Ops:website" }))
  })

  it("says part of the board is not available when some of the refs name nothing", async () => {
    listWorkItems.mockImplementation(async (params: Call) => ({ workItems: params.status === "backlog" ? [CARDS[0]] : [], total: 1, nextOffset: null, unavailable: 1 }))
    renderBoard("/todos/b/everything?project=platform:website&project=platform:gone")
    expect((await screen.findByTestId("board-part-unavailable")).textContent).toBe("Part of this board is not available.")
    expect(screen.getByTestId("board-card-PLT-1")).toBeTruthy()
    // The unusable ref can still be unticked.
    await openChip("project")
    expect(await screen.findByRole("checkbox", { name: "Not available" })).toBeTruthy()
  })

  it("shows an empty board that says so when none of the refs can be shown, never everything", async () => {
    listWorkItems.mockResolvedValue({ workItems: [], total: 0, nextOffset: null, unavailable: 2 })
    renderBoard("/todos/b/everything?project=platform:gone&project=secret:plan")
    const said = await screen.findAllByTestId("board-projects-unavailable")
    expect(said[0]!.textContent).toContain("None of the projects in this filter are available.")
    expect(screen.queryByTestId("board-part-unavailable")).toBeNull()
    expect(screen.queryByTestId("board-column-backlog")).toBeNull()
  })
})

describe("with no projects on the instance", () => {
  beforeEach(() => listProjects.mockResolvedValue({ projects: [] }))

  it("has no Project chip, no project line and the plain title menu", async () => {
    listWorkItems.mockImplementation(async (params: Call) => ({ workItems: params.status === "backlog" ? [card("PLT-2", "platform", null)] : [], total: 1, nextOffset: null }))
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-2")
    expect(screen.queryByTestId("filter-chip-project")).toBeNull()
    expect(line("PLT-2")).toBeNull()
    const trigger = screen.getByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    await screen.findByTestId("board-menu-everything")
    expect(screen.getByRole("menu")).toBeTruthy()
    expect(screen.queryByRole("tree")).toBeNull()
  })

  it("opens Everything for a department whose name holds a colon, which has no link of its own", async () => {
    extraDepartments.push({ slug: "ops:eu", prefix: "OPS", createdAt: "", todoCount: 0 })
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-2")
    const trigger = screen.getByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByTestId("board-menu-ops:eu"))
    await waitFor(() => expect(address()).toBe("/todos/b/everything"))
  })
})

describe("leaving a board by a chip, with a project remembered from Everything", () => {
  beforeEach(() => localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "label=bug&project=growth:launch&project=platform:billing"))

  it("from a project's board, ticking a department opens Everything with both and no projects, the panel kept", async () => {
    renderBoard("/todos/b/platform:website")
    await openChip("department")
    await tick("Growth")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=bug&department=platform&department=growth"))
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("label=bug&department=platform&department=growth")
    expect(screen.getByRole("checkbox", { name: "Growth" })).toBeTruthy()
  })

  it("from a project's board, unticking its department opens Everything with none", async () => {
    renderBoard("/todos/b/platform:website")
    await openChip("department")
    await screen.findByRole("checkbox", { name: "Growth" })
    await tick("Platform")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=bug"))
  })

  it("from a project's board, ticking another project opens its department's board with exactly that choice", async () => {
    renderBoard("/todos/b/platform:website")
    await openChip("project")
    // Only the board's department is offered, its own "No project" last.
    await screen.findByRole("checkbox", { name: /^Billing/ })
    expect(screen.queryByRole("checkbox", { name: /^Launch/ })).toBeNull()
    await tick(/^Billing/)
    await waitFor(() => expect(address()).toBe("/todos/b/platform?label=bug&project=platform:website&project=platform:billing"))
    await waitFor(() => expect(matched("project")).toEqual(["platform:website", "platform:billing"]))
    expect(screen.getByRole("checkbox", { name: /^Website/ })).toBeTruthy()
  })

  it("from a department's board, ticking a department opens Everything with the projects that board applied", async () => {
    renderBoard("/todos/b/platform")
    await waitFor(() => expect(matched("project")).toEqual(["platform:billing"]))
    await openChip("department")
    await tick("Growth")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=bug&department=platform&department=growth&project=platform:billing"))
  })

  it("from a department's board, choosing only another department drops the projects it rules out", async () => {
    renderBoard("/todos/b/platform")
    await openChip("department")
    await screen.findByRole("checkbox", { name: "Growth" })
    await tick("Platform")
    await waitFor(() => expect(address()).toBe("/todos/b/everything?label=bug&project=platform:billing"))
  })

  it("a department with none of the remembered refs sends and shows none", async () => {
    renderBoard("/todos/b/research")
    await waitFor(() => expect(sent()).toMatchObject({ rootDepartment: "research" }))
    expect(matched("project")).toBeUndefined()
    await waitFor(() => expect(chip("project")).toBe("Project"))
  })
})

describe("what a project's board takes from its department", () => {
  const member = (role: "viewer" | "collaborator") => ({ kind: "member" as const, user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [{ department: "platform", role }] })

  it("the people the Person filter offers", async () => {
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    expect(peopleOf).toHaveBeenLastCalledWith("platform")
  })

  it("a member's abilities: who may file a Todo", async () => {
    principal = member("collaborator")
    const first = renderBoard("/todos/b/platform:website")
    expect(await screen.findByTestId("todo-new")).toBeTruthy()
    first.unmount()
    principal = member("viewer")
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByTestId("todo-new")).toBeNull()
  })

  it("sharing and the department's own actions stay on the department's board", async () => {
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    expect(screen.queryByRole("button", { name: /share/i })).toBeNull()
    expect(screen.queryByRole("button", { name: /archive/i })).toBeNull()
  })
})

describe("Archive Done Sessions on a project's board", () => {
  const registered = () => { let ran = false; act(() => { ran = runCommand("todo-archive-done") }); return ran }

  it("is not offered, as it covers a whole department", async () => {
    renderBoard("/todos/b/platform:website")
    await screen.findByTestId("board-card-PLT-1")
    expect(registered()).toBe(false)
  })

  it("is still offered on the department's board", async () => {
    renderBoard("/todos/b/platform")
    await screen.findByTestId("board-card-PLT-1")
    await waitFor(() => expect(registered()).toBe(true))
  })
})

describe("the title menu with projects", () => {
  async function openTree(path: string) {
    renderBoard(path)
    await screen.findByTestId("board-card-PLT-1")
    await waitFor(() => expect(screen.getByTestId("board-switcher").getAttribute("aria-haspopup")).toBe("dialog"))
    fireEvent.click(screen.getByTestId("board-switcher"))
    return screen.findByRole("tree", { name: "Boards and projects" })
  }
  const item = (testId: string) => screen.getByTestId(testId)
  const key = (testId: string, name: string) => fireEvent.keyDown(item(testId), { key: name })
  const projects = () => screen.queryAllByTestId(/^board-menu-project-/).map((row) => row.getAttribute("data-testid")!.replace("board-menu-project-", ""))

  it("starts with the shown department unfolded and the rest folded", async () => {
    await openTree("/todos/b/platform")
    expect(projects()).toEqual(["platform:billing", "platform:website"])
    expect(item("board-menu-platform").getAttribute("aria-expanded")).toBe("true")
    expect(item("board-menu-growth").getAttribute("aria-expanded")).toBe("false")
    // No project yet, but whoever manages it has "New project" to unfold to.
    expect(item("board-menu-research").getAttribute("aria-expanded")).toBe("false")
    expect(item("board-menu-platform").getAttribute("aria-current")).toBe("page")
    expect(item("board-menu-platform").tabIndex).toBe(0)
  })

  it("moves with the arrows, unfolds with Right and folds with Left", async () => {
    await openTree("/todos/b/everything")
    expect(projects()).toEqual([])
    act(() => item("board-menu-growth").focus())
    key("board-menu-growth", "ArrowRight")
    expect(projects()).toEqual(["growth:launch"])
    key("board-menu-growth", "ArrowRight")
    expect(document.activeElement).toBe(item("board-menu-project-growth:launch"))
    key("board-menu-project-growth:launch", "ArrowLeft")
    expect(document.activeElement).toBe(item("board-menu-growth"))
    key("board-menu-growth", "ArrowLeft")
    expect(projects()).toEqual([])
    key("board-menu-growth", "ArrowDown")
    expect(document.activeElement).toBe(item("board-menu-research"))
    key("board-menu-research", "ArrowUp")
    expect(document.activeElement).toBe(item("board-menu-growth"))
  })

  it("opens a project with Enter, in two presses from any board", async () => {
    await openTree("/todos/b/platform")
    key("board-menu-project-platform:website", "Enter")
    await waitFor(() => expect(address()).toBe("/todos/b/platform:website"))
    await waitFor(() => expect(screen.queryByRole("tree")).toBeNull())
  })

  it("folds by its own button without opening the board", async () => {
    await openTree("/todos/b/everything")
    fireEvent.click(screen.getByRole("button", { name: "Unfold Platform" }))
    expect(projects()).toEqual(["platform:billing", "platform:website"])
    expect(address()).toBe("/todos/b/everything")
    fireEvent.click(screen.getByRole("button", { name: "Fold Platform" }))
    expect(projects()).toEqual([])
  })

  const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
  const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } })
  const enter = () => fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" })

  it("closes on a press on the title and stays closed", async () => {
    await openTree("/todos/b/everything")
    const trigger = screen.getByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    // A press lasts longer than a frame, so whatever the pointer going down started has run by the click.
    await frame()
    fireEvent.click(trigger)
    await frame()
    expect(screen.queryByRole("tree")).toBeNull()
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
  })

  it("gives focus back to the title on Escape", async () => {
    await openTree("/todos/b/everything")
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("tree")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("board-switcher")))
  })

  it("leaves focus where a press outside it put it", async () => {
    await openTree("/todos/b/everything")
    const field = document.body.appendChild(document.createElement("input"))
    try {
      fireEvent.pointerDown(field, { button: 0, pointerType: "mouse" })
      act(() => field.focus())
      await frame()
      await frame()
      expect(screen.queryByRole("tree")).toBeNull()
      expect(document.activeElement).toBe(field)
    } finally {
      field.remove()
    }
  })

  it("keeps a department's projects and its fold button when the search names the department", async () => {
    await openTree("/todos/b/platform")
    search("platform")
    expect(projects()).toEqual(["platform:billing", "platform:website"])
    fireEvent.click(screen.getByRole("button", { name: "Fold Platform" }))
    expect(projects()).toEqual([])
    search("growth")
    expect(projects()).toEqual([])
    fireEvent.click(screen.getByRole("button", { name: "Unfold Growth" }))
    expect(projects()).toEqual(["growth:launch"])
    enter()
    await waitFor(() => expect(address()).toBe("/todos/b/growth"))
  })

  it("finds a board or project by what is typed", async () => {
    await openTree("/todos/b/everything")
    const box = screen.getByRole("searchbox", { name: "Find a board or project" })
    fireEvent.change(box, { target: { value: "laun" } })
    expect(projects()).toEqual(["growth:launch"])
    expect(screen.queryByTestId("board-menu-platform")).toBeNull()
    expect(screen.queryByTestId("board-menu-everything")).toBeNull()
    fireEvent.keyDown(box, { key: "Enter" })
    // The project typed, not the department shown above it to say where it is.
    await waitFor(() => expect(address()).toBe("/todos/b/growth:launch"))
  })

  it("says when nothing matches", async () => {
    const tree = await openTree("/todos/b/everything")
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } })
    expect(within(tree).getByRole("status").textContent).toBe("No board or project matches.")
  })

  it("lists an archived project only while its board is open, and counts the rest", async () => {
    listWorkItems.mockImplementation(async (params: Call) => ({ workItems: params.status === "backlog" ? [CARDS[0]] : [], total: 1, totals: { backlog: params.department === "platform:billing" ? 4 : 1 }, nextOffset: null }))
    await openTree("/todos/b/platform:old")
    expect(projects()).toEqual(["platform:billing", "platform:old", "platform:website"])
    await waitFor(() => expect(item("board-menu-project-platform:billing").textContent).toContain("4"))
  })
})

describe("the Project filter", () => {
  it("offers each department's projects and No project, and drops those outside a ticked department", async () => {
    renderBoard("/todos/b/everything")
    await openChip("project")
    await screen.findByRole("checkbox", { name: /^Launch/ })
    const names = screen.getAllByRole("checkbox").map((box) => box.closest("label")!.title)
    expect(names).toEqual(["Billing", "Website", "No project", "Launch", "No project"])
    await tick(/^Website/)
    await tick(/^Launch/)
    await waitFor(() => expect(matched("project")).toEqual(["platform:website", "growth:launch"]))
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Project filter" }), { key: "Escape" })
    await openChip("department")
    await tick("Platform")
    await waitFor(() => expect(matched("project")).toEqual(["platform:website"]))
    expect(address()).toBe("/todos/b/everything?department=platform&project=platform:website")
  })

  it("is a row of the phone's filter sheet", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 700px)", media: "", onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      renderBoard("/todos/b/platform:website")
      fireEvent.click(await screen.findByTestId("todo-mobile-filters"))
      await waitFor(() => expect(screen.getByTestId("filter-sheet-project").textContent).toBe("ProjectWebsite"))
      fireEvent.click(screen.getByTestId("filter-sheet-project"))
      await tick(/^Billing/)
      await waitFor(() => expect(address()).toBe("/todos/b/platform?project=platform:website&project=platform:billing"))
      expect(screen.getByTestId("todo-filter-sheet")).toBeTruthy()
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })
})

describe("a Department filter remembered from Everything, and a project chosen elsewhere", () => {
  beforeEach(() => localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "department=growth"))

  it("is dropped by ticking a project it rules out", async () => {
    renderBoard("/todos/b/platform")
    await openChip("project")
    await tick(/^Billing/)
    await waitFor(() => expect(address()).toBe("/todos/b/platform?project=platform:billing"))
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("project=platform%3Abilling")
  })

  it("is dropped by a link that names such a project", async () => {
    renderBoard("/todos/b/platform?project=platform:billing")
    await waitFor(() => expect(matched("project")).toEqual(["platform:billing"]))
    await waitFor(() => expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("project=platform%3Abilling"))
  })
})

describe("a project of a department with spaces in its name", () => {
  beforeEach(() => listProjects.mockResolvedValue({ projects: [project("Customer Success", "onboarding", "Onboarding")] }))

  it("narrows Everything when ticked", async () => {
    extraDepartments.push({ slug: "Customer Success", prefix: "CUS", createdAt: "", todoCount: 1 })
    renderBoard("/todos/b/everything")
    await openChip("project")
    await tick(/^Onboarding/)
    await waitFor(() => expect(matched("project")).toEqual(["Customer Success:onboarding"]))
  })

  it("is left for Everything, filtered to the department, by unticking it", async () => {
    extraDepartments.push({ slug: "Customer Success", prefix: "CUS", createdAt: "", todoCount: 1 })
    renderBoard("/todos/b/Customer%20Success:onboarding")
    await openChip("project")
    await tick(/^Onboarding/)
    await waitFor(() => expect(address()).toBe("/todos/b/everything?department=Customer+Success"))
    await waitFor(() => expect(matched("department")).toEqual(["Customer Success"]))
  })

  it("has a board of its own", async () => {
    extraDepartments.push({ slug: "Customer Success", prefix: "CUS", createdAt: "", todoCount: 1 })
    renderBoard("/todos/b/Customer%20Success:onboarding")
    await waitFor(() => expect(sent()).toMatchObject({ department: "Customer Success:onboarding" }))
    await waitFor(() => expect(title()).toBe("Onboarding"))
  })
})

describe("a department with capitals, before its spelling is known", () => {
  const link = "/todos/b/Eng?priority=1&project=Eng:web"
  const stored = "priority=1&project=Eng%3Aweb"
  beforeEach(() => {
    extraDepartments.push({ slug: "Eng", prefix: "ENG", createdAt: "", todoCount: 2 })
    listProjects.mockResolvedValue({ projects: [project("Eng", "web", "Web")] })
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, stored)
  })

  it("leaves the address and what is stored alone while the departments are slow", async () => {
    let answer = () => {}
    departmentsRead = () => new Promise<void>((resolve) => { answer = resolve })
    renderBoard(link)
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(address()).toBe(link)
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe(stored)
    await act(async () => answer())
    await waitFor(() => expect(sent()).toMatchObject({ rootDepartment: "Eng" }))
    expect(matched("project")).toEqual(["Eng:web"])
    expect(address()).toBe(link)
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe(stored)
  })

  it.each(["departments", "projects"])("shows the board as the link spells it when the %s cannot be read", async (which) => {
    const failing = () => Promise.reject(new Error("unreachable"))
    if (which === "departments") departmentsRead = failing
    else listProjects.mockImplementation(failing)
    renderBoard(link)
    await waitFor(() => expect(sent()).toMatchObject({ rootDepartment: "Eng" }))
    expect(matched("project")).toEqual(["Eng:web"])
    expect(await screen.findByTestId("board-column-backlog")).toBeTruthy()
    expect(address()).toBe(link)
  })

  it("still takes the lower-cased spelling where that is the department there is", async () => {
    renderBoard("/todos/b/Platform")
    await waitFor(() => expect(sent()).toMatchObject({ rootDepartment: "platform" }))
  })
})
