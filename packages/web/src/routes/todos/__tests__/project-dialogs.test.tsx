import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { NewProjectDialog, ProjectDialog } from "../projects/project-dialog"

/* Making, renaming and archiving a project: what is sent, what is asked first and what a refusal says. */

let principal: unknown = null
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, principal } }) }))

const createProject = vi.fn()
const updateProject = vi.fn()
const archiveProject = vi.fn()
const unarchiveProject = vi.fn()

const project = (ref: string, name: string, extra: object = {}) => {
  const [department, slug] = ref.split(":") as [string, string]
  return { id: `prj_${slug}`, ref, department, slug, name, description: null as string | null, archived: false, ...extra }
}
const PROJECTS = [project("platform:website", "Website", { description: "The public site." }), project("platform:billing", "Billing", { archived: true })]
/** What the gateway lists: a test that makes a project adds it. */
let listed = [...PROJECTS]
/** Holds the departments' next read, so a dialog's refresh after a create stays unfinished. */
let departmentsHeld: Promise<void> | null = null

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    listProjects: async () => ({ projects: [...listed] }),
    createProject: (...args: unknown[]) => createProject(...args),
    updateProject: (...args: unknown[]) => updateProject(...args),
    archiveProject: (...args: unknown[]) => archiveProject(...args),
    unarchiveProject: (...args: unknown[]) => unarchiveProject(...args),
    getDepartments: async () => {
      await departmentsHeld
      return { departments: [
        { slug: "platform", prefix: "PLT", createdAt: "", todoCount: 3 },
        { slug: "secret", prefix: "SEC", createdAt: "", todoCount: 0, private: true, owned: false },
        { slug: "growth", prefix: "GRO", createdAt: "", todoCount: 1 },
      ] }
    },
  },
}))

let client: QueryClient
function draw(ui: React.ReactNode) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}
const name = () => screen.getByLabelText("Name") as HTMLInputElement
const submit = () => screen.getByTestId("project-submit") as HTMLButtonElement

beforeEach(() => {
  principal = null
  listed = [...PROJECTS]
  departmentsHeld = null
  vi.clearAllMocks()
  createProject.mockResolvedValue(project("platform:billing-2", "Invoices"))
  updateProject.mockResolvedValue(PROJECTS[0])
  archiveProject.mockResolvedValue({ ...PROJECTS[0], archived: true })
  unarchiveProject.mockResolvedValue(PROJECTS[1])
})

describe("New project", () => {
  it("makes one in the department it was opened for, and hands it back", async () => {
    const made = vi.fn()
    const closed = vi.fn()
    const user = userEvent.setup()
    draw(<NewProjectDialog department="growth" onClose={closed} onMade={made} />)
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Growth"))
    await user.type(name(), "  Launch  ")
    await user.type(screen.getByLabelText(/Description/), "The spring launch.")
    await user.click(submit())
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("growth", { name: "Launch", description: "The spring launch." }))
    await waitFor(() => expect(made).toHaveBeenCalled())
    expect(closed).toHaveBeenCalled()
  })

  it("lists only the departments the reader manages", async () => {
    const user = userEvent.setup()
    draw(<NewProjectDialog onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Platform"))
    await user.click(screen.getByRole("combobox", { name: "Department" }))
    expect(await screen.findByRole("option", { name: /Platform/ })).toBeTruthy()
    expect(screen.queryByRole("option", { name: /Secret/ })).toBeNull()
  })

  it("does not send a name the department already has, archived or not", async () => {
    const user = userEvent.setup()
    draw(<NewProjectDialog department="platform" onClose={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId("project-name-hint").textContent).toContain("Platform"))
    await user.type(name(), "billing")
    await waitFor(() => expect(screen.getByTestId("project-name-hint").textContent).toContain("already"))
    expect(submit().disabled).toBe(true)
  })

  it("does not call the name it is making taken once the list has it", async () => {
    let answer = () => {}
    createProject.mockImplementation(async () => {
      const made = project("platform:invoices", "Invoices")
      listed.push(made)
      return made
    })
    const user = userEvent.setup()
    draw(<NewProjectDialog department="platform" onClose={vi.fn()} onMade={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Platform"))
    departmentsHeld = new Promise<void>((resolve) => { answer = resolve })
    await user.type(name(), "Invoices")
    await user.click(submit())
    await waitFor(() => expect(client.getQueryData<{ id: string }[]>(["projects"])?.some((row) => row.id === "prj_invoices")).toBe(true))
    expect(screen.getByTestId("project-name-hint").textContent).not.toContain("already")
    answer()
  })

  it("says the gateway's refusal and stays open", async () => {
    createProject.mockRejectedValue(new ApiError(409, "platform already has a project named \"Invoices\"", "project_name_taken"))
    const closed = vi.fn()
    const user = userEvent.setup()
    draw(<NewProjectDialog department="platform" onClose={closed} />)
    await waitFor(() => expect(screen.getByTestId("project-department").textContent).toContain("Platform"))
    await user.type(name(), "Invoices")
    await user.click(submit())
    expect((await screen.findByRole("alert")).textContent).toContain("already has a project")
    expect(closed).not.toHaveBeenCalled()
  })
})

describe("a project's settings", () => {
  it("renames and describes it", async () => {
    const user = userEvent.setup()
    draw(<ProjectDialog project={PROJECTS[0]!} stage="edit" onClose={vi.fn()} />)
    expect(name().value).toBe("Website")
    await user.clear(name())
    await user.type(name(), "Site")
    await user.clear(screen.getByLabelText(/Description/))
    await user.click(submit())
    await waitFor(() => expect(updateProject).toHaveBeenCalledWith("prj_website", { name: "Site", description: null }))
  })

  it("archives at once when nothing is open", async () => {
    const closed = vi.fn()
    draw(<ProjectDialog project={PROJECTS[0]!} stage="archive" onClose={closed} />)
    fireEvent.click(submit())
    await waitFor(() => expect(archiveProject).toHaveBeenCalledWith("prj_website", false))
    await waitFor(() => expect(closed).toHaveBeenCalled())
  })

  it("asks first with the gateway's count, then confirms", async () => {
    archiveProject.mockRejectedValueOnce(Object.assign(new ApiError(409, "still has open Todos", "project_has_open_todos"), { openTodos: 3 }))
    draw(<ProjectDialog project={PROJECTS[0]!} stage="archive" onClose={vi.fn()} />)
    fireEvent.click(submit())
    expect((await screen.findByTestId("project-archive-confirm")).textContent).toContain("3 open Todos")
    expect(submit().textContent).toBe("Archive anyway")
    fireEvent.click(submit())
    await waitFor(() => expect(archiveProject).toHaveBeenLastCalledWith("prj_website", true))
  })

  it("un-archives", async () => {
    draw(<ProjectDialog project={PROJECTS[1]!} stage="unarchive" onClose={vi.fn()} />)
    fireEvent.click(submit())
    await waitFor(() => expect(unarchiveProject).toHaveBeenCalledWith("prj_billing"))
  })
})
