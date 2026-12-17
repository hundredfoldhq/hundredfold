import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ listOwnEmployees: vi.fn(), makeOwnEmployee: vi.fn(), changeOwnEmployee: vi.fn(), removeOwnEmployee: vi.fn() }))
vi.mock("@/lib/accounts-api", async (importActual) => ({ ...(await importActual<typeof import("@/lib/accounts-api")>()), accountsApi: api }))
// The picker of engines and models is the app's own and has its own tests; here it only says what was chosen.
vi.mock("@/components/chat/model-selector-row", () => ({
  ModelSelectorRow: ({ onChange }: { onChange: (next: { engine: string; model: string }) => void }) => (
    <button type="button" onClick={() => onChange({ engine: "codex", model: "gpt-mini" })}>Pick codex</button>
  ),
}))

import { AccountsError, type OwnEmployeeWire } from "@/lib/accounts-api"
import { modelText, OwnEmployees } from "../own-employees"

const own = (name: string, extra: Partial<OwnEmployeeWire> = {}): OwnEmployeeWire =>
  ({ name, displayName: name[0]!.toUpperCase() + name.slice(1), department: "mine", persona: `${name} keeps the notes.`, engine: "claude", model: null, ...extra })

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function show(queries = client()) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queries}><OwnEmployees /></QueryClientProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listOwnEmployees.mockResolvedValue([])
})

describe("your employees", () => {
  it("says there are none, and says what removing one does", async () => {
    show()
    expect(await screen.findByText("You have none yet.")).toBeTruthy()
    expect(screen.getByText(/Removing one keeps its chats and takes it off its Todos; one it is working on now has to stop first/)).toBeTruthy()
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
    api.listOwnEmployees.mockResolvedValue([own("ada")])
    fireEvent.click(add)
    await waitFor(() => expect(api.makeOwnEmployee).toHaveBeenCalledWith({ displayName: "Ada", persona: "Keeps my reading list", engine: "codex", model: "gpt-mini" }))
    expect((await screen.findByTestId("own-employee-ada")).textContent).toContain("Follows the default model")
    expect(screen.queryByTestId("own-employee-form")).toBeNull()
  })

  it("sends only what a change changed, and nothing when nothing did", async () => {
    api.listOwnEmployees.mockResolvedValue([own("ada")])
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

  it("tells the roster the Todos' pickers read when one is made or removed, and puts the focus back when a change is cancelled", async () => {
    const queries = client()
    const told = vi.spyOn(queries, "invalidateQueries")
    api.listOwnEmployees.mockResolvedValue([own("ada")])
    api.removeOwnEmployee.mockResolvedValue({ deleted: "ada" })
    show(queries)
    fireEvent.click(await screen.findByRole("button", { name: "Change Ada" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(document.activeElement).toBe(screen.getByTestId("own-employees"))
    fireEvent.click(screen.getByRole("button", { name: "Remove Ada" }))
    fireEvent.click(within(screen.getByRole("group", { name: /Remove Ada\?/ })).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(told).toHaveBeenCalledWith({ queryKey: ["org"] }))
  })

  it("removes one only once asked again, and says its chats stay and a Todo it holds does too", async () => {
    api.listOwnEmployees.mockResolvedValue([own("ada")])
    api.removeOwnEmployee.mockResolvedValue({ deleted: "ada" })
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Ada" }))
    expect(api.removeOwnEmployee).not.toHaveBeenCalled()
    expect(screen.getByText("Remove Ada? Its chats stay and it comes off its Todos. One it is working on now has to stop first.")).toBeTruthy()
    api.listOwnEmployees.mockResolvedValue([])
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

  it("says why one it is working on cannot be removed, in the gateway's words, and leaves it listed", async () => {
    api.listOwnEmployees.mockResolvedValue([own("ada")])
    api.removeOwnEmployee.mockRejectedValue(new AccountsError(409, "Ada is working on STU-3 now. Stop that chat or wait for it to finish, then remove it.", undefined, "employee_working"))
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Ada" }))
    fireEvent.click(within(screen.getByRole("group", { name: /Remove Ada\?/ })).getByRole("button", { name: "Remove" }))
    expect((await screen.findByRole("alert")).textContent).toContain("Ada is working on STU-3 now. Stop that chat or wait for it to finish")
    expect(screen.getByTestId("own-employee-ada")).toBeTruthy()
  })

  it("labels one whose file was changed outside the app, with what the file says", async () => {
    api.listOwnEmployees.mockResolvedValue([own("ada", { changedOutside: true, file: { persona: "Now does other things", engine: "codex", model: "gpt-mini" } })])
    show()
    const row = await screen.findByTestId("own-employee-ada")
    expect(within(row).getByText("Changed outside the app")).toBeTruthy()
    expect(within(row).getByText("Now does other things")).toBeTruthy()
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
