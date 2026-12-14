import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import type { Employee } from "@/lib/api"

// ModelSelectorRow has its own tests + needs the model registry; stub it here so
// this test focuses on the editor's own behavior (validation, diffing, save).
vi.mock("@/components/chat/model-selector-row", () => ({
  ModelSelectorRow: ({ value, onChange }: {
    value: { engine: string; model?: string; effortLevel?: string }
    onChange: (next: { engine: string; model?: string; effortLevel?: string }) => void
  }) => (
    <button
      type="button"
      data-testid="model-selector"
      onClick={() => onChange({ ...value, model: "gpt-5.5", effortLevel: "medium" })}
    >
      Change runtime
    </button>
  ),
}))

// The fallback chain field reads the registry and the chains API; its own tests cover it.
// The stub drives the editor's side of it: what it patches.
vi.mock("./employee-fallback-field", async (importActual) => ({
  ...(await importActual<typeof import("./employee-fallback-field")>()),
  EmployeeFallbackRow: ({ onChange, onBlockedChange }: { onChange: (next: { engine: string }[] | null) => void; onBlockedChange: (blocked: boolean) => void }) => (
    <>
      <button type="button" onClick={() => onBlockedChange(true)}>Chain has a problem</button>
      <button type="button" onClick={() => onChange([{ engine: "codex" }])}>Set custom chain</button>
      <button type="button" onClick={() => onChange(null)}>Inherit chain</button>
    </>
  ),
}))

const updateEmployee = vi.fn()
const getOrg = vi.fn()
vi.mock("@/lib/api", () => ({
  api: {
    updateEmployee: (...a: unknown[]) => updateEmployee(...a),
    getOrg: (...a: unknown[]) => getOrg(...a),
  },
}))

import { EmployeeEditor } from "./employee-editor"

const EMP: Employee = {
  name: "content-writer",
  displayName: "Content Writer",
  department: "content",
  rank: "employee",
  engine: "claude",
  model: "sonnet",
  persona: "You write blog posts.",
}

const saveBtn = () => screen.getByRole("button", { name: /^(Save|Saving)/ }) as HTMLButtonElement

beforeEach(() => {
  updateEmployee.mockReset()
  getOrg.mockReset()
  getOrg.mockResolvedValue({ departments: ["content"], employees: [{ name: "content-lead" }] })
})

describe("EmployeeEditor", () => {
  it("names each field by its label", () => {
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    expect((screen.getByRole("textbox", { name: "Display name" }) as HTMLInputElement).value).toBe("Content Writer")
    expect((screen.getByRole("textbox", { name: "Persona / instructions" }) as HTMLTextAreaElement).value).toBe("You write blog posts.")
    expect(screen.getByRole("textbox", { name: "CLI flags" })).toBeTruthy()
    expect(screen.getByRole("switch", { name: "Always notify" })).toBeTruthy()
  })

  it("disables Save when pristine and when persona is emptied", () => {
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    expect(saveBtn().disabled).toBe(true) // pristine

    const persona = screen.getByDisplayValue("You write blog posts.")
    fireEvent.change(persona, { target: { value: "   " } })
    expect(saveBtn().disabled).toBe(true)
    expect(screen.getByText("Persona cannot be empty.")).toBeTruthy()
  })

  it("sends only the changed fields and calls onSaved on success", async () => {
    const onSaved = vi.fn()
    updateEmployee.mockResolvedValue({ status: "ok", employee: { ...EMP, persona: "New persona." } })
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={onSaved} />)

    fireEvent.change(screen.getByDisplayValue("You write blog posts."), { target: { value: "New persona." } })
    expect(saveBtn().disabled).toBe(false)
    fireEvent.click(saveBtn())

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledTimes(1))
    expect(updateEmployee).toHaveBeenCalledWith("content-writer", { persona: "New persona." })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ ...EMP, persona: "New persona." }))
  })

  it("patches a custom chain as a list of links", async () => {
    updateEmployee.mockResolvedValue({ status: "ok", employee: EMP })
    const own = { ...EMP, fallback: [{ engine: "grok" }] } as Employee
    render(<EmployeeEditor employee={own} onCancel={() => {}} onSaved={() => {}} />)
    expect(saveBtn().disabled).toBe(true) // the chain it holds is not a change

    fireEvent.click(screen.getByRole("button", { name: "Set custom chain" }))
    fireEvent.click(saveBtn())

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("content-writer", { fallback: [{ engine: "codex" }] }))
  })

  it("patches null to go back to the default", async () => {
    updateEmployee.mockResolvedValue({ status: "ok", employee: EMP })
    const own = { ...EMP, fallback: [{ engine: "grok" }] } as Employee
    render(<EmployeeEditor employee={own} onCancel={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole("button", { name: "Inherit chain" }))
    fireEvent.click(saveBtn())

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("content-writer", { fallback: null }))
  })

  it("holds Save while the chain has a problem, as Settings holds its save", () => {
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByRole("button", { name: "Set custom chain" }))
    expect(saveBtn().disabled).toBe(false)

    fireEvent.click(screen.getByRole("button", { name: "Chain has a problem" }))

    expect(saveBtn().disabled).toBe(true)
  })

  it("asks for the chains again after a save, so the detail shows what the gateway now says", async () => {
    const { queryClient } = await import("@/lib/query-client")
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    updateEmployee.mockResolvedValue({ status: "ok", employee: EMP })
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole("button", { name: "Set custom chain" }))
    fireEvent.click(saveBtn())

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["fallback-chains"] }))
  })

  it("sends no fallback when the employee inherits and still does", () => {
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByRole("button", { name: "Inherit chain" }))
    expect(saveBtn().disabled).toBe(true)
  })

  it("keeps the form open and shows the error on a failed save", async () => {
    const onSaved = vi.fn()
    updateEmployee.mockRejectedValue(new Error("rank must be one of ..."))
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={onSaved} />)

    fireEvent.change(screen.getByDisplayValue("You write blog posts."), { target: { value: "Changed." } })
    fireEvent.click(saveBtn())

    await waitFor(() => expect(screen.getByText("rank must be one of ...")).toBeTruthy())
    expect(onSaved).not.toHaveBeenCalled()
    expect(saveBtn()).toBeTruthy() // still open
  })

  it("Cancel calls onCancel", () => {
    const onCancel = vi.fn()
    render(<EmployeeEditor employee={EMP} onCancel={onCancel} onSaved={() => {}} />)
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(onCancel).toHaveBeenCalled()
  })

  it("locks system identity fields while keeping runtime knobs editable", async () => {
    const systemEmployee: Employee = {
      ...EMP,
      name: "todo-dispatcher",
      displayName: "Todo Dispatcher",
      department: "system",
      rank: "senior",
      engine: "codex",
      model: "gpt-5.6-sol",
      effortLevel: "high",
      persona: "Choose the best employee and hand the Todo off.",
      cliFlags: ["--system-flag"],
      reportsTo: "operations-lead",
      system: true,
    }
    updateEmployee.mockResolvedValue({
      status: "ok",
      employee: { ...systemEmployee, model: "gpt-5.5", effortLevel: "medium" },
    })

    render(<EmployeeEditor employee={systemEmployee} onCancel={() => {}} onSaved={() => {}} />)

    expect(screen.getByText("System")).toBeTruthy()
    expect(screen.getByTestId("system-readonly-rank").textContent).toBe("Senior")
    expect(screen.getByTestId("system-readonly-department").textContent).toBe("system")
    expect(screen.getByTestId("system-readonly-persona").textContent).toContain("Choose the best employee")
    expect(screen.queryByDisplayValue("Choose the best employee and hand the Todo off.")).toBeNull()
    expect(screen.queryByDisplayValue("--system-flag")).toBeNull()

    fireEvent.click(screen.getByTestId("model-selector"))
    fireEvent.click(saveBtn())

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("todo-dispatcher", {
      model: "gpt-5.5",
      effortLevel: "medium",
    }))
  })
})

describe("EmployeeEditor department scope", () => {
  // Radix Select measures and captures the pointer; jsdom implements neither.
  beforeEach(() => {
    Element.prototype.hasPointerCapture ??= () => false
    Element.prototype.releasePointerCapture ??= () => {}
    Element.prototype.scrollIntoView ??= () => {}
  })

  beforeEach(() => {
    getOrg.mockResolvedValue({
      departments: ["content", "design", "studio", "vault"],
      departmentScopes: { content: "open", studio: "scoped", vault: "dedicated" },
      employees: [],
    })
  })

  async function departmentOptions() {
    const trigger = await screen.findByRole("combobox", { name: "Department" })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" })
    const options = await screen.findAllByRole("option")
    return options.map((option) => ({
      label: option.textContent,
      disabled: option.getAttribute("aria-disabled") === "true",
    }))
  }

  it("offers open departments and shows scoped and dedicated ones disabled, with the reason", async () => {
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    await waitFor(() => expect(screen.getByTestId("department-file-move-hint")).toBeTruthy())

    expect(await departmentOptions()).toEqual([
      { label: "None", disabled: false },
      { label: "content", disabled: false },
      { label: "design", disabled: false },
      { label: "studio · scoped", disabled: true },
      { label: "vault · dedicated", disabled: true },
    ])
    expect(screen.getByTestId("department-file-move-hint").textContent)
      .toBe("Scope follows the file location under org/<slug>; move the YAML by hand.")
  })

  it("moves an employee between open departments as before", async () => {
    updateEmployee.mockResolvedValue({ status: "ok", employee: { ...EMP, department: "design" } })
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
    await waitFor(() => expect(screen.getByTestId("department-file-move-hint")).toBeTruthy())

    await departmentOptions()
    fireEvent.click(screen.getByRole("option", { name: "design" }))
    fireEvent.click(saveBtn())

    await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("content-writer", { department: "design" }))
  })

  it("makes the department read-only for a member of a scoped department", async () => {
    render(<EmployeeEditor employee={{ ...EMP, department: "studio" }} onCancel={() => {}} onSaved={() => {}} />)

    await waitFor(() => expect(screen.getByTestId("confined-readonly-department").textContent).toBe("studio"))
    expect(screen.queryByRole("combobox", { name: "Department" })).toBeNull()
    expect(screen.getByTestId("department-file-move-hint").textContent)
      .toBe("Scope follows the file location under org/studio; move the YAML by hand.")
  })

  it("makes the department read-only for a member of a dedicated department", async () => {
    render(<EmployeeEditor employee={{ ...EMP, department: "vault" }} onCancel={() => {}} onSaved={() => {}} />)

    await waitFor(() => expect(screen.getByTestId("confined-readonly-department").textContent).toBe("vault"))
    expect(screen.getByTestId("department-file-move-hint").textContent)
      .toBe("Scope follows the file location under org/vault; move the YAML by hand.")
  })

  it("keeps the department read-only until the org has loaded", async () => {
    let resolveOrg: (org: unknown) => void = () => {}
    getOrg.mockReturnValue(new Promise((resolve) => { resolveOrg = resolve }))
    render(<EmployeeEditor employee={{ ...EMP, department: "studio" }} onCancel={() => {}} onSaved={() => {}} />)

    expect(screen.getByTestId("pending-readonly-department").textContent).toBe("studio")
    expect(screen.queryByRole("combobox", { name: "Department" })).toBeNull()

    resolveOrg({ departments: ["content", "studio"], departmentScopes: { content: "open", studio: "scoped" }, employees: [] })
    await waitFor(() => expect(screen.getByTestId("confined-readonly-department").textContent).toBe("studio"))
  })

  it("shows no hint when every department is open", async () => {
    getOrg.mockResolvedValue({ departments: ["content", "design"], departmentScopes: { content: "open", design: "open" }, employees: [] })
    render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)

    expect((await departmentOptions()).every((option) => !option.disabled)).toBe(true)
    expect(screen.queryByTestId("department-file-move-hint")).toBeNull()
  })

  describe("changing the fallback of an employee with children", () => {
    const LEAD = { ...EMP, fallbackReports: ["writer-a", "writer-b"] } as Employee
    const setChainAndSave = () => {
      fireEvent.click(screen.getByRole("button", { name: "Set custom chain" }))
      fireEvent.click(saveBtn())
    }

    it("asks instead of saving, and writes nothing on Cancel", async () => {
      render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={() => {}} />)
      setChainAndSave()
      expect((await screen.findByTestId("fallback-scope-question")).textContent).toBe("Apply to just this employee, or to all 2 children as well?")
      expect(screen.getByRole("list", { name: "Children" }).textContent).toBe("writer-awriter-b")
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
      await waitFor(() => expect(screen.queryByTestId("fallback-scope-question")).toBeNull())
      expect(updateEmployee).not.toHaveBeenCalled()
      expect(saveBtn().disabled).toBe(false) // the edit is still there
    })

    it("says \"its child\" for a single report, in the question and on the button", async () => {
      render(<EmployeeEditor employee={{ ...EMP, fallbackReports: ["writer-a"] } as Employee} onCancel={() => {}} onSaved={() => {}} />)
      setChainAndSave()
      expect((await screen.findByTestId("fallback-scope-question")).textContent).toBe("Apply to just this employee, or to all 1 child as well?")
      expect(screen.getByRole("button", { name: "This one and its child" })).toBeTruthy()
    })

    it("Escape dismisses the prompt like Cancel: nothing is sent, the edit and the editor stay", async () => {
      const onCancel = vi.fn()
      render(<EmployeeEditor employee={LEAD} onCancel={onCancel} onSaved={() => {}} />)
      setChainAndSave()
      const question = await screen.findByTestId("fallback-scope-question")
      fireEvent.keyDown(question, { key: "Escape" })
      await waitFor(() => expect(screen.queryByTestId("fallback-scope-question")).toBeNull())
      expect(updateEmployee).not.toHaveBeenCalled()
      expect(onCancel).not.toHaveBeenCalled()
      expect(saveBtn().disabled).toBe(false)
    })

    it("Just this one sends the plain patch", async () => {
      updateEmployee.mockResolvedValue({ status: "ok", employee: LEAD })
      const onSaved = vi.fn()
      render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={onSaved} />)
      setChainAndSave()
      fireEvent.click(await screen.findByRole("button", { name: "Just this one" }))
      await waitFor(() => expect(onSaved).toHaveBeenCalled())
      expect(updateEmployee).toHaveBeenCalledWith("content-writer", { fallback: [{ engine: "codex" }] })
    })

    it("This one and all children sends applyToReports", async () => {
      updateEmployee.mockResolvedValue({ status: "ok", employee: LEAD, cascade: { changed: ["writer-a", "writer-b"], failed: [] } })
      const onSaved = vi.fn()
      render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={onSaved} />)
      setChainAndSave()
      fireEvent.click(await screen.findByRole("button", { name: "This one and all 2" }))
      await waitFor(() => expect(onSaved).toHaveBeenCalled())
      expect(updateEmployee).toHaveBeenCalledWith("content-writer", { fallback: [{ engine: "codex" }], applyToReports: true })
    })

    it("names the children that were not written and stays open to retry", async () => {
      updateEmployee.mockResolvedValue({ status: "partial", employee: LEAD, cascade: { changed: ["writer-a"], failed: [{ name: "writer-b", error: "the employee file could not be written" }] } })
      const onSaved = vi.fn()
      render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={onSaved} />)
      setChainAndSave()
      fireEvent.click(await screen.findByRole("button", { name: "This one and all 2" }))
      expect((await screen.findByText(/but not writer-b \(the employee file could not be written\)/))).toBeTruthy()
      expect(onSaved).not.toHaveBeenCalled()
    })

    it("shows the gateway's refusal when a child cannot take the chain", async () => {
      updateEmployee.mockRejectedValue(new Error("the fallback cannot be applied to every report, so nothing was changed (writer-b: names its own target)"))
      const onSaved = vi.fn()
      render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={onSaved} />)
      setChainAndSave()
      fireEvent.click(await screen.findByRole("button", { name: "This one and all 2" }))
      expect(await screen.findByText(/nothing was changed \(writer-b/)).toBeTruthy()
      expect(onSaved).not.toHaveBeenCalled()
    })

    it("does not ask when another field changes, or when there are no children", async () => {
      updateEmployee.mockResolvedValue({ status: "ok", employee: LEAD })
      const { unmount } = render(<EmployeeEditor employee={LEAD} onCancel={() => {}} onSaved={() => {}} />)
      fireEvent.change(screen.getByDisplayValue("You write blog posts."), { target: { value: "New persona." } })
      fireEvent.click(saveBtn())
      await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("content-writer", { persona: "New persona." }))
      expect(screen.queryByTestId("fallback-scope-question")).toBeNull()
      unmount()

      updateEmployee.mockClear()
      render(<EmployeeEditor employee={EMP} onCancel={() => {}} onSaved={() => {}} />)
      setChainAndSave()
      await waitFor(() => expect(updateEmployee).toHaveBeenCalledWith("content-writer", { fallback: [{ engine: "codex" }] }))
      expect(screen.queryByTestId("fallback-scope-question")).toBeNull()
    })
  })
})
