import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type Employee, type WorkItemCompactWire, type WorkItemListWire, type WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { titleOf } from "@/test/board-card"

/* Assign a Todo from the board without opening it: right-click a card or a list row (two separate entries, Employee and Person, each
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

let rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}

function renderBoard(board = "platform") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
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
const circles = (id: string) => within(screen.getByTestId(`board-card-${id}`))

/** The card, as the board draws it now, found again after a re-render. */
const cardOf = (id: string) => screen.getByTestId(`board-card-${id}`)
/** The circle on a board card. (The phone's list is mounted beside the board, hidden, with a circle of its own.) */
const triggerOf = async (id: string, slot: "employee" | "person" = "employee") =>
  within(await screen.findByTestId(`board-card-${id}`)).getByTestId(`assign-trigger-${id}-${slot}`)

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
  updateWorkItem.mockImplementation((id: string, request: { patch: Partial<WorkItemCompactWire> }) => Promise.resolve({ workItem: saved(id, request.patch) }))
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

/** Opens "Assign to > <entry>" from a right-click on the card and returns the flyout. */
async function openFlyout(id: string, entry: "employee" | "person") {
  rightClick(await screen.findByTestId(`board-card-${id}`))
  fireEvent.click(await screen.findByTestId(`assign-${entry}`))
  return within(await screen.findByTestId(`assign-${entry}-flyout`))
}

describe("Assign to, from a card's right-click menu", () => {
  it("has two separate entries, Employee and Person, under an Assign to heading", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = within(await screen.findByTestId("board-card-menu"))

    expect(menu.getByText("Assign to")).toBeTruthy()
    const entries = [menu.getByTestId("assign-employee"), menu.getByTestId("assign-person")]
    expect(entries.map((entry) => entry.textContent)).toEqual(["Employee", "Person"])
    expect(entries.map((entry) => entry.getAttribute("role"))).toEqual(["menuitem", "menuitem"])
    expect(entries.map((entry) => entry.getAttribute("aria-haspopup"))).toEqual(["menu", "menu"])
  })

  it("lists the employees in the Employee flyout (name, role and department, never a system one) and gives the Todo to the one chosen", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-1", "employee")

    expect(flyout.getByTestId("assign-employee-ada-dev").textContent).toContain("Ada Developer")
    expect(flyout.getByTestId("assign-employee-ada-dev").textContent).toContain("Senior")
    expect(flyout.getByTestId("assign-employee-max-lead").textContent).toContain("Manager")
    expect(flyout.queryByTestId("assign-employee-router")).toBeNull()
    // Nobody holds it yet: nothing to clear.
    expect(flyout.queryByTestId("assign-employee-none")).toBeNull()

    fireEvent.click(flyout.getByTestId("assign-employee-ada-dev"))

    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "ada-dev"))
    // The card shows the employee without a reload: the dashed agent circle is now their avatar.
    await waitFor(() => expect(circles("TSK-1").getByTestId("agent-circle")).toBeTruthy())
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(screen.queryByTestId("task-probe")).toBeNull()
  })

  it("finds an employee by what is typed in the flyout", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-1", "employee")
    const search = flyout.getByRole("searchbox", { name: "Search employees" })

    fireEvent.change(search, { target: { value: "lead" } })

    await waitFor(() => expect(flyout.queryByTestId("assign-employee-ada-dev")).toBeNull())
    expect(flyout.getByTestId("assign-employee-max-lead")).toBeTruthy()
    fireEvent.change(search, { target: { value: "nobody" } })
    await waitFor(() => expect(flyout.getByText('No employee matches "nobody".')).toBeTruthy())
  })

  it("marks the employee who has it, does nothing when they are chosen again, and clears it on Unassigned", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-3", "employee")
    expect(flyout.getByTestId("assign-employee-ada-dev").getAttribute("aria-current")).toBe("true")
    expect(flyout.getByTestId("assign-employee-max-lead").getAttribute("aria-current")).toBeNull()

    fireEvent.click(flyout.getByTestId("assign-employee-ada-dev"))
    await waitFor(() => expect(screen.queryByTestId("assign-employee-flyout")).toBeNull())
    expect(assignWorkItem).not.toHaveBeenCalled()
    expect(updateWorkItem).not.toHaveBeenCalled()

    const again = await openFlyout("TSK-3", "employee")
    fireEvent.click(again.getByTestId("assign-employee-none"))
    // Clearing is the Todo page's version-fenced edit, not the assign route.
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![0]).toBe("TSK-3")
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { assignee: null }, expectedVersion: 3 })
    expect(assignWorkItem).not.toHaveBeenCalled()
    await waitFor(() => expect(circles("TSK-3").getByTestId("agent-circle-empty")).toBeTruthy())
  })

  it("lists the operator and the board's people in the Person flyout and names the one chosen as the person responsible", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-1", "person")

    expect(await flyout.findByTestId("assign-person-operator")).toBeTruthy()
    expect(await flyout.findByTestId("assign-person-pat1")).toBeTruthy()
    expect(flyout.queryByTestId("assign-person-none")).toBeNull()

    fireEvent.click(flyout.getByTestId("assign-person-pat1"))

    // A person is a label of responsibility: written through the edit lane, nothing is assigned or started.
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { humanAssignee: "user:pat1" }, expectedVersion: 3 })
    expect(assignWorkItem).not.toHaveBeenCalled()
    await waitFor(() => expect(circles("TSK-1").getByTestId("person-circle")).toBeTruthy())
  })

  it("does nothing when the person who has it is chosen again", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-3", "person")
    fireEvent.click(await flyout.findByTestId("assign-person-operator"))
    await waitFor(() => expect(screen.queryByTestId("assign-person-flyout")).toBeNull())
    expect(assignWorkItem).not.toHaveBeenCalled()
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("says so in the Person flyout when no one else has access to the board", async () => {
    listPeople.mockResolvedValue([PEOPLE[0]])
    renderBoard()
    const flyout = await openFlyout("TSK-1", "person")
    expect((await flyout.findByTestId("assign-person-note")).textContent).toBe("No one else has access to this board.")
    expect(flyout.queryByTestId("assign-person-pat1")).toBeNull()
  })

  it("makes the operator the person of a Todo nobody has through the assign route, as the Todo page does", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-1", "person")
    fireEvent.click(await flyout.findByTestId("assign-person-operator"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "@operator"))
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("marks the person who has it and clears them on Unassigned", async () => {
    renderBoard()
    const flyout = await openFlyout("TSK-3", "person")
    expect((await flyout.findByTestId("assign-person-operator")).getAttribute("aria-current")).toBe("true")
    expect(flyout.getByTestId("assign-person-pat1").getAttribute("aria-current")).toBeNull()

    fireEvent.click(flyout.getByTestId("assign-person-none"))

    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { humanAssignee: null }, expectedVersion: 3 })
    await waitFor(() => expect(circles("TSK-3").getByTestId("person-circle-empty")).toBeTruthy())
  })

  it("puts the card back and says why when the gateway refuses the assignment", async () => {
    assignWorkItem.mockRejectedValue(new ApiError(400, "Not on the roster"))
    renderBoard()
    const flyout = await openFlyout("TSK-1", "employee")
    // The board's re-read after the refusal never answers: only the put-back itself can restore the card.
    listWorkItems.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(flyout.getByTestId("assign-employee-max-lead"))

    await waitFor(() => expect(screen.getByTestId("board-callout").textContent).toMatch(/Not on the roster/))
    expect(circles("TSK-1").getByTestId("agent-circle-empty")).toBeTruthy()
  })

  it("is not offered for a closed Todo, which is read-only", async () => {
    renderBoard()
    fireEvent.click(await screen.findByTestId("board-closed-rail"))
    rightClick(await screen.findByTestId("board-card-TSK-9"))
    await screen.findByTestId("board-card-menu")
    expect(screen.queryByTestId("assign-employee")).toBeNull()
    expect(screen.queryByTestId("assign-person")).toBeNull()
  })
})

describe("for a board member", () => {
  it("offers none of it: no menu and no circle button", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-1")
    await act(async () => {})
    expect(within(card).queryByTestId("assign-trigger-TSK-1-employee")).toBeNull()
    expect(within(card).queryByTestId("assign-trigger-TSK-1-person")).toBeNull()
    expect(rightClick(card)).toBe(true)
    expect(screen.queryByTestId("assign-employee")).toBeNull()
  })
})

describe("for a board member on their own personal board", () => {
  const OWN = employee("own-bot", "Own Bot", "employee", { department: "personal" })
  const PERSONAL = { slug: "personal", prefix: "ME", createdAt: "", todoCount: 1, private: true, personal: true, owned: true }
  beforeEach(() => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia Member" }, boards: [{ department: "personal", role: "owner" }] }
    getDepartments.mockResolvedValue({ departments: [PERSONAL] })
    getOrg.mockResolvedValue({ departments: [], employees: [OWN, ...EMPLOYEES] })
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, department: "personal", humanAssignee: "user:me" })] }
  })

  it("opens a menu with Open and the Employee choice only, and gives the Todo to one of their own", async () => {
    renderBoard("personal")
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = within(await screen.findByTestId("board-card-menu"))
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    expect(menu.getByText("Give to")).toBeTruthy()
    for (const gone of ["assign-person", "board-card-dispatch", "board-card-auto-dispatch", "board-card-keep", "board-card-view-board"]) expect(menu.queryByTestId(gone), gone).toBeNull()
    expect(menu.queryByText("Dispatch later…")).toBeNull()
    fireEvent.click(menu.getByTestId("assign-employee"))
    const flyout = within(await screen.findByTestId("assign-employee-flyout"))
    expect(flyout.getByTestId("assign-employee-own-bot")).toBeTruthy()
    expect(flyout.queryByTestId("assign-employee-ada-dev")).toBeNull()
    fireEvent.click(flyout.getByTestId("assign-employee-own-bot"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "own-bot"))
    expect(dispatchTodo).not.toHaveBeenCalled()
  })

  it("offers Start, in those words, only once one of their own holds it, and starts it", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, department: "personal", assignee: "own-bot" })] }
    dispatchTodo.mockResolvedValue({ workItemId: "TSK-1", status: "running", reused: false })
    renderBoard("personal")
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const start = await screen.findByTestId("board-card-dispatch")
    expect(start.textContent).toBe("Start")
    fireEvent.click(start)
    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-1"))
    // The board says Started, never the Dispatcher; and the gateway's refusal, or "Couldn't start it" with none.
    expect(await screen.findByText("TSK-1: Started")).toBeTruthy()
    expect(screen.queryByText(/Dispatcher/)).toBeNull()
  })

  it("offers neither giving, taking off nor Start while the Todo is in progress, on the menu and the circle", async () => {
    rows = { executing: [compact("TSK-1", "executing", { personalBoard: true, department: "personal", assignee: "own-bot" })] }
    renderBoard("personal")
    const card = await screen.findByTestId("board-card-TSK-1")
    await act(async () => {})
    expect(within(card).queryByTestId("assign-trigger-TSK-1-employee")).toBeNull()
    rightClick(card)
    const menu = within(await screen.findByTestId("board-card-menu"))
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    for (const gone of ["board-card-dispatch", "assign-employee"]) expect(menu.queryByTestId(gone), gone).toBeNull()
  })

  it("offers Mark done on a Todo in progress, in review or blocked, Back to To do on all but one in review, and Start again from review", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: { id: "TSK-1", version: 5 } })
    for (const status of ["executing", "in_review", "blocked"] as const) {
      rows = { [status]: [compact("TSK-1", status, { personalBoard: true, department: "personal", assignee: "own-bot" })] }
      renderBoard("personal")
      rightClick(await screen.findByTestId("board-card-TSK-1"))
      const menu = within(await screen.findByTestId("board-card-menu"))
      expect(menu.getByTestId("board-card-mark-done"), status).toBeTruthy()
      // From review it goes to done only: sending it back is pressing Start again.
      expect(!!menu.queryByTestId("board-card-back-to-todo"), status).toBe(status !== "in_review")
      expect(!!menu.queryByTestId("board-card-dispatch"), status).toBe(status !== "executing")
      if (status === "in_review") {
        fireEvent.click(menu.getByTestId("board-card-mark-done"))
        await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-1", "done"))
      }
      cleanup()
    }
  })

  it("is Open alone for a Todo a company employee holds, in progress, in review or blocked as well", async () => {
    for (const status of ["backlog", "executing", "in_review", "blocked"] as const) {
      rows = { [status]: [compact("TSK-1", status, { personalBoard: true, department: "personal", assignee: "ada-dev" })] }
      renderBoard("personal")
      rightClick(await screen.findByTestId("board-card-TSK-1"))
      const menu = within(await screen.findByTestId("board-card-menu"))
      expect(menu.getByTestId("board-card-open")).toBeTruthy()
      for (const gone of ["board-card-mark-done", "board-card-back-to-todo", "board-card-dispatch", "assign-employee"]) expect(menu.queryByTestId(gone), `${status} ${gone}`).toBeNull()
      cleanup()
    }
  })

  it("says Started on the card for a start that sent the work, even when the gateway reused the old chat", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, department: "personal", assignee: "own-bot" })] }
    dispatchTodo.mockResolvedValue({ workItemId: "TSK-1", status: "running", reused: true })
    renderBoard("personal")
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    fireEvent.click(await screen.findByTestId("board-card-dispatch"))
    expect(await screen.findByText("TSK-1: Started")).toBeTruthy()
  })

  it("offers neither Start nor Give to, and no circle button, while a company employee added before holds it", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, department: "personal", assignee: "ada-dev" })] }
    renderBoard("personal")
    const card = await screen.findByTestId("board-card-TSK-1")
    await act(async () => {})
    expect(within(card).queryByTestId("assign-trigger-TSK-1-employee")).toBeNull()
    rightClick(card)
    const menu = within(await screen.findByTestId("board-card-menu"))
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    for (const gone of ["board-card-dispatch", "assign-employee"]) expect(menu.queryByTestId(gone), gone).toBeNull()
  })

  it("says where to add one when they have none, with a way there", async () => {
    getOrg.mockResolvedValue({ departments: [], employees: EMPLOYEES })
    renderBoard("personal")
    fireEvent.click(await triggerOf("TSK-1", "employee"))
    const picker = await screen.findByTestId("assign-picker-employee")
    expect(picker.textContent).toContain("You have no employees of your own yet")
    expect(within(picker).getByTestId("none-of-your-own-link").getAttribute("href")).toBe("/employees")
  })

  it("takes their employee off through the same route as giving it", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, department: "personal", assignee: "own-bot" })] }
    renderBoard("personal")
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    fireEvent.click(await screen.findByTestId("assign-employee"))
    fireEvent.click(await screen.findByTestId("assign-employee-none"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledWith("TSK-1", expect.objectContaining({ patch: { assignee: null } })))
  })
})

describe("the assignee circles", () => {
  /** Nothing of the card's own menu, or of a menu between the circle and the picker. */
  const expectNoMenu = () => {
    expect(screen.queryByTestId("assign-menu")).toBeNull()
    expect(screen.queryByTestId("assign-employee")).toBeNull()
    expect(screen.queryByTestId("assign-person")).toBeNull()
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
    expect(screen.queryByTestId("board-card-open")).toBeNull()
    expect(screen.queryByTestId("task-probe")).toBeNull()
  }

  it("are two buttons on an open card, one for each slot", async () => {
    renderBoard()
    const employee = await triggerOf("TSK-1", "employee")
    const person = await triggerOf("TSK-1", "person")
    expect(employee).not.toBe(person)
    for (const trigger of [employee, person]) {
      expect(trigger.tagName).toBe("BUTTON")
      expect(trigger.getAttribute("aria-haspopup")).toBe("menu")
    }
    expect(employee.getAttribute("aria-label")).toBe("Assign TSK-1 to an employee")
    expect(person.getAttribute("aria-label")).toBe("Assign TSK-1 to a person")
    expect(employee.querySelector('[data-testid="agent-circle-empty"]')).toBeTruthy()
    expect(person.querySelector('[data-testid="person-circle-empty"]')).toBeTruthy()
  })

  it("open the employee picker straight from the employee circle, and picking assigns", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "employee"))

    const picker = within(await screen.findByTestId("assign-picker-employee"))
    expectNoMenu()
    expect(screen.queryByTestId("assign-picker-person")).toBeNull()
    expect(picker.getByTestId("assignee-search")).toBeTruthy()
    expect(picker.getByTestId("assignee-option-ada-dev")).toBeTruthy()

    fireEvent.click(picker.getByTestId("assignee-option-max-lead"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "max-lead"))
    await waitFor(() => expect(circles("TSK-1").getByTestId("agent-circle")).toBeTruthy())
    await waitFor(() => expect(screen.queryByTestId("assign-picker-employee")).toBeNull())
  })

  it("open the person picker straight from the person circle, and picking names the person", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "person"))

    const picker = within(await screen.findByTestId("assign-picker-person"))
    expectNoMenu()
    expect(screen.queryByTestId("assign-picker-employee")).toBeNull()
    expect(picker.getByTestId("person-option-operator")).toBeTruthy()

    fireEvent.click(await picker.findByTestId("person-option-pat1"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { humanAssignee: "user:pat1" } })
    await waitFor(() => expect(screen.queryByTestId("assign-picker-person")).toBeNull())
  })

  it("swap one picker for the other when the second circle is pressed", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "employee"))
    await screen.findByTestId("assign-picker-employee")
    const person = await triggerOf("TSK-1", "person")
    // A real press: the outside press closes the first picker, then the click opens the second.
    fireEvent.pointerDown(person)
    fireEvent.click(person)
    await screen.findByTestId("assign-picker-person")
    expect(screen.queryByTestId("assign-picker-employee")).toBeNull()
  })

  it.each(["employee", "person"] as const)("close the %s picker when the same circle is pressed again, and a later press opens it again", async (slot) => {
    renderBoard()
    const trigger = await triggerOf("TSK-1", slot)
    fireEvent.click(trigger, { detail: 1 })
    await screen.findByTestId(`assign-picker-${slot}`)
    // A real press is a pointer-down (the outside press closes the picker), then the click that ends it.
    fireEvent.pointerDown(trigger)
    await waitFor(() => expect(screen.queryByTestId(`assign-picker-${slot}`)).toBeNull())
    fireEvent.click(trigger, { detail: 1 })
    expect(screen.queryByTestId(`assign-picker-${slot}`)).toBeNull()
    // The next press is a new one.
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger, { detail: 1 })
    await screen.findByTestId(`assign-picker-${slot}`)
  })

  it.each(["employee", "person"] as const)("close the %s picker when anything outside it scrolls, rather than float over other cards", async (slot) => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", slot))
    const picker = await screen.findByTestId(`assign-picker-${slot}`)
    // Its own list scrolling is its own.
    fireEvent.scroll(picker)
    expect(screen.queryByTestId(`assign-picker-${slot}`)).toBeTruthy()
    // The column the card is in.
    fireEvent.scroll(cardOf("TSK-1").parentElement!)
    await waitFor(() => expect(screen.queryByTestId(`assign-picker-${slot}`)).toBeNull())
  })

  it("are plain circles on a closed card", async () => {
    renderBoard()
    fireEvent.click(await screen.findByTestId("board-closed-rail"))
    await screen.findByTestId("board-card-TSK-9")
    expect(within(cardOf("TSK-9")).queryByTestId("assign-trigger-TSK-9-employee")).toBeNull()
    expect(within(cardOf("TSK-9")).queryByTestId("assign-trigger-TSK-9-person")).toBeNull()
    expect(within(cardOf("TSK-9")).getByTestId("assignee-circles")).toBeTruthy()
  })

  it.each(["employee", "person"] as const)("work from the keyboard on the %s circle: Tab to it, Enter opens its picker, Escape closes it and returns focus", async (slot) => {
    const user = userEvent.setup()
    renderBoard()
    const trigger = await triggerOf("TSK-1", slot)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    await user.keyboard("{Enter}")
    const picker = await screen.findByTestId(`assign-picker-${slot}`)
    expect(picker.getAttribute("role")).toBe("menu")
    expectNoMenu()

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByTestId(`assign-picker-${slot}`)).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))

    // Space is the button's other key.
    await user.keyboard(" ")
    await screen.findByTestId(`assign-picker-${slot}`)
  })

  it("puts focus in the employee picker's search and on the person picker's first row, so typing and the arrow keys work at once", async () => {
    renderBoard()
    const employee = await triggerOf("TSK-1", "employee")
    employee.focus()
    fireEvent.click(employee, { detail: 0 })
    const search = await screen.findByTestId("assignee-search")
    await waitFor(() => expect(document.activeElement).toBe(search))
    fireEvent.keyDown(document.activeElement!, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("assign-picker-employee")).toBeNull())

    const person = await triggerOf("TSK-1", "person")
    person.focus()
    fireEvent.click(person, { detail: 0 })
    const operator = await screen.findByTestId("person-option-operator")
    await waitFor(() => expect(document.activeElement).toBe(operator))
  })
})

describe("from the keyboard", () => {
  it("opens with Shift+F10 on the card's title, Right opens a flyout on Employee, and Left closes it", async () => {
    renderBoard()
    const card = await screen.findByTestId("board-card-TSK-1")
    titleOf(card).focus()
    fireEvent.keyDown(titleOf(card), { key: "F10", shiftKey: true })
    const menu = await screen.findByTestId("board-card-menu")
    expect(within(menu).getByRole("menuitem", { name: "Employee" })).toBeTruthy()

    const employeeEntry = screen.getByTestId("assign-employee")
    act(() => employeeEntry.focus())
    fireEvent.keyDown(employeeEntry, { key: "ArrowRight" })
    const flyout = await screen.findByTestId("assign-employee-flyout")
    expect(flyout).toBeTruthy()

    fireEvent.keyDown(document.activeElement ?? flyout, { key: "ArrowLeft" })
    await waitFor(() => expect(screen.queryByTestId("assign-employee-flyout")).toBeNull())
    // The menu itself is still open, on the entry that opened the flyout.
    expect(screen.getByTestId("board-card-menu")).toBeTruthy()
  })
})

describe("on a phone", () => {
  beforeEach(() => setViewport(true))

  it("opens the employee list as a sheet straight from the employee circle, and works by tap alone", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "employee"))

    const sheet = within(await screen.findByTestId("assign-picker-employee"))
    expect(screen.queryByTestId("assign-menu")).toBeNull()
    expect(screen.queryByTestId("assign-sheet")).toBeNull()
    expect(await sheet.findByTestId("assignee-option-ada-dev")).toBeTruthy()
    fireEvent.click(sheet.getByTestId("assignee-option-max-lead"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "max-lead"))
    await waitFor(() => expect(screen.queryByTestId("assign-picker-employee")).toBeNull())
  })

  it("opens the person list as a sheet straight from the person circle", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "person"))
    const sheet = within(await screen.findByTestId("assign-picker-person"))
    expect(screen.queryByTestId("assign-sheet")).toBeNull()
    fireEvent.click(await sheet.findByTestId("person-option-pat1"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { humanAssignee: "user:pat1" } })
  })

  it("is one Assign to… row of the long-press menu, which gives way to the sheet of two drill-in rows", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    await screen.findByTestId("board-card-menu")
    expect(screen.queryByTestId("assign-employee")).toBeNull()

    fireEvent.click(screen.getByTestId("assign-menu-sheet"))

    const sheet = within(await screen.findByTestId("assign-sheet"))
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    expect(sheet.getByTestId("assign-sheet-employee")).toBeTruthy()
    expect(sheet.getByTestId("assign-sheet-person")).toBeTruthy()
    fireEvent.click(sheet.getByTestId("assign-sheet-employee"))
    expect(await sheet.findByTestId("assignee-option-ada-dev")).toBeTruthy()
    fireEvent.click(sheet.getByTestId("assign-sheet-back"))
    expect(await sheet.findByTestId("assign-sheet-person")).toBeTruthy()
  })
})

describe("on a personal board the person is its owner: shown, never offered", () => {
  beforeEach(() => {
    rows = { backlog: [compact("TSK-1", "backlog", { personalBoard: true, humanAssignee: "@operator", department: "personal" })] }
  })

  it("is a row of the card's menu that names the person and opens nothing, where the Employee entry still opens its flyout", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    const menu = within(await screen.findByTestId("board-card-menu"))
    const person = menu.getByTestId("assign-person")
    expect(person.textContent).toContain("Person")
    expect(person.textContent).toContain("Olive Owner")
    expect(person.getAttribute("aria-haspopup")).toBeNull()
    expect(person.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(person)
    expect(screen.queryByTestId("assign-person-flyout")).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(assignWorkItem).not.toHaveBeenCalled()
    // An employee is offered whatever the board allows: on a personal board that is its own, and with none the note says where to add one.
    fireEvent.click(menu.getByTestId("assign-employee"))
    expect((await screen.findByTestId("assign-employee-flyout")).textContent).toContain("You have no employees yet")
  })

  it("has a person circle that is no trigger, where the employee circle opens the board's own employees", async () => {
    getOrg.mockResolvedValue({ departments: [], employees: [...EMPLOYEES, employee("own-bot", "Own Bot", "employee", { department: "personal" })] })
    renderBoard()
    const card = within(await screen.findByTestId("board-card-TSK-1"))
    await card.findByTestId("assign-trigger-TSK-1-employee")
    expect(card.queryByTestId("assign-trigger-TSK-1-person")).toBeNull()
    const person = card.getByTestId("person-circle")
    expect(person.closest("button")).toBeNull()
    expect(card.getByRole("img", { name: "Olive Owner, board owner" })).toBeTruthy()

    fireEvent.click(card.getByTestId("assign-trigger-TSK-1-employee"))
    const picker = within(await screen.findByTestId("assign-picker-employee"))
    expect(picker.getByTestId("assignee-option-own-bot")).toBeTruthy()
    expect(picker.queryByTestId("assignee-option-ada-dev")).toBeNull()
    expect(screen.queryByTestId("assign-picker-person")).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(assignWorkItem).not.toHaveBeenCalled()

    // The plain circle opens no picker and writes nothing (a press on it is the card's own, as on any card without triggers).
    fireEvent.pointerDown(person)
    fireEvent.click(person)
    expect(screen.queryByTestId("assign-picker-person")).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(assignWorkItem).not.toHaveBeenCalled()
  })

  it("says there are no employees yet when the employee circle opens a board with none", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1", "employee"))
    expect((await screen.findByTestId("assign-picker-employee")).textContent).toContain("You have no employees yet")
  })

  it("keeps the Person flyout on any other board", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { department: "personal", humanAssignee: "@operator" })] }
    renderBoard()
    const flyout = await openFlyout("TSK-1", "person")
    expect(await flyout.findByTestId("assign-person-operator")).toBeTruthy()
  })

  it("has the same circles on a phone, and the card menu's sheet shows the person disabled with no list behind it", async () => {
    setViewport(true)
    renderBoard()
    const card = within(await screen.findByTestId("board-card-TSK-1"))
    await card.findByTestId("assign-trigger-TSK-1-employee")
    expect(card.queryByTestId("assign-trigger-TSK-1-person")).toBeNull()
    fireEvent.click(card.getByTestId("assign-trigger-TSK-1-employee"))
    expect(await screen.findByTestId("assign-picker-employee")).toBeTruthy()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("assign-picker-employee")).toBeNull())

    rightClick(cardOf("TSK-1"))
    await screen.findByTestId("board-card-menu")
    fireEvent.click(screen.getByTestId("assign-menu-sheet"))
    const sheet = within(await screen.findByTestId("assign-sheet"))
    const person = sheet.getByTestId("assign-sheet-person")
    expect(person.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(person)
    expect(screen.queryByTestId("person-option-pat1")).toBeNull()
    expect(sheet.getByTestId("assign-sheet-employee")).toBeTruthy()
    expect(updateWorkItem).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("assign-sheet")).toBeNull())

    // The plain circle opens no picker (a press on it is the card's own, as on any card without triggers).
    fireEvent.click(cardOf("TSK-1").querySelector('[data-testid="person-circle"]')!)
    expect(screen.queryByTestId("assign-picker-person")).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(assignWorkItem).not.toHaveBeenCalled()
  })

  it("keeps both circles as triggers on an ordinary board, the person circle opening the person picker", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { department: "personal", humanAssignee: "@operator" })] }
    renderBoard()
    expect(await triggerOf("TSK-1", "employee")).toBeTruthy()
    fireEvent.click(await triggerOf("TSK-1", "person"))
    expect(await screen.findByTestId("assign-picker-person")).toBeTruthy()
    expect(screen.queryByTestId("assign-picker-employee")).toBeNull()
  })

  it("sends nothing for a person, whoever calls the board's assign lane", async () => {
    const { renderHook, act: actHook } = await import("@testing-library/react")
    const { useAssignWorkItem } = await import("../board/use-assign-todo")
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useAssignWorkItem(() => {}), { wrapper })
    const personal = compact("TSK-1", "backlog", { personalBoard: true, humanAssignee: "@operator" })
    actHook(() => { result.current.person(personal, null); result.current.person(personal, "user:pat1") })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(updateWorkItem).not.toHaveBeenCalled()
    expect(assignWorkItem).not.toHaveBeenCalled()
  })
})
