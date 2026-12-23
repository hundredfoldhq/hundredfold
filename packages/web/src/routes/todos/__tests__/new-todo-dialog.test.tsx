import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Employee } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { NewTodoDialog } from "../new-todo-dialog"

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))

const createWorkItem = vi.fn()
const assignWorkItem = vi.fn()
const listLabels = vi.fn()
const createLabel = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      createWorkItem: (...args: unknown[]) => createWorkItem(...args),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
      listLabels: (...args: unknown[]) => listLabels(...args),
      createLabel: (...args: unknown[]) => createLabel(...args),
    },
  }
})

const employees: Employee[] = [
  { name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" },
]
const departments = [
  { slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 },
  { slug: "operations", prefix: "OPS", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 3 },
]

function renderDialog(overrides: { onCreated?: () => void; departments?: DepartmentRowWire[]; department?: string; parentId?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onCreated = vi.fn(overrides.onCreated)
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <NewTodoDialog
        onClose={vi.fn()}
        onCreated={onCreated}
        defaults={{ employees, departments: overrides.departments ?? departments, department: overrides.department ?? "platform", parentId: overrides.parentId }}
      />
    </QueryClientProvider>,
  )
  return { onCreated, unmount }
}

// The platform tests spy on navigator.platform; put it back so a later test never inherits a pinned platform.
afterEach(() => {
  vi.restoreAllMocks()
})

beforeEach(() => {
  vi.clearAllMocks()
  createWorkItem.mockResolvedValue({ workItem: { id: "TSK-9" } })
  assignWorkItem.mockResolvedValue({ workItem: { id: "TSK-9" } })
  listLabels.mockResolvedValue({ labels: [
    { id: "lab_1", name: "release", color: "#5B9BD5", department: null, createdAt: "2026-07-01T00:00:00.000Z" },
  ] })
})

describe("NewTodoDialog", () => {
  it("names the department chip by its display name, falling back to the slug as words", () => {
    const named = departments.map((d) => (d.slug === "platform" ? { ...d, displayName: "Platform engineering" } : d))
    const first = renderDialog({ departments: named })
    expect(screen.getByTestId("todo-new-department-chip").textContent).toContain("Platform engineering")
    first.unmount()
    renderDialog({ departments: [{ ...departments[0]!, slug: "platform-team" }], department: "platform-team" })
    expect(screen.getByTestId("todo-new-department-chip").textContent).toContain("Platform Team")
  })

  it("gives every property chip at least a 34px tap target", () => {
    renderDialog()

    for (const chip of screen.getAllByTestId(/^todo-new-.*-chip$/)) {
      expect(chip.classList.contains("min-h-9")).toBe(true)
    }
  })

  it("creates once with the rich payload, then assigns through the legal edge", async () => {
    const user = userEvent.setup()
    const { onCreated } = renderDialog()

    await user.type(screen.getByTestId("todo-new-title"), "Ship the ledger")
    await user.type(screen.getByTestId("todo-new-description"), "Keep the board intact.")

    await user.click(screen.getByTestId("todo-new-department-chip"))
    await user.click(screen.getByTestId("department-option-operations"))
    await user.click(screen.getByTestId("todo-new-priority-chip"))
    await user.click(screen.getByTestId("priority-option-3"))
    await user.click(screen.getByTestId("todo-new-due-chip"))
    await user.click(screen.getByTestId("due-day-12"))
    await user.click(screen.getByTestId("todo-new-labels-chip"))
    await user.click(await screen.findByTestId("label-option-lab_1"))
    await user.click(screen.getByTestId("todo-new-parent-chip"))
    await user.type(screen.getByTestId("todo-new-parent"), "OPS-2")
    expect(screen.queryByTestId("todo-new-acceptance-chip")).toBeNull()
    await user.click(screen.getByTestId("todo-new-assignee-chip"))
    await user.click(screen.getByTestId("assignee-option-mason"))
    await user.click(screen.getByTestId("todo-new-create"))

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(createWorkItem).toHaveBeenCalledTimes(1)
    expect(createWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      title: "Ship the ledger",
      body: "Keep the board intact.",
      department: "operations",
      priority: 3,
      dueAt: expect.stringMatching(/^\d{4}-\d{2}-12$/),
      parentId: "OPS-2",
      labels: ["lab_1"],
    }))
    expect(createWorkItem.mock.calls[0][0]).not.toHaveProperty("acceptance")
    expect(assignWorkItem).toHaveBeenCalledWith("TSK-9", "mason")
    expect(createWorkItem.mock.invocationCallOrder[0]).toBeLessThan(assignWorkItem.mock.invocationCallOrder[0])
    // Thirteen keyboard-and-pointer round trips through userEvent's real timers.
    // The default 5s budget is enough on an idle machine and not on a loaded
    // one, and a timeout here leaves in-flight typing to land in the next test.
  }, 20000)

  it("creates more, clears the form and returns focus to the title", async () => {
    const user = userEvent.setup()
    const { onCreated } = renderDialog()
    const title = screen.getByTestId("todo-new-title")
    await user.type(title, "First task")
    await user.click(screen.getByTestId("todo-new-create-more"))

    await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
    expect(onCreated).not.toHaveBeenCalled()
    expect((title as HTMLInputElement).value).toBe("")
    await waitFor(() => expect(document.activeElement).toBe(title))
    expect(screen.getByRole("dialog", { name: "New todo" })).not.toBeNull()
  })

  /** The dialog with a label's creation in flight, as Enter in the picker leaves it, and the two ways it can end. */
  async function withLabelInFlight() {
    const user = userEvent.setup()
    let resolve!: (value: unknown) => void
    let reject!: (error: Error) => void
    createLabel.mockImplementation(() => new Promise((ok, no) => { resolve = ok; reject = no }))
    renderDialog()
    await user.type(screen.getByTestId("todo-new-title"), "Ship it")
    await user.click(screen.getByTestId("todo-new-labels-chip"))
    await screen.findByTestId("label-option-lab_1")
    await user.type(screen.getByTestId("label-search"), "urgent{Enter}")
    await waitFor(() => expect(createLabel).toHaveBeenCalledTimes(1))
    return { user, reject, resolve: () => resolve({ label: { id: "lab_2", name: "urgent", color: null, department: null, createdAt: "" } }) }
  }

  it("sends a Todo submitted while its label is being created with that label", async () => {
    const { user, resolve } = await withLabelInFlight()
    await user.click(screen.getByTestId("todo-new-create"))
    expect(createWorkItem).not.toHaveBeenCalled()
    resolve()
    await waitFor(() => expect(createWorkItem).toHaveBeenCalledWith(expect.objectContaining({ title: "Ship it", labels: ["lab_2"] })))
  })

  it("does not make the Todo when that label is refused, and keeps the draft", async () => {
    const { user, reject } = await withLabelInFlight()
    await user.click(screen.getByTestId("todo-new-create"))
    reject(new Error("offline"))
    expect(await screen.findByText(/label couldn't be created/)).toBeTruthy()
    expect(createWorkItem).not.toHaveBeenCalled()
    expect(screen.getByTestId<HTMLInputElement>("todo-new-title").value).toBe("Ship it")
  })

  it("does not put a label that arrives after Create more on the next draft", async () => {
    let made!: (value: unknown) => void
    createWorkItem.mockImplementation(() => new Promise((ok) => { made = ok }))
    const user = userEvent.setup()
    let resolve!: (value: unknown) => void
    createLabel.mockImplementation(() => new Promise((ok) => { resolve = ok }))
    renderDialog()
    await user.type(screen.getByTestId("todo-new-title"), "First")
    await user.click(screen.getByTestId("todo-new-labels-chip"))
    await screen.findByTestId("label-option-lab_1")
    await user.click(screen.getByTestId("todo-new-create-more"))
    await waitFor(() => expect(createWorkItem).toHaveBeenCalledTimes(1))
    await user.click(screen.getByTestId("todo-new-labels-chip"))
    if (!screen.queryByTestId("label-search")) await user.click(screen.getByTestId("todo-new-labels-chip"))
    await user.type(await screen.findByTestId("label-search"), "late{Enter}")
    made({ workItem: { id: "TSK-9" } })
    await waitFor(() => expect(screen.getByTestId<HTMLInputElement>("todo-new-title").value).toBe(""))
    resolve({ label: { id: "lab_3", name: "late", color: null, department: null, createdAt: "" } })
    await new Promise((done) => setTimeout(done, 50))
    expect(screen.getByTestId("todo-new-labels-chip").textContent).toBe("Labels")
  })

  it("does not pre-select a legacy board's department the gateway no longer accepts (JIN-1)", async () => {
    const user = userEvent.setup()
    const { onCreated } = renderDialog({ departments: departments.map((d) => ({ ...d, selectable: d.slug !== "platform" })) })
    expect(screen.getByTestId("todo-new-department-chip").textContent).toContain("Department")
    await user.type(screen.getByTestId("todo-new-title"), "From a legacy board")
    await user.click(screen.getByTestId("todo-new-create"))

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(createWorkItem.mock.calls[0][0]).not.toHaveProperty("department")
  })

  it("does not offer a Department chip for a Todo filed under a seeded parent", async () => {
    const user = userEvent.setup()
    const { onCreated } = renderDialog({ parentId: "TSK-1" })
    // The sub-board's "+ New": the Todo lives under the root, so its board is the parent's, not a choice.
    expect(screen.queryByTestId("todo-new-department-chip")).toBeNull()
    await user.type(screen.getByTestId("todo-new-title"), "Pick the column types")
    await user.click(screen.getByTestId("todo-new-create"))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(createWorkItem).toHaveBeenCalledWith({ title: "Pick the column types", parentId: "TSK-1" })
  })

  it("uses command-enter to create and close on a Mac", async () => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel")
    const user = userEvent.setup()
    const { onCreated } = renderDialog()
    const title = screen.getByTestId("todo-new-title")
    await user.type(title, "Keyboard task")
    await user.keyboard("{Meta>}{Enter}{/Meta}")
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
  })

  it.each([
    ["MacIntel", "⇧⌘↵"],
    ["Win32", "Ctrl+Shift+Enter"],
    ["Linux x86_64", "Ctrl+Shift+Enter"],
  ])("shows the create-more hint for %s as %s", (nav, hint) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(nav)
    renderDialog()
    expect(screen.getByTestId("todo-new-create-more-hint").textContent).toBe(hint)
  })

  it.each([
    ["Win32", "{Control>}{Enter}{/Control}", "{Meta>}{Enter}{/Meta}"],
    ["Linux x86_64", "{Control>}{Enter}{/Control}", "{Meta>}{Enter}{/Meta}"],
    ["MacIntel", "{Meta>}{Enter}{/Meta}", "{Control>}{Enter}{/Control}"],
  ])("on %s the shown modifier submits and the other one does not", async (nav, shown, other) => {
    vi.spyOn(window.navigator, "platform", "get").mockReturnValue(nav)
    const user = userEvent.setup()
    const { onCreated } = renderDialog()
    await user.type(screen.getByTestId("todo-new-title"), "Keyboard task")
    await user.keyboard(other)
    expect(createWorkItem).not.toHaveBeenCalled()
    await user.keyboard(shown)
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(createWorkItem).toHaveBeenCalledTimes(1)
  })
})
