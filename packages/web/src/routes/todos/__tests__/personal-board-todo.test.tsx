import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type Employee, type WorkItemCompactWire, type WorkItemDetailWire, type WorkItemFullWire } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { workItemNode } from "./fixtures/task-wire"
import { AutoDispatchOffMark, AutoDispatchStateMark, autoDispatchApplies } from "../auto-dispatch-mark"
import { cardDispatchRow } from "../board/dispatch-row"
import { NewTodoDialog } from "../new-todo-dialog"
import { mayGive, noneOfYourOwn, offeredEmployees } from "../own-employees"
import { AssigneePickerContent } from "../pickers/picker-contents"
import { ChipCluster } from "../task-page/chip-cluster"
import TaskPage from "../task-page/task-page"
import "@/test/preload-dialogs"

/* A Todo on a personal board is given only to the employees of that board's department, which are its person's own, so no
 * screen offers another. What decides is the gateway's `personalBoard` on the Todo, or `personal` on a board's row: never the
 * board's slug. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const { tree } = vi.hoisted(() => ({ tree: { dispatch: { allowed: true } as unknown } }))
const who = vi.hoisted(() => ({ member: false, role: undefined as string | undefined }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => (who.member ? { user: "u", boards: [] } : null), useBoardAbilities: () => (who.member && who.role ? { role: who.role, canContribute: who.role !== "viewer", canShare: who.role === "owner" } : null) }))
vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: () => Promise.resolve({ roots: [], detached: [], dispatch: tree.dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } }),
}))

const MASON: Employee = { name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" }
/** One of the person's own: of the department the Todos under test sit in. */
const ADA: Employee = { name: "ada", displayName: "Ada", department: "mine", rank: "employee", engine: "claude", model: "m", persona: "p" }
const calls = vi.hoisted(() => ({ getWorkItem: vi.fn(), createWorkItem: vi.fn(), assignWorkItem: vi.fn(), dispatchTodo: vi.fn(), updateWorkItem: vi.fn(), setWorkItemStatus: vi.fn() }))
/** The Todo's relations tree: a member's tree counts as theirs by who made it and who holds it. */
const relations = vi.hoisted(() => ({ root: { children: [] } as Record<string, unknown> }))
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    ...calls,
    getWorkItemTree: vi.fn().mockImplementation(async () => ({ tree: { root: relations.root, totals: {}, spendUsd: 0 } })),
    listWorkItemSessions: vi.fn().mockResolvedValue([]),
    listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
    listLabels: vi.fn().mockResolvedValue({ labels: [] }),
    getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
    getOrg: vi.fn().mockImplementation(async () => ({ departments: ["platform"], employees: [MASON, ADA], hierarchy: { root: null, sorted: [], warnings: [] } })),
  },
}))

const REFUSED = { allowed: false, code: "personal_board", reason: "Todo TSK-12 is on a personal board: only its owner's own agents take it" }

const detailOf = (over: Partial<WorkItemFullWire>): WorkItemDetailWire => ({
  workItem: {
    id: "TSK-12", version: 3, title: "Collect the parcel", body: null, status: "backlog", department: "mine", assignee: null, priority: 2, rank: null,
    source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null, ...over,
  },
  spendUsd: 0,
  events: [],
})

const wrap = (view: React.ReactNode, at = "/todos/TSK-12") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[at]}>{view}</MemoryRouter>
  </QueryClientProvider>,
)
async function openPage(over: Partial<WorkItemFullWire>, dispatch: unknown, extra: Partial<WorkItemDetailWire> = {}) {
  calls.getWorkItem.mockResolvedValue({ ...detailOf(over), ...extra })
  relations.root = { id: "TSK-12", createdBy: "user:u", assignee: over.assignee ?? null, status: over.status ?? "backlog", department: "mine", children: [] }
  tree.dispatch = dispatch
  wrap(<Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>)
  return within(await screen.findByTestId("task-props-rail"))
}

beforeEach(() => {
  vi.clearAllMocks()
  who.member = false
  who.role = undefined
  calls.createWorkItem.mockResolvedValue({ workItem: { id: "TSK-20", version: 1 } })
  calls.assignWorkItem.mockResolvedValue({ workItem: { id: "TSK-20", version: 2 } })
})

describe("the page of a Todo on a personal board", () => {
  it("says why it is not dispatched without an agent, and offers its own agent row instead", async () => {
    const rail = await openPage({ personalBoard: true }, REFUSED)
    expect((await rail.findByTestId("rail-dispatch-held")).textContent).toContain("only its owner's own agents")
    for (const offer of ["rail-dispatch", "rail-dispatchLater", "rail-auto-start"]) expect(rail.queryByTestId(offer), offer).toBeNull()
    expect(rail.getByTestId("rail-assignee")).toBeTruthy()
    expect(rail.getByTestId("rail-person")).toBeTruthy()
  })

  it("offers Dispatch once an agent of its own holds it, and starts it with the same call", async () => {
    const user = userEvent.setup()
    calls.dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", sessionId: "s1", status: "running", reused: false })
    const rail = await openPage({ personalBoard: true, assignee: "ada" }, { allowed: true })
    await user.click(await rail.findByTestId("rail-dispatch"))
    expect(calls.dispatchTodo).toHaveBeenCalledWith("TSK-12")
  })

  it("lists the board's own agents to give it to, and nobody else's", async () => {
    const rail = await openPage({ personalBoard: true, assignee: "mason" }, REFUSED)
    await userEvent.setup().click(rail.getByTestId("rail-assignee"))
    expect(await rail.findByTestId("assignee-option-ada")).toBeTruthy()
    expect(rail.queryByTestId("assignee-option-mason")).toBeNull()
    expect(rail.getByTestId("assignee-option-unassign")).toBeTruthy()
  })

  it("says where to add one when the board has none of its own", async () => {
    calls.getWorkItem.mockResolvedValue(detailOf({ personalBoard: true, department: "elsewhere" }))
    tree.dispatch = REFUSED
    wrap(<Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>)
    const rail = within(await screen.findByTestId("task-props-rail"))
    await userEvent.setup().click(rail.getByTestId("rail-assignee"))
    expect(await rail.findByText(/You have no agents yet/)).toBeTruthy()
    expect(rail.queryByTestId("assignee-search")).toBeNull()
  })

  it("has an agent chip on a phone, which clears one it holds", () => {
    const rowFor = vi.fn(() => ({ onOpen: vi.fn(), open: false, picker: null, onClear: vi.fn() }))
    const chips = (over: Partial<WorkItemFullWire>) =>
      render(<MemoryRouter><ChipCluster detail={detailOf(over)} byName={new Map([["ada", ADA]])} rowFor={rowFor} mobile /></MemoryRouter>)
    const { unmount } = chips({ personalBoard: true })
    expect([screen.getByTestId("chip-assignee") !== null, screen.getByTestId("chip-person") !== null]).toEqual([true, true])
    unmount()
    chips({ personalBoard: true, assignee: "ada" })
    expect(screen.getByTestId("chip-assignee-clear")).toBeTruthy()
  })

  it("gives a board member no Agent row until an agent holds the Todo, on the page and as a chip", async () => {
    who.member = true
    const none = await openPage({ personalBoard: true }, REFUSED)
    expect(none.getByTestId("rail-person")).toBeTruthy()
    expect(none.queryByTestId("rail-assignee")).toBeNull()
    cleanup()
    const held = await openPage({ personalBoard: true, assignee: "ada" }, REFUSED)
    expect(held.getByTestId("rail-assignee")).toBeTruthy()
    cleanup()
    // A member who may not give has no pick on the agent row (the page's `restrictRows` leaves none), so the chip shows only while one holds it.
    const rowFor = vi.fn((row: string) => (row === "assignee" ? undefined : { onOpen: vi.fn(), open: false, picker: null, onClear: vi.fn() }))
    const chips = (over: Partial<WorkItemFullWire>) =>
      render(<MemoryRouter><ChipCluster detail={detailOf(over)} byName={new Map([["ada", ADA]])} rowFor={rowFor as never} mobile /></MemoryRouter>)
    const { unmount } = chips({ personalBoard: true })
    expect([screen.queryByTestId("chip-assignee"), screen.getByTestId("chip-person") !== null]).toEqual([null, true])
    unmount()
    chips({ personalBoard: true, assignee: "ada" })
    expect(screen.getByTestId("chip-assignee")).toBeTruthy()
  })

  describe("for a board member who owns that board", () => {
    beforeEach(() => { who.member = true; who.role = "owner" })

    it("offers the Agent row with none held, lists their own agents only, and gives the Todo to the one chosen", async () => {
      const user = userEvent.setup()
      calls.assignWorkItem.mockResolvedValue({ workItem: { id: "TSK-12", version: 4 } })
      const rail = await openPage({ personalBoard: true }, REFUSED)
      await user.click(await rail.findByTestId("rail-assignee"))
      expect(await rail.findByTestId("assignee-option-ada")).toBeTruthy()
      expect(rail.queryByTestId("assignee-option-mason")).toBeNull()
      await user.click(rail.getByTestId("assignee-option-ada"))
      await waitFor(() => expect(calls.assignWorkItem).toHaveBeenCalledWith("TSK-12", "ada"))
      // Nothing is started by giving it, and the Dispatcher's rows are not theirs.
      expect(calls.dispatchTodo).not.toHaveBeenCalled()
      for (const offer of ["rail-dispatchLater", "rail-auto-start"]) expect(rail.queryByTestId(offer), offer).toBeNull()
    })

    it("offers Start, not Dispatch, once their own agent holds it, and starts it with the one call", async () => {
      const user = userEvent.setup()
      calls.dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", status: "running", reused: false })
      const rail = await openPage({ personalBoard: true, assignee: "ada" }, { allowed: false, code: "x", reason: "x" })
      const start = await rail.findByTestId("rail-dispatch")
      expect(start.textContent).toBe("Start")
      expect(rail.getByTestId("rail-assignee-clear")).toBeTruthy()
      await user.click(start)
      expect(calls.dispatchTodo).toHaveBeenCalledWith("TSK-12")
    })

    it("offers no Start with no agent on it, and none while it is being worked", async () => {
      const none = await openPage({ personalBoard: true }, REFUSED)
      expect(none.queryByTestId("rail-dispatch")).toBeNull()
      cleanup()
      const working = await openPage({ personalBoard: true, assignee: "ada", status: "executing" }, REFUSED)
      expect(working.queryByTestId("rail-dispatch")).toBeNull()
    })

    it("offers no Start for a Todo in progress, done or cancelled, and no giving or taking off while it is in progress", async () => {
      for (const status of ["executing", "done", "cancelled"] as const) {
        const rail = await openPage({ personalBoard: true, assignee: "ada", status }, REFUSED)
        await rail.findByTestId("rail-assignee")
        expect(rail.queryByTestId("rail-dispatch"), status).toBeNull()
        if (status === "executing") expect(rail.queryByTestId("rail-assignee-clear")).toBeNull()
        cleanup()
      }
      const open = await openPage({ personalBoard: true, assignee: "ada", status: "in_review" }, REFUSED)
      expect((await open.findByTestId("rail-dispatch")).textContent).toBe("Start")
      expect(open.getByTestId("rail-assignee-clear")).toBeTruthy()
    })

    it("offers Mark done from in progress, in review and blocked, Back to To do from all but review, and says an agent's finished Todo is for them to look at", async () => {
      const user = userEvent.setup()
      for (const status of ["executing", "in_review", "blocked"] as const) {
        await openPage({ personalBoard: true, assignee: "ada", status }, REFUSED)
        expect(await screen.findByTestId("task-mark-done"), status).toBeTruthy()
        expect(!!screen.queryByTestId("task-back-to-todo"), status).toBe(status !== "in_review")
        expect(!!screen.queryByText("Finished. Have a look, then mark it done."), status).toBe(status === "in_review")
        cleanup()
      }
      calls.setWorkItemStatus.mockResolvedValue({ workItem: { id: "TSK-12", version: 4 } })
      await openPage({ personalBoard: true, assignee: "ada", status: "in_review" }, REFUSED)
      await user.click(await screen.findByTestId("task-mark-done"))
      await waitFor(() => expect(calls.setWorkItemStatus).toHaveBeenCalled())
      expect(calls.setWorkItemStatus.mock.calls[0]!.slice(0, 2)).toEqual(["TSK-12", "done"])
    })

    it("says Started for a start that sent the work, even when the gateway reused the old chat", async () => {
      const user = userEvent.setup()
      calls.dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", status: "running", reused: true })
      const rail = await openPage({ personalBoard: true, assignee: "ada", status: "in_review" }, REFUSED)
      await user.click(await rail.findByTestId("rail-dispatch"))
      expect((await screen.findByTestId("task-callout")).textContent).toBe("Started")
    })

    it("shows the gateway's plain words when a start is refused for a run that is live", async () => {
      const user = userEvent.setup()
      calls.dispatchTodo.mockRejectedValue(new ApiError(409, "Your agent is already working on this Todo.", "TODO_ALREADY_EXECUTING"))
      const rail = await openPage({ personalBoard: true, assignee: "ada" }, REFUSED)
      await user.click(await rail.findByTestId("rail-dispatch"))
      expect((await screen.findByTestId("task-callout")).textContent).toBe("Your agent is already working on this Todo.")
    })

    it("points the Sessions tab to the agent's chats only for one of their own", async () => {
      const user = userEvent.setup()
      await openPage({ personalBoard: true, assignee: "ada" }, REFUSED)
      await user.click(await screen.findByRole("tab", { name: /Sessions/ }))
      expect(await screen.findByText(/in its chats under/)).toBeTruthy()
      cleanup()
      // "Added before": a company employee holds it, and has no chats there.
      await openPage({ personalBoard: true, assignee: "mason" }, REFUSED)
      await userEvent.setup().click(await screen.findByRole("tab", { name: /Sessions/ }))
      expect(await screen.findByText("No session has worked on this yet.")).toBeTruthy()
      expect(screen.queryByText(/in its chats under/)).toBeNull()
      cleanup()
      // A shared board.
      await openPage({ personalBoard: undefined, assignee: "mason" } as never, REFUSED)
      await userEvent.setup().click(await screen.findByRole("tab", { name: /Sessions/ }))
      expect(screen.queryByText(/in its chats under/)).toBeNull()
    })

    it("still lists the employee's work once the Todo has been given back to the member", async () => {
      const user = userEvent.setup()
      const work = [{ chat: "chat-1", employeeName: "Ada", status: "idle", lastActivity: "2026-07-23T08:00:00.000Z" }]
      await openPage({ personalBoard: true, assignee: null }, REFUSED, { employeeWork: work })
      await user.click(await screen.findByRole("tab", { name: /Sessions/ }))
      expect((await screen.findByTestId("employee-work-link")).getAttribute("href")).toBe("/employees/chat-1")
      expect(screen.queryByText("No session has worked on this yet.")).toBeNull()
    })

    it("heads the start row Start for a member, never Dispatch", async () => {
      const rail = await openPage({ personalBoard: true, assignee: "ada" }, REFUSED)
      await rail.findByTestId("rail-dispatch")
      expect(rail.queryByText("Dispatch")).toBeNull()
      expect(rail.getByText("Start", { selector: "span,div,h3,h4,p" })).toBeTruthy()
    })

    it("offers to clear the start date a repeating Todo's next Todo was made with, and sends the one write", async () => {
      const user = userEvent.setup()
      calls.updateWorkItem.mockResolvedValue({ workItem: { id: "TSK-12", version: 4, startAt: null } })
      const rail = await openPage({ personalBoard: true, assignee: "ada", startAt: "2999-01-01T00:00:00.000Z", startDateOnly: true }, { allowed: false, code: "x", reason: "x" })
      await user.click(await rail.findByTestId("rail-start-clear"))
      await waitFor(() => expect(calls.updateWorkItem).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ expectedVersion: 3, patch: { startAt: null } })))
    })

    it("offers no clear without a start date, nor on a Todo that has left the To do column", async () => {
      const bare = await openPage({ personalBoard: true, assignee: "ada" }, { allowed: false, code: "x", reason: "x" })
      expect(bare.queryByTestId("rail-start-clear")).toBeNull()
      cleanup()
      const moving = await openPage({ personalBoard: true, assignee: "ada", status: "executing", startAt: "2999-01-01T00:00:00.000Z" }, { allowed: false, code: "x", reason: "x" })
      expect(moving.queryByTestId("rail-start-clear")).toBeNull()
    })

    it("shows the gateway's words when taking the agent off is refused", async () => {
      const user = userEvent.setup()
      calls.updateWorkItem.mockRejectedValue(new ApiError(409, "cannot unassign it while it is executing"))
      const rail = await openPage({ personalBoard: true, assignee: "ada", status: "in_review" }, REFUSED)
      await user.click(await rail.findByTestId("rail-assignee-clear"))
      await waitFor(() => expect(calls.updateWorkItem).toHaveBeenCalled())
      expect((await screen.findByTestId("task-callout")).textContent).toMatch(/cannot unassign it while it is executing/)
    })

    it("keeps the page editable while their agent works and after it finishes", async () => {
      // The title is editable (a button) rather than plain text once the tree is read as theirs.
      for (const status of ["executing", "in_review"] as const) {
        await openPage({ personalBoard: true, assignee: "ada", status }, REFUSED)
        await waitFor(() => expect(screen.getByTestId("task-title").tagName).not.toBe("H1"))
        cleanup()
      }
    })

    it("offers no giving or starting while a company agent elsewhere in the tree holds a Todo", async () => {
      const rail = await openPage({ personalBoard: true, assignee: "ada" }, REFUSED)
      relations.root = { ...relations.root, children: [{ id: "TSK-13", createdBy: "user:u", assignee: "mason", status: "backlog", children: [] }] }
      cleanup()
      calls.getWorkItem.mockResolvedValue(detailOf({ personalBoard: true, assignee: "ada" }))
      wrap(<Routes><Route path="/todos/:todoId" element={<TaskPage />} /></Routes>)
      const again = within(await screen.findByTestId("task-props-rail"))
      await waitFor(() => expect(again.queryByTestId("rail-dispatch")).toBeNull())
      expect(rail).toBeTruthy()
    })

    it("offers neither giving, taking off nor starting while an agent added before holds it", async () => {
      const rail = await openPage({ personalBoard: true, assignee: "mason" }, REFUSED)
      expect(rail.getByTestId("rail-assignee")).toBeTruthy()
      expect(rail.queryByTestId("rail-assignee-clear")).toBeNull()
      expect(rail.queryByTestId("rail-dispatch")).toBeNull()
      await userEvent.setup().click(rail.getByTestId("rail-assignee"))
      expect(rail.queryByTestId("assignee-option-ada")).toBeNull()
    })

    it("says where to add one when they have none, with a way to the screen that adds it", async () => {
      const { api } = await import("@/lib/api")
      vi.mocked(api.getOrg).mockImplementation(async () => ({ departments: ["platform"], employees: [MASON], hierarchy: { root: null, sorted: [], warnings: [] } }) as never)
      const rail = await openPage({ personalBoard: true }, REFUSED)
      await userEvent.setup().click(await rail.findByTestId("rail-assignee"))
      const link = await rail.findByTestId("none-of-your-own-link")
      expect(link.getAttribute("href")).toBe("/employees")
      expect(rail.queryByTestId("assignee-search")).toBeNull()
    })
  })

  it("is the same for a member who may only read the board: no Agent row until one holds it", async () => {
    who.member = true
    who.role = "viewer"
    const rail = await openPage({ personalBoard: true }, REFUSED)
    expect(rail.queryByTestId("rail-assignee")).toBeNull()
  })

  it("names no one in a comment's mention list", async () => {
    await openPage({ personalBoard: true }, REFUSED)
    await userEvent.setup().type(screen.getByTestId("composer-input"), "@ma")
    expect(screen.queryByText("Mason")).toBeNull()
  })

  it("keeps all of it on any other board, one whose slug is `personal` too", async () => {
    const rail = await openPage({ department: "personal" }, { allowed: true })
    for (const offer of ["rail-dispatch", "rail-dispatchLater", "rail-auto-start", "rail-assignee"]) expect(await rail.findByTestId(offer), offer).toBeTruthy()
    await userEvent.setup().type(screen.getByTestId("composer-input"), "@ma")
    expect(await screen.findByText("Mason")).toBeTruthy()
  })
})

describe("the person on a personal board is its owner, shown and never chosen", () => {
  it("is on the page with no picker and no Remove, where on another board it has both", async () => {
    const user = userEvent.setup()
    const personal = await openPage({ personalBoard: true, humanAssignee: "@operator" }, REFUSED)
    expect(personal.getByTestId("rail-person").textContent).toContain("operator")
    expect(personal.queryByTestId("rail-person-clear")).toBeNull()
    await user.click(personal.getByTestId("rail-person"))
    expect(document.querySelector('[data-testid="person-picker"], [data-testid^="person-option-"]')).toBeNull()
  })

  it("keeps the picker and the Remove on any other board", async () => {
    const rail = await openPage({ department: "platform", humanAssignee: "@operator", assignee: "mason" }, { allowed: true })
    expect(rail.getByTestId("rail-person-clear")).toBeTruthy()
    await userEvent.setup().click(rail.getByTestId("rail-person"))
    expect(await screen.findByTestId("person-option-operator")).toBeTruthy()
  })

  it("is a chip with no Remove on a phone", () => {
    const rowFor = vi.fn(() => ({ onOpen: vi.fn(), open: false, picker: null, onClear: vi.fn() }))
    render(<MemoryRouter><ChipCluster detail={detailOf({ personalBoard: true, humanAssignee: "@operator" })} byName={new Map()} rowFor={rowFor} mobile /></MemoryRouter>)
    expect(screen.getByTestId("chip-person").textContent).toContain("operator")
    expect(screen.queryByTestId("chip-person-clear")).toBeNull()
  })
})

describe("the other places that give a Todo to an agent", () => {
  it("leaves Dispatch out of a card's menu until an agent of its own holds it", () => {
    const card = { ...detailOf({}).workItem } as WorkItemCompactWire
    expect(cardDispatchRow({ ...card, personalBoard: true }, false)).toBeNull()
    expect(cardDispatchRow({ ...card, personalBoard: true, assignee: "@operator" }, false)).toBeNull()
    expect(cardDispatchRow({ ...card, personalBoard: true, assignee: "ada" }, false)).toEqual({ disabled: false })
    expect(cardDispatchRow({ ...card, department: "personal" }, false)).toEqual({ disabled: false })
  })

  it("marks no card or list row for automatic starts, whichever way the setting is", () => {
    for (const autoStart of [true, false]) {
      const item = { ...detailOf({}).workItem, status: "backlog", autoStart } as WorkItemCompactWire
      expect(autoDispatchApplies({ ...item, personalBoard: true })).toBe(false)
      const marks = (personalBoard?: true) => render(<><AutoDispatchStateMark item={{ ...item, personalBoard }} /><AutoDispatchOffMark item={{ ...item, personalBoard }} /></>)
      const personal = marks(true)
      expect(personal.container.childElementCount).toBe(0)
      personal.unmount()
      const other = marks()
      expect(other.container.childElementCount).toBeGreaterThan(0)
      other.unmount()
    }
  })

  it("offers the operator alone where a sub-Todo or a search result is assigned", () => {
    const detail = { workItem: workItemNode("TSK-13", { personalBoard: true }), spendUsd: 0, events: [] }
    render(<AssigneePickerContent detail={detail} employees={[MASON]} commit={vi.fn()} onDone={vi.fn()} offerOperator />)
    expect([...document.querySelectorAll<HTMLElement>("[data-picker-row]")].map((row) => row.dataset.testid)).toEqual(["assignee-option-@operator"])
    expect(screen.getByText(/You have no agents yet/)).toBeTruthy()
    expect(screen.queryByTestId("assignee-search")).toBeNull()
  })
})

describe("whom a Todo may be given to", () => {
  const roster = [MASON, ADA, { ...ADA, name: "sys", system: true }]
  it("is the agents of the board's own department on a personal board, and any but a system one elsewhere", () => {
    expect(offeredEmployees(roster, { department: "mine", personalBoard: true }).map((one) => one.name)).toEqual(["ada"])
    expect(offeredEmployees(roster, { department: "platform" }).map((one) => one.name)).toEqual(["mason", "ada"])
    expect(offeredEmployees(roster, { department: null, personalBoard: true })).toEqual([])
  })

  it("is a member's own agents on their personal board and nobody else, and the same as ever elsewhere", () => {
    expect(offeredEmployees(roster, { department: "mine", personalBoard: true }).map((one) => one.name)).toEqual(["ada"])
    expect(offeredEmployees(roster, { department: "platform" })).toHaveLength(2)
    expect(noneOfYourOwn("member")).toBe("You have no agents of your own yet. Add one under Agents.")
    expect(noneOfYourOwn()).toMatch(/Add one under Agents/)
  })

  it("lets a member give, take off and start a Todo only while none or one of their own holds it", () => {
    const todo = { department: "mine", personalBoard: true as const }
    expect(mayGive(roster, todo, "member")).toBe(true)
    expect(mayGive(roster, { ...todo, assignee: "ada" }, "member")).toBe(true)
    // In progress: the gateway refuses taking it off, and a second holder would start nothing.
    expect(mayGive(roster, { ...todo, assignee: "ada", status: "executing" }, "member")).toBe(false)
    expect(mayGive(roster, { ...todo, assignee: "ada", status: "executing" }, "operator")).toBe(true)
    // "Added before": a company employee holds it, so the gateway lets the member only comment.
    expect(mayGive(roster, { ...todo, assignee: "mason" }, "member")).toBe(false)
    expect(mayGive(roster, { department: "platform", assignee: null }, "member")).toBe(false)
    expect(mayGive(roster, { department: "platform", assignee: "mason" }, "operator")).toBe(true)
  })
})

describe("a new Todo", () => {
  const row = (slug: string, more: Partial<DepartmentRowWire> = {}): DepartmentRowWire => ({ slug, prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 0, ...more })
  const BOARDS = [row("platform"), row("personal"), row("personal-2", { private: true, personal: true, owned: true })]
  const dialog = (defaults: { department?: string; parentId?: string }) =>
    wrap(<NewTodoDialog onClose={vi.fn()} onCreated={vi.fn()} defaults={{ employees: [MASON], departments: BOARDS, ...defaults }} />)

  it("has no agent on a personal board, and has one on a board that is only called that", () => {
    const { unmount } = dialog({ department: "personal-2" })
    expect(screen.queryByTestId("todo-new-assignee-chip")).toBeNull()
    unmount()
    dialog({ department: "personal" })
    expect(screen.getByTestId("todo-new-assignee-chip")).toBeTruthy()
  })

  it("has none under a Todo of a personal board", async () => {
    calls.getWorkItem.mockResolvedValue(detailOf({ personalBoard: true }))
    dialog({ parentId: "TSK-12" })
    await waitFor(() => expect(screen.queryByTestId("todo-new-assignee-chip")).toBeNull())
  })

  it("shows the board's owner as the person, with no picker, and sends no person: the gateway sets it", async () => {
    const user = userEvent.setup()
    dialog({ department: "personal-2" })
    const chip = screen.getByTestId("todo-new-person-chip")
    expect(chip.textContent).toContain("operator")
    expect(chip.tagName).not.toBe("BUTTON")
    await user.click(chip)
    expect(screen.queryByTestId("todo-new-person-picker")).toBeNull()
    await user.type(screen.getByTestId("todo-new-title"), "Mine")
    await user.click(screen.getByTestId("todo-new-create"))
    await waitFor(() => expect(calls.createWorkItem).toHaveBeenCalledWith(expect.objectContaining({ department: "personal-2" })))
    // Naming the operator through the assign route would make the Todo wait on them.
    expect(calls.assignWorkItem).not.toHaveBeenCalled()
  })

  it("keeps the person chip a choice on any other board", () => {
    dialog({ department: "platform" })
    expect(screen.getByTestId("todo-new-person-chip").tagName).toBe("BUTTON")
  })

  it("drops an agent chosen before the draft moved to a personal board", async () => {
    const user = userEvent.setup()
    dialog({ department: "platform" })
    await user.type(screen.getByTestId("todo-new-title"), "Mine")
    await user.click(screen.getByTestId("todo-new-assignee-chip"))
    await user.click(await screen.findByTestId("assignee-option-mason"))
    await user.click(screen.getByTestId("todo-new-department-chip"))
    await user.click(await screen.findByTestId("department-option-personal-2"))
    await user.click(screen.getByTestId("todo-new-create"))
    await waitFor(() => expect(calls.createWorkItem).toHaveBeenCalledWith(expect.objectContaining({ department: "personal-2" })))
    expect(calls.assignWorkItem).not.toHaveBeenCalled()
  })
})
