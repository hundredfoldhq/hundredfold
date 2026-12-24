import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemberNewTodoDialog } from "@/components/member/member-new-todo-dialog"
import type { DepartmentRowWire } from "@/lib/department-api"
import { NewTodoDialog } from "../new-todo-dialog"
import "@/test/preload-dialogs"

/* The project a new Todo starts in: offered by its department, and sent as a ref in `department`. */

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const createWorkItem = vi.fn()
const listProjects = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, createWorkItem: (...args: unknown[]) => createWorkItem(...args), listProjects: () => listProjects() } }
})
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: async () => ({ sprints: [] }) } }
})

const row = (slug: string): DepartmentRowWire => ({ slug, prefix: slug.slice(0, 3).toUpperCase(), createdAt: "", todoCount: 0 })
const DEPARTMENTS = [row("platform"), row("growth")]
const project = (ref: string, name: string, archived = false) => {
  const [department, slug] = ref.split(":") as [string, string]
  return { id: `prj_${slug}`, ref, department, slug, name, description: null, archived }
}

function draw(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const form = (defaults: { department?: string; project?: string; parentId?: string } = {}) =>
  draw(<NewTodoDialog onClose={vi.fn()} onCreated={vi.fn()} defaults={{ employees: [], departments: DEPARTMENTS, ...defaults }} />)

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("todo-new-title"), "A Todo")
  await user.click(screen.getByTestId("todo-new-create"))
  await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
  return createWorkItem.mock.calls[0]![0] as Record<string, unknown>
}

const chip = () => screen.findByTestId("todo-new-project-chip")

beforeEach(() => {
  vi.clearAllMocks()
  createWorkItem.mockResolvedValue({ workItem: { id: "TSK-9" } })
  listProjects.mockResolvedValue({ projects: [project("platform:website", "Website"), project("platform:old", "Old", true), project("growth:launch", "Launch")] })
})
afterEach(cleanup)

describe("the New Todo form's project", () => {
  it("starts in the board's project and sends it as a ref in department", async () => {
    const user = userEvent.setup()
    form({ department: "platform", project: "platform:website" })
    await waitFor(async () => expect((await chip()).textContent).toContain("Website"))
    const payload = await submit(user)
    expect(payload.department).toBe("platform:website")
    expect(payload).not.toHaveProperty("project")
  })

  it("offers its department's projects without archived ones, and can be set or cleared", async () => {
    const user = userEvent.setup()
    form({ department: "platform" })
    await user.click(await chip())
    expect(screen.queryByTestId("project-option-platform:old")).toBeNull()
    expect(screen.queryByTestId("project-option-growth:launch")).toBeNull()
    await user.click(screen.getByTestId("project-option-platform:website"))
    expect((await chip()).textContent).toContain("Website")
    await user.click(await chip())
    await user.click(screen.getByTestId("project-option-none"))
    expect((await submit(user)).department).toBe("platform")
  })

  it("lets the project go when the department changes", async () => {
    const user = userEvent.setup()
    form({ department: "platform", project: "platform:website" })
    await chip()
    await user.click(screen.getByTestId("todo-new-department-chip"))
    await user.click(screen.getByTestId("department-option-growth"))
    expect((await chip()).textContent).not.toContain("Website")
    expect((await submit(user)).department).toBe("growth")
  })

  it("does not start in an archived project", async () => {
    const user = userEvent.setup()
    form({ department: "platform", project: "platform:old" })
    await waitFor(async () => expect((await chip()).textContent).not.toContain("Old"))
    expect((await submit(user)).department).toBe("platform")
  })

  it("asks nothing where there are no projects, and nothing of a sub-Todo", async () => {
    listProjects.mockResolvedValue({ projects: [] })
    form({ department: "platform" })
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    expect(screen.queryByTestId("todo-new-project-chip")).toBeNull()
    cleanup()
    listProjects.mockResolvedValue({ projects: [project("platform:website", "Website")] })
    form({ parentId: "TSK-1", department: "platform" })
    await waitFor(() => expect(listProjects).toHaveBeenCalled())
    expect(screen.queryByTestId("todo-new-project-chip")).toBeNull()
  })

  it("is offered to a board member too, starting from the project's board", async () => {
    const user = userEvent.setup()
    draw(<MemberNewTodoDialog department="platform" project="platform:website" onClose={vi.fn()} onCreated={vi.fn()} />)
    const select = await screen.findByTestId("member-new-todo-project")
    await waitFor(() => expect(select.textContent).toContain("Website"))
    await user.type(screen.getByLabelText("Title"), "A Todo")
    await user.click(screen.getByTestId("member-new-todo-create"))
    await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
    expect(createWorkItem.mock.calls[0]![0]).toMatchObject({ department: "platform:website" })
  })
})
