import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SprintWire } from "@/lib/sprint-api"
import { NewTodoDialog } from "../new-todo-dialog"

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const createWorkItem = vi.fn()
const listSprints = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, createWorkItem: (...args: unknown[]) => createWorkItem(...args) } }
})
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: (...args: unknown[]) => listSprints(...args) } }
})

function sprint(id: string, name: string, status: SprintWire["status"]): SprintWire {
  return { id, name, status, goal: null, startsAt: null, endsAt: null, createdAt: "2026-07-01T00:00:00.000Z", startedAt: null, closedAt: null, open: 0, total: 0 }
}
const running = sprint("spr_aaaaaaaaaaaa", "Sprint 12", "active")
const planned = sprint("spr_bbbbbbbbbbbb", "Sprint 13", "planned")
const closed = sprint("spr_cccccccccccc", "Sprint 11", "closed")

function renderDialog(parentId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <NewTodoDialog onClose={vi.fn()} onCreated={vi.fn()} defaults={{ employees: [], departments: [], parentId }} />
    </QueryClientProvider>,
  )
}

async function submit(user: ReturnType<typeof userEvent.setup>, title = "A Todo") {
  await user.type(screen.getByTestId("todo-new-title"), title)
  await user.click(screen.getByTestId("todo-new-create"))
  await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
  return createWorkItem.mock.calls[0]![0] as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  createWorkItem.mockResolvedValue({ workItem: { id: "TSK-9" } })
  listSprints.mockResolvedValue({ sprints: [running, planned, closed] })
})

describe("NewTodoDialog sprint chip", () => {
  it("pre-selects the active sprint and sends it", async () => {
    const user = userEvent.setup()
    renderDialog()
    await waitFor(() => expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("Sprint 12"))
    const payload = await submit(user)
    expect(payload.sprint).toBe(running.id)
  })

  it("can be changed to another open sprint, and offers no closed one", async () => {
    const user = userEvent.setup()
    renderDialog()
    await waitFor(() => expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("Sprint 12"))
    await user.click(screen.getByTestId("todo-new-sprint-chip"))
    expect(screen.queryByTestId(`sprint-option-${closed.id}`)).toBeNull()
    await user.click(screen.getByTestId(`sprint-option-${planned.id}`))
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("Sprint 13")
    expect((await submit(user)).sprint).toBe(planned.id)
  })

  it("can be cleared, and then sends an explicit null rather than leaving the sprint out", async () => {
    const user = userEvent.setup()
    renderDialog()
    await waitFor(() => expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("Sprint 12"))
    await user.click(screen.getByTestId("todo-new-sprint-chip"))
    await user.click(screen.getByTestId("sprint-option-none"))
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("No sprint")
    const payload = await submit(user)
    expect(payload).toHaveProperty("sprint", null)
  })

  it("says nothing about the sprint when none is active and none was chosen, leaving the gateway's default", async () => {
    listSprints.mockResolvedValue({ sprints: [planned] })
    const user = userEvent.setup()
    renderDialog()
    await waitFor(() => expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("No sprint"))
    expect(await submit(user)).not.toHaveProperty("sprint")
  })

  it("keeps an explicit No sprint when the sprint list failed to load: it is sent as null, not dropped", async () => {
    listSprints.mockRejectedValue(new Error("unavailable"))
    const user = userEvent.setup()
    renderDialog()
    await waitFor(() => expect(listSprints).toHaveBeenCalled())
    // Unknown list: the chip does not claim "No sprint" for what is only the gateway's default.
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("Sprint")
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).not.toContain("No sprint")
    await user.click(screen.getByTestId("todo-new-sprint-chip"))
    await user.click(screen.getByTestId("sprint-option-none"))
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).toContain("No sprint")
    expect(await submit(user)).toHaveProperty("sprint", null)
  })

  it("leaves the sprint to the gateway while the list is still loading and nothing was picked", async () => {
    listSprints.mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    renderDialog()
    expect(screen.getByTestId("todo-new-sprint-chip").textContent).not.toContain("No sprint")
    expect(await submit(user)).not.toHaveProperty("sprint")
  })

  it("has no sprint chip under a parent, and sends no sprint", async () => {
    const user = userEvent.setup()
    renderDialog("TSK-1")
    await waitFor(() => expect(screen.getByTestId("todo-new-title")).toBeTruthy())
    expect(screen.queryByTestId("todo-new-sprint-chip")).toBeNull()
    expect(listSprints).not.toHaveBeenCalled()
    expect(await submit(user)).not.toHaveProperty("sprint")
  })
})
