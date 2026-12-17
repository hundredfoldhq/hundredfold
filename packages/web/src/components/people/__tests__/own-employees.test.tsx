import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ listOwnEmployees: vi.fn(), makeOwnEmployee: vi.fn(), changeOwnEmployee: vi.fn(), removeOwnEmployee: vi.fn() }))
vi.mock("@/lib/accounts-api", async (importActual) => ({ ...(await importActual<typeof import("@/lib/accounts-api")>()), accountsApi: api }))
// The picker of engines and models is the app's own and has its own tests; here it only says what was chosen.
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [{ name: "illustrator", displayName: "Illustrator" }] } }) }))
vi.mock("@/components/chat/model-selector-row", () => ({
  ModelSelectorRow: ({ onChange }: { onChange: (next: { engine: string; model: string }) => void }) => (
    <button type="button" onClick={() => onChange({ engine: "codex", model: "gpt-mini" })}>Pick codex</button>
  ),
}))

import { AccountsError, type OwnEmployeeWire } from "@/lib/accounts-api"
import { modelText, OwnEmployees } from "../own-employees"

const own = (name: string, extra: Partial<OwnEmployeeWire> = {}): OwnEmployeeWire =>
  ({ name, displayName: name[0]!.toUpperCase() + name.slice(1), department: "mine", persona: `${name} keeps the notes.`, engine: "claude", model: null, ...extra })

function show() {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OwnEmployees /></QueryClientProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listOwnEmployees.mockResolvedValue({ employees: [], lent: [] })
})

describe("your employees", () => {
  it("says there are none, and says what removing one does", async () => {
    show()
    expect(await screen.findByText("You have none yet.")).toBeTruthy()
    expect(screen.getByText(/Removing one keeps its chats; a Todo it holds stays as it is/)).toBeTruthy()
  })

  it("adds one from a name, what it does and an engine and model", async () => {
    api.makeOwnEmployee.mockResolvedValue(own("ada"))
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Add an employee" }))
    const add = screen.getByRole("button", { name: "Add" }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ada" } })
    fireEvent.change(screen.getByLabelText("What it does"), { target: { value: "Keeps my reading list" } })
    fireEvent.click(screen.getByRole("button", { name: "Pick codex" }))
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada")], lent: [] })
    fireEvent.click(add)
    await waitFor(() => expect(api.makeOwnEmployee).toHaveBeenCalledWith({ displayName: "Ada", persona: "Keeps my reading list", engine: "codex", model: "gpt-mini" }))
    expect((await screen.findByTestId("own-employee-ada")).textContent).toContain("Follows the default model")
    expect(screen.queryByTestId("own-employee-form")).toBeNull()
  })

  it("sends only what a change changed, and nothing when nothing did", async () => {
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada")], lent: [] })
    api.changeOwnEmployee.mockResolvedValue(own("ada", { displayName: "Ada L" }))
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Change Ada" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(api.changeOwnEmployee).not.toHaveBeenCalled()
    expect(screen.queryByTestId("own-employee-form")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Change Ada" }))
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ada L" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(api.changeOwnEmployee).toHaveBeenCalledWith("ada", { displayName: "Ada L" }))
  })

  it("removes one only once asked again, and says its chats stay and a Todo it holds does too", async () => {
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada")], lent: [] })
    api.removeOwnEmployee.mockResolvedValue({ deleted: "ada" })
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Ada" }))
    expect(api.removeOwnEmployee).not.toHaveBeenCalled()
    expect(screen.getByText("Remove Ada? Its chats stay, and a Todo it holds stays as it is.")).toBeTruthy()
    api.listOwnEmployees.mockResolvedValue({ employees: [], lent: [] })
    fireEvent.click(within(screen.getByRole("group", { name: /Remove Ada\?/ })).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(api.removeOwnEmployee).toHaveBeenCalledWith("ada"))
    expect(await screen.findByText("You have none yet.")).toBeTruthy()
  })

  it("says why there is no form while several owners share the operator, and links to the setting", async () => {
    api.listOwnEmployees.mockRejectedValue(new AccountsError(409, "Several owner accounts", undefined, "operator_account_unset"))
    show()
    const note = await screen.findByTestId("own-employees-not-yet")
    expect(within(note).getByRole("link", { name: /Settings → Calendar/ }).getAttribute("href")).toBe("/settings/calendar")
    expect(screen.queryByRole("button", { name: "Add an employee" })).toBeNull()
  })

  it("keeps the form and says why when adding is refused", async () => {
    api.makeOwnEmployee.mockRejectedValue(new AccountsError(400, "engine is not available"))
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Add an employee" }))
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ada" } })
    fireEvent.change(screen.getByLabelText("What it does"), { target: { value: "Keeps notes" } })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("own-employee-error")).textContent).toBe("engine is not available")
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ada")
  })

  it("labels one whose file was changed outside the app, with what the file says", async () => {
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada", { changedOutside: true, file: { persona: "Now does other things", engine: "codex", model: "gpt-mini" } })], lent: [] })
    show()
    const row = await screen.findByTestId("own-employee-ada")
    expect(within(row).getByText("Changed outside the app")).toBeTruthy()
    expect(within(row).getByText("Now does other things")).toBeTruthy()
  })
})

describe("added before", () => {
  it("lists those lent to the board before, and takes one off by the same route, once asked again", async () => {
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada")], lent: ["illustrator"] })
    api.removeOwnEmployee.mockResolvedValue({ deleted: "illustrator", lent: true })
    show()
    const section = await screen.findByTestId("added-before")
    expect(within(section).getByText("Illustrator")).toBeTruthy()
    fireEvent.click(within(section).getByRole("button", { name: "Remove Illustrator" }))
    expect(api.removeOwnEmployee).not.toHaveBeenCalled()
    api.listOwnEmployees.mockResolvedValue({ employees: [own("ada")], lent: [] })
    fireEvent.click(within(section).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(api.removeOwnEmployee).toHaveBeenCalledWith("illustrator"))
    await waitFor(() => expect(screen.queryByTestId("added-before")).toBeNull())
  })

  it("is not there when nothing was lent", async () => {
    show()
    await screen.findByText("You have none yet.")
    expect(screen.queryByTestId("added-before")).toBeNull()
  })
})

describe("the model line", () => {
  it("is the model its file names, or that it follows the default, and never an alias", () => {
    expect(modelText({ model: "gpt-mini" })).toBe("gpt-mini")
    expect(modelText({ model: null })).toBe("Follows the default model")
    expect(modelText({ model: null, runModel: "gpt-default" })).toBe("Follows the default model (gpt-default)")
    expect(modelText({ model: null, runModel: null })).toBe("Follows the default model")
  })
})
