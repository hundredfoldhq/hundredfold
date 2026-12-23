import "@/test/preload-dialogs"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import { mountFilterSheet } from "@/test/filter-harness"

/* The phone's filter sheet is the dialog's bottom sheet (research R3): docked, with the dialog's one handle. Its rows open
 * the same panels the desktop chips do, with 44px targets. */

vi.mock("../person-filter", () => ({
  usePersonFilterChoices: () => ({ me: "@operator", people: [], offerOperator: false, meLabel: "Me" }),
  personFilterLabel: (value: string | undefined) => (value === "@operator" ? "Me" : undefined),
}))
const listLabels = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: (...args: unknown[]) => listLabels(...args) } }
})
listLabels.mockResolvedValue({ labels: [{ id: "lbl_1", name: "bug", color: null, department: null, createdAt: "2026-07-01" }, { id: "lbl_2", name: "infra", color: null, department: null, createdAt: "2026-07-01" }] })

const row = (name: string) => screen.getByRole("button", { name })

describe("TodoFilterSheet", () => {
  it("is the dialog's bottom sheet, with the dialog's one handle", async () => {
    mountFilterSheet()
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    expect(sheet.getAttribute("data-testid")).toBe("todo-filter-sheet")
    expect(sheet.getAttribute("data-slot")).toBe("dialog-content")
    expect(sheet.getAttribute("data-placement")).toBe("sheet-bottom")
    expect(sheet.querySelectorAll("[aria-hidden=true].rounded-full")).toHaveLength(1)
    expect(sheet.querySelector("[data-slot=dialog-grabber]")).not.toBeNull()
  })

  it("tells the board to drop it once its exit is over, from the close button or Escape", async () => {
    const first = mountFilterSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    await userEvent.click(screen.getByRole("button", { name: "Close filters" }))
    await waitFor(() => expect(first.onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog")).toBeNull()
    first.unmount()

    const second = mountFilterSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(second.onClose).toHaveBeenCalledTimes(1))
  })

  it("lists every field the desktop row has, then what is behind ⋯, each a 44px row", async () => {
    mountFilterSheet({ status: "open" }, { departments: ["platform"] })
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    const names = within(sheet).getAllByRole("button").map((button) => button.getAttribute("aria-label")).filter(Boolean)
    expect(names).toEqual(["Close filters", "Department", "Person", "Agent", "Label", "Sprint", "Start", "Due", "Priority", "Source", "Updated"])
    expect(row("Label").className).toContain("min-h-11")
    expect(screen.queryByRole("button", { name: "Status" })).toBeNull()
  })

  it("on a department board reads that department and hands the choice to the board, not the filters", async () => {
    const onPick = vi.fn()
    const sheet = mountFilterSheet(
      { status: "open", fields: { department: { values: ["growth"] } } },
      { departments: ["platform", "growth"], boardDepartment: { slug: "platform", onPick } },
    )
    await screen.findByRole("dialog", { name: "Filter todos" })
    expect(row("Department").textContent).toContain("Platform")
    expect(screen.queryByTestId("filter-clear-all")).toBeNull()
    await userEvent.click(row("Department"))
    await userEvent.click(await screen.findByRole("checkbox", { name: "Growth" }))
    expect(onPick).toHaveBeenCalledWith({ values: ["platform", "growth"] })
    expect(sheet.changes).toEqual([])
  })

  it("opens a field's panel, which stays open while values are ticked, with 44px rows", async () => {
    const sheet = mountFilterSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.click(row("Label"))
    expect(screen.getByRole("heading", { name: "Label" })).toBeTruthy()
    const bug = await screen.findByRole("checkbox", { name: "bug" })
    expect(bug.closest("label")!.className).toContain("min-h-11")
    fireEvent.click(bug)
    fireEvent.click(screen.getByRole("checkbox", { name: "infra" }))
    expect(sheet.latest().fields?.label?.values).toEqual(["bug", "infra"])
    expect(screen.getByRole("heading", { name: "Label" })).toBeTruthy()
    fireEvent.click(screen.getByRole("radio", { name: "is not" }))
    expect(sheet.latest().fields?.label).toEqual({ values: ["bug", "infra"], not: true })
    expect(screen.getByRole("radio", { name: "is not" }).className).toContain("min-h-11")
    fireEvent.click(screen.getByRole("button", { name: "Back to filters" }))
    expect(row("Label").textContent).toContain("not bug +1")
    expect(screen.getByTestId("filter-clear-all")).toBeTruthy()
  })

  it("opens the date panels with their choices and a range, and a choice returns to the list", async () => {
    const sheet = mountFilterSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.click(row("Start"))
    fireEvent.click(await screen.findByRole("radio", { name: "Starts later" }))
    expect(sheet.latest().start).toBe("later")
    expect(row("Start").textContent).toContain("Starts later")

    fireEvent.click(row("Due"))
    fireEvent.change(await screen.findByTestId("filter-date-from"), { target: { value: "2026-12-20" } })
    fireEvent.change(screen.getByTestId("filter-date-to"), { target: { value: "2026-12-31" } })
    expect(sheet.latest().due).toBe("2026-12-20..2026-12-31")
    expect(screen.getByTestId("filter-date-from").className).toContain("h-11")
    fireEvent.click(screen.getByRole("button", { name: "Back to filters" }))
    expect(row("Due").textContent).toMatch(/20 Dec.* to 31 Dec/)
  })

  it("Clear all filters empties every field and date", async () => {
    const sheet = mountFilterSheet({ status: "open", start: "ready", date: "week", fields: { label: { values: ["bug"] } } })
    await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.click(screen.getByTestId("filter-clear-all"))
    expect(sheet.latest()).toEqual({ status: "open" })
    expect(screen.queryByTestId("filter-clear-all")).toBeNull()
  })
})
