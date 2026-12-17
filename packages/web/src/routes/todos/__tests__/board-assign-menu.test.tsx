import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type Employee, type WorkItemCompactWire, type WorkItemListWire, type WorkItemStatusWire } from "@/lib/api"
import TodoBoardPage from "../board/board-page"
import { clearBoardScrollCache } from "../board/board-route"
import { titleOf } from "@/test/board-card"

/* Assign a Todo from the board without opening it: right-click a card or a list row, or press its assignee circle. Two separate
 * entries, Employee and Person, each opening a flyout of its own (a bottom sheet of two rows on a phone). A choice goes through the
 * Todo page's own assign lanes and shows on the card at once. */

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
      getOrg: (...args: unknown[]) => getOrg(...args),
      getWorkItemTree: vi.fn().mockRejectedValue(new Error("no tree")),
      getWorkItemTrees: vi.fn().mockResolvedValue({ trees: {} }),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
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

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/b/platform"]}>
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
const triggerOf = async (id: string) => within(await screen.findByTestId(`board-card-${id}`)).getByTestId(`assign-trigger-${id}`)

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
    expect(within(card).queryByTestId("assign-trigger-TSK-1")).toBeNull()
    expect(rightClick(card)).toBe(true)
    expect(screen.queryByTestId("assign-employee")).toBeNull()
  })
})

describe("the assignee circle", () => {
  it("is a button on an open card that opens the same two entries under it, and picking one assigns", async () => {
    renderBoard()
    const trigger = await triggerOf("TSK-1")
    expect(trigger.tagName).toBe("BUTTON")
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu")
    expect(trigger.getAttribute("aria-label")).toBe("Assign TSK-1")

    fireEvent.click(trigger)

    const menu = within(await screen.findByTestId("assign-menu"))
    expect(menu.getByTestId("assign-employee")).toBeTruthy()
    expect(menu.getByTestId("assign-person")).toBeTruthy()
    // Only the assign entries, not the card's whole menu; and the Todo did not open.
    expect(screen.queryByTestId("board-card-open")).toBeNull()
    expect(screen.queryByTestId("task-probe")).toBeNull()

    fireEvent.click(menu.getByTestId("assign-employee"))
    fireEvent.click(await screen.findByTestId("assign-employee-max-lead"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "max-lead"))
    await waitFor(() => expect(circles("TSK-1").getByTestId("agent-circle")).toBeTruthy())
  })

  it("is plain circles on a closed card", async () => {
    renderBoard()
    fireEvent.click(await screen.findByTestId("board-closed-rail"))
    await screen.findByTestId("board-card-TSK-9")
    expect(within(cardOf("TSK-9")).queryByTestId("assign-trigger-TSK-9")).toBeNull()
    expect(within(cardOf("TSK-9")).getByTestId("assignee-circles")).toBeTruthy()
  })

  it("puts focus on the first entry when a keyboard press opened the menu, so Right opens its flyout at once", async () => {
    renderBoard()
    const trigger = await triggerOf("TSK-1")
    trigger.focus()
    fireEvent.click(trigger, { detail: 0 })
    const employee = await screen.findByTestId("assign-employee")
    await waitFor(() => expect(document.activeElement).toBe(employee))
    fireEvent.keyDown(employee, { key: "ArrowRight" })
    expect(await screen.findByTestId("assign-employee-flyout")).toBeTruthy()
  })

  it("hands focus back to the circle when a keyboard press opened the menu and it is closed", async () => {
    renderBoard()
    const trigger = await triggerOf("TSK-1")
    trigger.focus()
    // Enter or Space on a focused button is a click with no pointer.
    fireEvent.click(trigger, { detail: 0 })
    await screen.findByTestId("assign-menu")
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("assign-menu")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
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

  it("opens a sheet with Employee and Person as two rows, from the circle, and works by tap alone", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1"))

    const sheet = within(await screen.findByTestId("assign-sheet"))
    expect(screen.queryByTestId("assign-menu")).toBeNull()
    expect(sheet.getByTestId("assign-sheet-employee")).toBeTruthy()
    expect(sheet.getByTestId("assign-sheet-person")).toBeTruthy()

    fireEvent.click(sheet.getByTestId("assign-sheet-employee"))
    expect(await sheet.findByTestId("assignee-option-ada-dev")).toBeTruthy()
    // Back returns to the two rows.
    fireEvent.click(sheet.getByTestId("assign-sheet-back"))
    expect(await sheet.findByTestId("assign-sheet-person")).toBeTruthy()

    fireEvent.click(sheet.getByTestId("assign-sheet-employee"))
    fireEvent.click(await sheet.findByTestId("assignee-option-max-lead"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-1", "max-lead"))
    await waitFor(() => expect(screen.queryByTestId("assign-sheet")).toBeNull())
  })

  it("names a person from the sheet's Person row", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1"))
    const sheet = within(await screen.findByTestId("assign-sheet"))
    fireEvent.click(sheet.getByTestId("assign-sheet-person"))
    fireEvent.click(await sheet.findByTestId("person-option-pat1"))
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(updateWorkItem.mock.calls[0]![1]).toMatchObject({ patch: { humanAssignee: "user:pat1" } })
  })

  it("is one Assign to… row of the long-press menu, which gives way to the same sheet", async () => {
    renderBoard()
    rightClick(await screen.findByTestId("board-card-TSK-1"))
    await screen.findByTestId("board-card-menu")
    expect(screen.queryByTestId("assign-employee")).toBeNull()

    fireEvent.click(screen.getByTestId("assign-menu-sheet"))

    expect(await screen.findByTestId("assign-sheet")).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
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

  it("is the same from the assignee circle", async () => {
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1"))
    const menu = within(await screen.findByTestId("assign-menu"))
    expect(menu.getByTestId("assign-person").getAttribute("aria-haspopup")).toBeNull()
    fireEvent.click(menu.getByTestId("assign-person"))
    expect(screen.queryByTestId("assign-person-flyout")).toBeNull()
    expect(updateWorkItem).not.toHaveBeenCalled()
  })

  it("keeps the Person flyout on any other board", async () => {
    rows = { backlog: [compact("TSK-1", "backlog", { department: "personal", humanAssignee: "@operator" })] }
    renderBoard()
    const flyout = await openFlyout("TSK-1", "person")
    expect(await flyout.findByTestId("assign-person-operator")).toBeTruthy()
  })

  it("is a row of the phone's sheet with no list behind it", async () => {
    setViewport(true)
    renderBoard()
    fireEvent.click(await triggerOf("TSK-1"))
    const sheet = within(await screen.findByTestId("assign-sheet"))
    const person = sheet.getByTestId("assign-sheet-person")
    expect(person.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(person)
    expect(screen.queryByTestId("person-option-pat1")).toBeNull()
    expect(sheet.getByTestId("assign-sheet-employee")).toBeTruthy()
    expect(updateWorkItem).not.toHaveBeenCalled()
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
