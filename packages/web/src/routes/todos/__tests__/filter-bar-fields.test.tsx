import "@/test/preload-dialogs"
import { fireEvent, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { mountFilterBar } from "@/test/filter-harness"

/* The board's filter row: a chip per list field, each opening a panel of ticks that stays open while values are picked, with
 * is / is not, a search box and Clear. */

const listLabels = vi.hoisted(() => vi.fn())
const listSprints = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: (...args: unknown[]) => listLabels(...args) } }
})
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, listSprints: (...args: unknown[]) => listSprints(...args) } }
})

const LABELS = [
  { id: "lbl_1", name: "bug", color: "#e55", department: null, createdAt: "2026-07-01" },
  { id: "lbl_2", name: "infra", color: "#5b9bd5", department: null, createdAt: "2026-07-01" },
  { id: "lbl_3", name: "docs", color: null, department: null, createdAt: "2026-07-01" },
]

afterEach(() => vi.clearAllMocks())

function setup() {
  listLabels.mockResolvedValue({ labels: LABELS })
  listSprints.mockResolvedValue({ sprints: [] })
}

async function openChip(testId: string) {
  fireEvent.click(screen.getByTestId(testId))
  return screen.findByRole("dialog")
}

const box = async (name: string | RegExp) => (await screen.findByRole("checkbox", { name })) as HTMLInputElement

describe("the row", () => {
  it("has a chip for Department, Person, Agent, Label, Sprint, Start and Due, then More filters and the search", () => {
    setup()
    mountFilterBar()
    const chips = within(screen.getByTestId("todos-filters")).getAllByRole("button").map((button) => button.getAttribute("data-testid") ?? button.getAttribute("aria-label"))
    expect(chips.slice(0, 8)).toEqual([
      "filter-chip-department", "filter-chip-person", "filter-chip-agent", "filter-chip-label", "filter-chip-sprint", "filter-chip-start", "filter-chip-due", "filter-chip-more",
    ])
    expect(screen.getByRole("button", { name: "Search todos" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Filter todos" })).toBeNull()
  })
})

describe("a field's panel", () => {
  it("stays open while values are ticked, and the chip reads the choice: one, then the first and a count", async () => {
    setup()
    const bar = mountFilterBar()
    const dialog = await openChip("filter-chip-label")
    fireEvent.click(await box("bug"))
    expect(bar.latest().fields).toEqual({ label: { values: ["bug"] } })
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label: bug")
    fireEvent.click(await box("infra"))
    fireEvent.click(await box("docs"))
    expect(bar.latest().fields?.label?.values).toEqual(["bug", "infra", "docs"])
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label: bug +2")
    // Still open, with every value still listed.
    expect(screen.getByRole("dialog")).toBe(dialog)
    expect((await box("bug")).checked).toBe(true)
    fireEvent.click(await box("bug"))
    expect(bar.latest().fields?.label?.values).toEqual(["infra", "docs"])
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label: infra +1")
  })

  it("switches to is not, keeping the values, and the chip and its name say so", async () => {
    setup()
    const bar = mountFilterBar({ status: "open", fields: { label: { values: ["bug", "infra"] } } })
    await openChip("filter-chip-label")
    fireEvent.click(await screen.findByRole("radio", { name: "is not" }))
    expect(bar.latest().fields?.label).toEqual({ values: ["bug", "infra"], not: true })
    const chip = screen.getByTestId("filter-chip-label")
    expect(chip.textContent).toBe("Label is not bug +1")
    expect(chip.getAttribute("aria-label")).toBe("Label is not bug and 1 more")
    fireEvent.click(screen.getByRole("radio", { name: "is" }))
    expect(bar.latest().fields?.label).toEqual({ values: ["bug", "infra"] })
    expect(screen.getByTestId("filter-chip-label").getAttribute("aria-label")).toBe("Label is bug and 1 more")
  })

  it("holds an is-not chosen before any value, and applies it to the first tick", async () => {
    setup()
    const bar = mountFilterBar()
    await openChip("filter-chip-label")
    fireEvent.click(await screen.findByRole("radio", { name: "is not" }))
    expect(bar.latest().fields).toBeUndefined()
    fireEvent.click(await box("docs"))
    expect(bar.latest().fields?.label).toEqual({ values: ["docs"], not: true })
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label is not docs")
  })

  it("offers No label, which is the gateway's none word", async () => {
    setup()
    const bar = mountFilterBar()
    await openChip("filter-chip-label")
    fireEvent.click(await box("No label"))
    expect(bar.latest().fields?.label).toEqual({ values: ["@none"] })
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label: No label")
  })

  it("searches its list, and says when nothing matches", async () => {
    setup()
    mountFilterBar()
    await openChip("filter-chip-label")
    await box("bug")
    fireEvent.change(screen.getByRole("searchbox", { name: "Search labels" }), { target: { value: "in" } })
    expect(screen.queryByRole("checkbox", { name: "bug" })).toBeNull()
    expect(screen.getByRole("checkbox", { name: "infra" })).toBeTruthy()
    fireEvent.change(screen.getByRole("searchbox", { name: "Search labels" }), { target: { value: "zzz" } })
    expect(screen.getByText("No match.")).toBeTruthy()
  })

  it("still lists a chosen value that is no longer offered, ticked, so it can be removed", async () => {
    setup()
    const bar = mountFilterBar({ status: "open", fields: { label: { values: ["deleted-label", "bug"] } } })
    await openChip("filter-chip-label")
    const gone = await box("deleted-label")
    expect(gone.checked).toBe(true)
    fireEvent.click(gone)
    expect(bar.latest().fields?.label?.values).toEqual(["bug"])
  })

  it("reads a label chosen by id as its name", async () => {
    setup()
    mountFilterBar({ status: "open", fields: { label: { values: ["lbl_2"] } } })
    await waitFor(() => expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label: infra"))
    await openChip("filter-chip-label")
    expect((await box("infra")).checked).toBe(true)
  })

  it("Clear empties the field and the chip goes back to its name", async () => {
    setup()
    const bar = mountFilterBar({ status: "open", q: "x", fields: { label: { values: ["bug"], not: true } } })
    await openChip("filter-chip-label")
    fireEvent.click(await screen.findByTestId("filter-panel-clear"))
    expect(bar.latest()).toEqual({ status: "open", q: "x" })
    expect(screen.getByTestId("filter-chip-label").textContent).toBe("Label")
    expect(screen.getByTestId("filter-chip-label").getAttribute("aria-label")).toBe("Label")
  })

  it("keeps the other fields when one changes", async () => {
    setup()
    const bar = mountFilterBar({ status: "open", fields: { agent: { values: ["scout"] } } })
    await openChip("filter-chip-label")
    fireEvent.click(await box("bug"))
    expect(bar.latest().fields).toEqual({ agent: { values: ["scout"] }, label: { values: ["bug"] } })
  })

  it("hands the focus back to its chip when it closes", async () => {
    setup()
    mountFilterBar()
    const chip = screen.getByTestId("filter-chip-label")
    chip.focus()
    await openChip("filter-chip-label")
    await box("bug")
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(chip))
  })

  it("truncates a long name on the chip and keeps the whole of it as the tooltip", () => {
    setup()
    const long = "a-very-long-label-name-that-would-push-every-other-chip-off-the-row"
    mountFilterBar({ status: "open", fields: { label: { values: [long] } } })
    const text = screen.getByTestId("filter-chip-label").querySelector("span")!
    expect(text.className).toContain("truncate")
    expect(text.getAttribute("title")).toBe(`Label: ${long}`)
  })
})

describe("Sprint", () => {
  const sprints = [
    { id: "spr_1", name: "Sprint 1", goal: null, status: "active", startsAt: null, endsAt: null },
    { id: "spr_2", name: "Sprint 2", goal: null, status: "planned", startsAt: null, endsAt: null },
    { id: "spr_0", name: "Sprint 0", goal: null, status: "closed", startsAt: null, endsAt: null },
  ]

  it("lists the running sprint, the backlog, each open sprint and the closed ones, and combines them", async () => {
    setup()
    listSprints.mockResolvedValue({ sprints })
    const bar = mountFilterBar()
    await openChip("filter-chip-sprint")
    for (const name of ["Active sprint", "Backlog (no sprint)", /^Sprint 1/, /^Sprint 2/, "Sprint 0"]) await box(name)
    fireEvent.click(await box("Active sprint"))
    fireEvent.click(await box("Backlog (no sprint)"))
    fireEvent.click(await box("Sprint 0"))
    expect(bar.latest().fields?.sprint?.values).toEqual(["active", "none", "spr_0"])
    expect(screen.getByTestId("filter-chip-sprint").textContent).toBe("Sprint: Sprint 1 (active) +2")
  })

  it("holds a sprint chosen by name as that sprint, and ends its way into the planner", async () => {
    setup()
    listSprints.mockResolvedValue({ sprints })
    const onManageSprints = vi.fn()
    mountFilterBar({ status: "open", fields: { sprint: { values: ["sprint 2"] } } }, { onManageSprints })
    await openChip("filter-chip-sprint")
    expect((await box(/^Sprint 2/)).checked).toBe(true)
    fireEvent.click(await screen.findByTestId("filter-panel-manage"))
    expect(onManageSprints).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})

describe("More filters", () => {
  it("opens Priority, Source and Updated in place, and a set one shows as a chip of its own", async () => {
    setup()
    const bar = mountFilterBar()
    await openChip("filter-chip-more")
    for (const id of ["priority", "source", "updated"]) expect(screen.getByTestId(`filter-more-${id}`)).toBeTruthy()
    expect(screen.queryByTestId("filter-more-department")).toBeNull()
    fireEvent.click(screen.getByTestId("filter-more-priority"))
    fireEvent.click(await box("High"))
    fireEvent.click(await box("Medium"))
    expect(bar.latest().fields?.priority?.values).toEqual(["3", "2"])
    expect(screen.getByTestId("filter-chip-priority").textContent).toBe("Priority: High +1")
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "More filters" }))
    expect(screen.getByTestId("filter-more-priority").textContent).toContain("High +1")
  })

  it("keeps Source and Updated chips once set, beside what Department reads", async () => {
    setup()
    mountFilterBar(
      { status: "open", date: "week", fields: { source: { values: ["cron"], not: true }, department: { values: ["platform"] } } },
      { departments: ["platform"], departmentRows: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01", todoCount: 1, displayName: "Platform" }] },
    )
    expect(screen.getByTestId("filter-chip-source").textContent).toBe("Source is not Cron")
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Platform")
    expect(screen.getByTestId("filter-chip-date").textContent).toBe("Updated: This week")
  })

})

describe("Department", () => {
  const rows = [{ slug: "research", prefix: "RES", createdAt: "2026-07-01", todoCount: 1, displayName: "Research" }]

  it("takes several departments, with is not and search, and offers a board the org lists no department for", async () => {
    setup()
    const bar = mountFilterBar({ status: "open" }, { departments: ["platform", "growth"], departmentRows: rows })
    await openChip("filter-chip-department")
    fireEvent.click(await box("Platform"))
    fireEvent.click(await box("Research"))
    expect(bar.latest().fields?.department).toEqual({ values: ["platform", "research"] })
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Platform +1")
    fireEvent.change(screen.getByRole("searchbox", { name: "Search departments" }), { target: { value: "gro" } })
    expect(screen.queryByRole("checkbox", { name: "Platform" })).toBeNull()
    fireEvent.click(await box("Growth"))
    fireEvent.click(screen.getByRole("radio", { name: "is not" }))
    expect(bar.latest().fields?.department).toEqual({ values: ["platform", "research", "growth"], not: true })
  })

  it("on a department board reads that department, not the one held, and hands every choice to the board", async () => {
    setup()
    const onPick = vi.fn()
    const bar = mountFilterBar(
      { status: "open", fields: { department: { values: ["growth"] } } },
      { departments: ["platform", "growth"], boardDepartment: { slug: "platform", onPick } },
    )
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Platform")
    expect(screen.queryByTestId("filter-clear-all")).toBeNull()
    await openChip("filter-chip-department")
    expect((await box("Platform")).checked).toBe(true)
    expect((await box("Growth")).checked).toBe(false)
    fireEvent.click(await box("Growth"))
    expect(onPick).toHaveBeenCalledWith({ values: ["platform", "growth"] })
    expect(bar.changes).toEqual([])
  })
})

describe("Clear all", () => {
  it("shows once something is set and clears every filter and the search", () => {
    setup()
    const bar = mountFilterBar()
    expect(screen.queryByTestId("filter-clear-all")).toBeNull()
    bar.unmount()
    const set = mountFilterBar({ status: "open", q: "x", start: "ready", due: "overdue", fields: { label: { values: ["bug"] } } })
    fireEvent.click(screen.getByTestId("filter-clear-all"))
    expect(set.latest()).toEqual({ status: "open" })
  })
})
