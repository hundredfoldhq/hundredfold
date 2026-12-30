import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  getBoardEmployees: vi.fn(), addBoardEmployee: vi.fn(), removeBoardEmployee: vi.fn(),
  getMemberBoardEmployees: vi.fn(), memberAddBoardEmployee: vi.fn(), memberRemoveBoardEmployee: vi.fn(),
  getBoardRoster: vi.fn(), listOwnEmployees: vi.fn(),
}))
const org = vi.hoisted(() => ({ getOrg: vi.fn(), getDepartments: vi.fn(async () => ({ departments: [{ slug: "mine", personal: true }] })) }))
vi.mock("@/lib/accounts-api", async (importActual) => ({ ...(await importActual<typeof import("@/lib/accounts-api")>()), accountsApi: api }))
vi.mock("@/lib/api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, ...org } }
})
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

import "@/test/preload-dialogs"
import { AccountsError } from "@/lib/accounts-api"
import { BoardEmployees, grantText } from "../board-employees"
import { BoardShareDialog } from "../board-share-dialog"

const employee = (name: string, displayName: string, department = "general", system = false) => ({ name, displayName, department, system })

function show(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>)
}

const picker = () => screen.findByRole("listbox", { name: "Agent to add" })
const option = (name: string) => within(screen.getByRole("listbox", { name: "Agent to add" })).getByRole("option", { name: new RegExp(name) })

beforeEach(() => {
  vi.resetAllMocks()
  org.getDepartments.mockResolvedValue({ departments: [{ slug: "mine", personal: true }] } as never)
  org.getOrg.mockResolvedValue({ departments: [], employees: [employee("planner", "Planner"), employee("writer", "Writer", "launch"), employee("todo-dispatcher", "Todo Dispatcher", "system", true)] })
  api.getBoardEmployees.mockResolvedValue(["planner"])
  api.getMemberBoardEmployees.mockResolvedValue([])
})

describe("the agents on a private board", () => {
  it("lists those added, marks them Added, and adds one of the rest, never a system agent", async () => {
    api.addBoardEmployee.mockResolvedValue(["planner", "writer"])
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    expect((await screen.findByTestId("board-employee-planner")).textContent).toContain("Planner")
    await picker()
    expect(option("Planner").textContent).toContain("Added")
    expect(option("Planner").getAttribute("aria-disabled")).toBe("true")
    expect(screen.queryByText("Todo Dispatcher")).toBeNull()
    fireEvent.click(option("Writer"))
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("board-employee-writer")).textContent).toContain("Writer")
    expect(api.addBoardEmployee).toHaveBeenCalledWith("mine", "writer")
    expect(screen.getByText("There is no other agent to add.")).toBeTruthy()
  })

  it("adds nobody until Add is pressed, and says what the choice grants", async () => {
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    await picker()
    fireEvent.click(option("Writer"))
    expect(api.addBoardEmployee).not.toHaveBeenCalled()
    expect(option("Writer").getAttribute("aria-selected")).toBe("true")
    expect(screen.getByText("Writer will be able to read and change this board's Todos.")).toBeTruthy()
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("adds by keyboard alone, and Enter on a row does not submit the form", async () => {
    const user = userEvent.setup()
    api.addBoardEmployee.mockResolvedValue(["planner", "writer"])
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    const listbox = await picker()
    listbox.focus()
    await user.keyboard("{Enter}")
    expect(api.addBoardEmployee).not.toHaveBeenCalled()
    expect(screen.getByText("Writer will be able to read and change this board's Todos.")).toBeTruthy()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add" }))
    await user.keyboard("{Enter}")
    expect(api.addBoardEmployee).toHaveBeenCalledWith("mine", "writer")
    expect((await screen.findByTestId("board-employee-writer")).textContent).toContain("Writer")
  })

  it("links the picker to what adding gives", async () => {
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    const listbox = await picker()
    const describedBy = listbox.getAttribute("aria-describedby")
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy!)?.textContent).toBe(grantText("operator"))
  })

  it("removes one only once asked again", async () => {
    api.removeBoardEmployee.mockResolvedValue([])
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    const held = (name: string) => fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter", repeat: true })
    await screen.findByRole("button", { name: "Remove Planner" })
    // A held Enter neither asks nor takes the question back: only a fresh press does.
    expect(held("Remove Planner")).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Remove Planner" }))
    expect(api.removeBoardEmployee).not.toHaveBeenCalled()
    expect(held("Cancel")).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Remove" }))
    expect(await screen.findByText("No agent has been added to this board yet.")).toBeTruthy()
    expect(api.removeBoardEmployee).toHaveBeenCalledWith("mine", "planner")
    // Its button went with it: the keyboard stays in the dialog.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("board-employees")))
  })

  it("leaves out those of the board's own department, who are on it already", async () => {
    show(<BoardEmployees department="launch" mode="operator" personal={false} />)
    expect(await screen.findByText("There is no other agent to add.")).toBeTruthy()
  })

  it("goes to a member's own routes, and says why there is nobody to add", async () => {
    org.getOrg.mockResolvedValue({ departments: [], employees: [] })
    show(<BoardEmployees department="hers" mode="member" personal={false} />)
    expect(await screen.findByText(/once it has worked on a board you are on/)).toBeTruthy()
    expect(api.getMemberBoardEmployees).toHaveBeenCalledWith("hers")
    expect(api.getBoardEmployees).not.toHaveBeenCalled()
  })

  it("keeps the list and says why when a change is refused", async () => {
    api.addBoardEmployee.mockRejectedValue(new AccountsError(403, "Only this private board's owner can change who is on it"))
    show(<BoardEmployees department="mine" mode="operator" personal={false} />)
    await picker()
    fireEvent.click(option("Writer"))
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("board-employees-error")).textContent).toMatch(/Only this private board's owner/)
    expect(screen.getByTestId("board-employee-planner")).toBeTruthy()
    // A refused add keeps the choice, so the same press can be tried again.
    expect(option("Writer").getAttribute("aria-selected")).toBe("true")
    expect(screen.getByText("Writer will be able to read and change this board's Todos.")).toBeTruthy()
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe("what adding one gives", () => {
  it("is the board's Todos, and for a member says their calendar stays closed", () => {
    expect(grantText("operator")).toMatch(/given them to work on/)
    expect(grantText("operator")).not.toMatch(/calendar/)
    expect(grantText("member")).toMatch(/does not open your calendar/)
  })
})

describe("the dialog of a personal board", () => {
  it("has your agents and those added before, no people, and lends no more", async () => {
    api.listOwnEmployees.mockResolvedValue([])
    show(<BoardShareDialog department="mine" mode="operator" people={false} employees personal open onClose={() => {}} />)
    expect(await screen.findByRole("heading", { name: "Agents on Personal" })).toBeTruthy()
    expect(await screen.findByTestId("own-employees")).toBeTruthy()
    expect(await screen.findByRole("heading", { name: "Added before" })).toBeTruthy()
    expect((await screen.findByTestId("board-employee-planner")).textContent).toContain("Planner")
    expect(screen.queryByLabelText("Email")).toBeNull()
    expect(screen.queryByRole("listbox", { name: "Agent to add" })).toBeNull()
    expect(api.getBoardRoster).not.toHaveBeenCalled()
  })

  it("takes one added before off, once asked again", async () => {
    api.listOwnEmployees.mockResolvedValue([])
    api.removeBoardEmployee.mockResolvedValue([])
    show(<BoardEmployees department="mine" mode="operator" personal />)
    fireEvent.click(await screen.findByRole("button", { name: "Remove Planner" }))
    expect(api.removeBoardEmployee).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(api.removeBoardEmployee).toHaveBeenCalledWith("mine", "planner"))
  })

  it("shows a member only what was added before, and none of the rest", async () => {
    show(<BoardEmployees department="hers" mode="member" personal />)
    expect(await screen.findByText("No agent has been added to this board.")).toBeTruthy()
    expect(screen.queryByTestId("own-employees")).toBeNull()
    expect(api.listOwnEmployees).not.toHaveBeenCalled()
  })

  it("closes the search on Escape and leaves the dialog open, on a board that lends", async () => {
    const onClose = vi.fn()
    show(<BoardShareDialog department="mine" mode="operator" people={false} employees open onClose={onClose} />)
    await picker()
    fireEvent.click(screen.getByRole("button", { name: /search agents/i }))
    const search = screen.getByPlaceholderText(/filter/i)
    fireEvent.change(search, { target: { value: "writer" } })
    fireEvent.keyDown(search, { key: "Escape" })
    expect(screen.queryByPlaceholderText(/filter/i)).toBeNull()
    expect(screen.getByRole("button", { name: /search agents/i })).toBeDefined()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole("dialog")).toBeTruthy()
  })
})
