import "@/test/preload-dialogs"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { mountFilterBar } from "@/test/filter-harness"

/* Start and Due are date filters, not on/off options: a list of choices, then a custom From and To for a range. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: vi.fn().mockResolvedValue({ labels: [] }) } }
})

afterEach(() => vi.clearAllMocks())

const YEAR = new Date().getFullYear()
const open = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId))
  const dialog = await screen.findByRole("dialog")
  // The panel is a chunk of its own: wait for it.
  await screen.findByRole("radiogroup")
  return dialog
}
const choices = (dialog: HTMLElement) => within(dialog).getAllByRole("radio").map((radio) => radio.textContent)
const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }))

describe("Start", () => {
  it("lists its choices, and a choice sets the filter, closes the panel and names itself on the chip", async () => {
    const bar = mountFilterBar()
    const dialog = await open("filter-chip-start")
    expect(choices(dialog)).toEqual(["Can start now", "Starts later", "Today", "Next 7 days", "Next 30 days", "No date"])
    pick("Next 7 days")
    expect(bar.latest().start).toBe("week")
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Start: Next 7 days")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("Can start now is the old option's reading", async () => {
    const bar = mountFilterBar()
    await open("filter-chip-start")
    pick("Can start now")
    expect(bar.latest().start).toBe("ready")
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Start: Can start now")
  })

  it("marks the choice that is set, and Clear removes it", async () => {
    const bar = mountFilterBar({ status: "open", start: "later" })
    await open("filter-chip-start")
    expect(screen.getByRole("radio", { name: "Starts later" }).getAttribute("aria-checked")).toBe("true")
    expect(screen.getByRole("radio", { name: "Today" }).getAttribute("aria-checked")).toBe("false")
    fireEvent.click(screen.getByTestId("filter-panel-clear"))
    expect(bar.latest()).toEqual({ status: "open" })
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Start")
  })
})

describe("Due", () => {
  it("lists Overdue and no Start-only choices", async () => {
    const bar = mountFilterBar()
    const dialog = await open("filter-chip-due")
    expect(choices(dialog)).toEqual(["Overdue", "Today", "Next 7 days", "Next 30 days", "No date"])
    pick("Overdue")
    expect(bar.latest().due).toBe("overdue")
    expect(screen.getByTestId("filter-chip-due").getAttribute("aria-label")).toBe("Due: Overdue")
  })

  it("keeps Start and Due apart", async () => {
    const bar = mountFilterBar({ status: "open", start: "ready" })
    await open("filter-chip-due")
    pick("No date")
    expect(bar.latest()).toEqual({ status: "open", start: "ready", due: "none" })
  })
})

describe("a custom range", () => {
  const from = () => screen.getByTestId("filter-date-from") as HTMLInputElement
  const to = () => screen.getByTestId("filter-date-to") as HTMLInputElement

  it("sets a range from both ends, names it on the chip, and shows it again when reopened", async () => {
    const bar = mountFilterBar()
    await open("filter-chip-due")
    fireEvent.change(from(), { target: { value: `${YEAR}-12-20` } })
    expect(bar.latest().due).toBe(`${YEAR}-12-20..`)
    fireEvent.change(to(), { target: { value: `${YEAR}-12-31` } })
    expect(bar.latest().due).toBe(`${YEAR}-12-20..${YEAR}-12-31`)
    expect(screen.getByTestId("filter-chip-due").textContent).toBe("Due: 20 Dec to 31 Dec")
    // The panel stays open while a range is typed.
    expect(screen.getByRole("dialog")).toBeTruthy()
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await open("filter-chip-due")
    expect(from().value).toBe(`${YEAR}-12-20`)
    expect(to().value).toBe(`${YEAR}-12-31`)
  })

  it("lets either end stay open", async () => {
    const bar = mountFilterBar()
    await open("filter-chip-start")
    fireEvent.change(to(), { target: { value: `${YEAR}-01-05` } })
    expect(bar.latest().start).toBe(`..${YEAR}-01-05`)
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Start: up to 5 Jan")
    fireEvent.change(from(), { target: { value: `${YEAR}-01-02` } })
    fireEvent.change(to(), { target: { value: "" } })
    expect(bar.latest().start).toBe(`${YEAR}-01-02..`)
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Start: from 2 Jan")
  })

  it("waits for a whole year while one is typed", async () => {
    const bar = mountFilterBar()
    await open("filter-chip-due")
    const before = bar.latest().due
    for (const typed of ["0002", "0020", "0202"]) {
      fireEvent.change(from(), { target: { value: `${typed}-12-20` } })
      expect(bar.latest().due).toBe(before)
    }
    fireEvent.change(from(), { target: { value: `${YEAR}-12-20` } })
    expect(bar.latest().due).toBe(`${YEAR}-12-20..`)
  })

  it("names a day in another year with its year", () => {
    mountFilterBar({ status: "open", due: `${YEAR + 1}-01-06..${YEAR + 1}-01-09` })
    expect(screen.getByTestId("filter-chip-due").textContent).toBe(`Due: 6 Jan ${YEAR + 1} to 9 Jan ${YEAR + 1}`)
  })

  it("does not apply a range whose end comes before its start, and says why", async () => {
    const bar = mountFilterBar()
    await open("filter-chip-due")
    fireEvent.change(from(), { target: { value: `${YEAR}-12-20` } })
    fireEvent.change(to(), { target: { value: `${YEAR}-12-01` } })
    expect(screen.getByRole("alert").textContent).toContain("start on or before the end")
    expect(bar.latest().due).toBe(`${YEAR}-12-20..`)
    expect(to().getAttribute("aria-invalid")).toBe("true")
  })

  it("clearing both ends clears the filter, and a choice from the list clears the range", async () => {
    const bar = mountFilterBar({ status: "open", due: `${YEAR}-12-20..${YEAR}-12-31` })
    await open("filter-chip-due")
    fireEvent.change(from(), { target: { value: "" } })
    fireEvent.change(to(), { target: { value: "" } })
    expect(bar.latest()).toEqual({ status: "open" })
    fireEvent.change(from(), { target: { value: `${YEAR}-12-20` } })
    pick("Today")
    expect(bar.latest().due).toBe("today")
  })

  it("is not offered for Updated", async () => {
    const bar = mountFilterBar({ status: "open", date: "week" })
    await open("filter-chip-date")
    expect(screen.queryByTestId("filter-date-from")).toBeNull()
    expect(screen.getByRole("radio", { name: "This week" }).getAttribute("aria-checked")).toBe("true")
    pick("This month")
    expect(bar.latest().date).toBe("month")
    expect(screen.getByTestId("filter-chip-date").textContent).toBe("Updated: This month")
  })
})
