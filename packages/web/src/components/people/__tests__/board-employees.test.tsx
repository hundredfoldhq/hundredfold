import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  getBoardEmployees: vi.fn(), addBoardEmployee: vi.fn(), removeBoardEmployee: vi.fn(),
  getMemberBoardEmployees: vi.fn(), memberAddBoardEmployee: vi.fn(), memberRemoveBoardEmployee: vi.fn(),
  getBoardRoster: vi.fn(),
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

const choices = () => [...(screen.getByLabelText("Employee to add") as HTMLSelectElement).options].map((option) => option.text)

beforeEach(() => {
  vi.resetAllMocks()
  org.getDepartments.mockResolvedValue({ departments: [{ slug: "mine", personal: true }] } as never)
  org.getOrg.mockResolvedValue({ departments: [], employees: [employee("planner", "Planner"), employee("writer", "Writer", "launch"), employee("todo-dispatcher", "Todo Dispatcher", "system", true)] })
  api.getBoardEmployees.mockResolvedValue(["planner"])
  api.getMemberBoardEmployees.mockResolvedValue([])
})

describe("the employees on a private board", () => {
  it("lists those added by name, and adds one of the rest, never a system employee", async () => {
    api.addBoardEmployee.mockResolvedValue(["planner", "writer"])
    show(<BoardEmployees department="mine" mode="operator" personal />)
    expect((await screen.findByTestId("board-employee-planner")).textContent).toContain("Planner")
    await waitFor(() => expect(choices()).toEqual(["Choose an employee", "Writer"]))
    fireEvent.change(screen.getByLabelText("Employee to add"), { target: { value: "writer" } })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("board-employee-writer")).textContent).toContain("Writer")
    expect(api.addBoardEmployee).toHaveBeenCalledWith("mine", "writer")
    expect(screen.getByText("There is no other employee to add.")).toBeTruthy()
  })

  it("removes one only once asked again", async () => {
    api.removeBoardEmployee.mockResolvedValue([])
    show(<BoardEmployees department="mine" mode="operator" personal />)
    fireEvent.click(await screen.findByRole("button", { name: "Remove Planner" }))
    expect(api.removeBoardEmployee).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Remove" }))
    expect(await screen.findByText("No employee has been added to this board yet.")).toBeTruthy()
    expect(api.removeBoardEmployee).toHaveBeenCalledWith("mine", "planner")
    // Its button went with it: the keyboard stays in the dialog.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("board-employees")))
  })

  it("leaves out those of the board's own department, who are on it already, unless it is a personal one", async () => {
    show(<BoardEmployees department="launch" mode="operator" personal={false} />)
    expect(await screen.findByText("There is no other employee to add.")).toBeTruthy()
  })

  it("goes to a member's own routes, and says why there is nobody to add", async () => {
    org.getOrg.mockResolvedValue({ departments: [], employees: [] })
    show(<BoardEmployees department="hers" mode="member" personal />)
    expect(await screen.findByText(/once it has worked on a board you are on/)).toBeTruthy()
    expect(api.getMemberBoardEmployees).toHaveBeenCalledWith("hers")
    expect(api.getBoardEmployees).not.toHaveBeenCalled()
  })

  it("keeps the list and says why when a change is refused", async () => {
    api.addBoardEmployee.mockRejectedValue(new AccountsError(403, "Only this private board's owner can change who is on it"))
    show(<BoardEmployees department="mine" mode="operator" personal />)
    await waitFor(() => expect(choices()).toContain("Writer"))
    fireEvent.change(screen.getByLabelText("Employee to add"), { target: { value: "writer" } })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("board-employees-error")).textContent).toMatch(/Only this private board's owner/)
    expect(screen.getByTestId("board-employee-planner")).toBeTruthy()
  })
})

describe("what adding one gives", () => {
  it("is the calendar on a member's personal board alone, since the operator's is open to every employee", () => {
    expect(grantText("member", true)).toMatch(/work on your calendar/)
    expect(grantText("operator", true)).toMatch(/Every employee can already work on your calendar/)
    expect(grantText("member", false)).toMatch(/does not open your calendar/)
    expect(grantText("operator", false)).not.toMatch(/calendar/)
    for (const mode of ["operator", "member"] as const) {
      expect(grantText(mode, true)).toMatch(/never given a Todo/)
      expect(grantText(mode, false)).toMatch(/given them to work on/)
    }
  })
})

describe("the dialog of a personal board", () => {
  it("has its employees and no people, whose routes it never asks", async () => {
    show(<BoardShareDialog department="mine" mode="operator" people={false} employees personal open onClose={() => {}} />)
    expect(await screen.findByRole("heading", { name: "Employees on Personal" })).toBeTruthy()
    expect(await screen.findByTestId("board-employee-planner")).toBeTruthy()
    expect(screen.queryByLabelText("Email")).toBeNull()
    expect(api.getBoardRoster).not.toHaveBeenCalled()
  })
})
