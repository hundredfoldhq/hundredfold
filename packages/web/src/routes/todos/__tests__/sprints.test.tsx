import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SprintWire } from "@/lib/sprint-api"
import { filtersFromSearchParams, filtersToSearchParams, activeFilterCount } from "@/lib/todo-filters"
import { MAX_FIELD_VALUES, MAX_FIELD_VALUE_LENGTH } from "@/lib/todo-filter-params"

/* Sprints on the web: the `sprint` filter's URL round trip and chip label, and
 * the planner panel's create and complete flows against a mocked gateway. */

const sprintApi = vi.hoisted(() => ({
  listSprints: vi.fn(),
  createSprint: vi.fn(),
  completeSprint: vi.fn(),
  startSprint: vi.fn(),
  deleteSprint: vi.fn(),
  setWorkItemSprint: vi.fn(),
}))

vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, ...sprintApi } }
})

const { SprintsPanel } = await import("../sprints/sprints-panel")
const { resolveSprintFilter, sprintFilterLabel, sprintSelected, toggleSprintFilter, unlistedSprintEntries } = await import("../sprints/use-sprints")
const { SprintRailRow } = await import("../sprints/sprint-rail-row")

function sprint(over: Partial<SprintWire> & { id: string; name: string }): SprintWire {
  return {
    status: "planned",
    goal: null,
    startsAt: null,
    endsAt: null,
    createdAt: "2026-10-01T09:00:00.000Z",
    startedAt: null,
    closedAt: null,
    open: 0,
    total: 0,
    ...over,
  }
}

const ACTIVE = sprint({ id: "spr_aaaaaaaaaaaa", name: "Sprint 1", status: "active", open: 3, total: 5 })
const NEXT = sprint({ id: "spr_bbbbbbbbbbbb", name: "Sprint 2", startsAt: "2026-10-12", endsAt: "2026-10-23" })
const OLD = sprint({ id: "spr_cccccccccccc", name: "Sprint 0", status: "closed", open: 0, total: 4 })

/** The panel with its completing step held as the board's tab would hold it. */
function Planner({ completing: initial = null, onShowOnBoard }: { completing?: string | null; onShowOnBoard: (id: string) => void }) {
  const [completing, setCompleting] = useState<string | null>(initial)
  return <SprintsPanel onClose={() => {}} onShowOnBoard={onShowOnBoard} completing={completing} onCompletingChange={setCompleting} />
}

function renderPlanner(props: { completing?: string | null } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onShowOnBoard = vi.fn()
  render(
    <QueryClientProvider client={qc}>
      <Planner onShowOnBoard={onShowOnBoard} {...props} />
    </QueryClientProvider>,
  )
  return { onShowOnBoard }
}

beforeEach(() => {
  for (const fn of Object.values(sprintApi)) fn.mockReset()
  sprintApi.listSprints.mockResolvedValue({ sprints: [ACTIVE, NEXT, OLD] })
})

describe("the sprint filter", () => {
  it("round-trips through the URL and counts as a set filter", () => {
    const filters = filtersFromSearchParams(new URLSearchParams("sprint=spr_aaaaaaaaaaaa&label=bug"))
    expect(filters).toMatchObject({ status: "open", fields: { sprint: { values: ["spr_aaaaaaaaaaaa"] }, label: { values: ["bug"] } } })
    expect(activeFilterCount(filters)).toBe(2)
    expect(filtersToSearchParams(filters).getAll("sprint")).toEqual(["spr_aaaaaaaaaaaa"])
    expect(filtersToSearchParams({ status: "open" }).has("sprint")).toBe(false)
  })

  it("holds several sprints, including no sprint, through the URL and storage form", () => {
    const filters = filtersFromSearchParams(new URLSearchParams("sprint=none&sprint=active&sprint=Sprint%2C%202"))
    expect(filters.fields?.sprint?.values).toEqual(["none", "active", "Sprint, 2"])
    // One param per entry, so a name holding a comma survives; it counts as one filter.
    expect(filtersToSearchParams(filters).toString()).toBe("sprint=none&sprint=active&sprint=Sprint%2C+2")
    expect(filtersFromSearchParams(filtersToSearchParams(filters))).toEqual(filters)
    expect(activeFilterCount(filters)).toBe(1)
  })

  it("reads blank and repeated entries as nothing, and an empty selection as no filter", () => {
    expect(filtersFromSearchParams(new URLSearchParams("sprint=&sprint=%20")).fields?.sprint).toBeUndefined()
    expect(filtersFromSearchParams(new URLSearchParams("sprint=active&sprint=active")).fields?.sprint?.values).toEqual(["active"])
    const none = filtersToSearchParams({ status: "open", fields: { sprint: { values: [] } } })
    expect(none.has("sprint")).toBe(false)
    expect(activeFilterCount({ status: "open", fields: { sprint: { values: [] } } })).toBe(0)
  })

  it("caps a hand-built link at the list the gateway accepts", () => {
    const link = new URLSearchParams(Array.from({ length: 80 }, (_, i) => `sprint=s${i}`).join("&"))
    expect(filtersFromSearchParams(link).fields?.sprint?.values).toHaveLength(MAX_FIELD_VALUES)
  })

  it("reads active and none in any case as the menu's own words, and drops an over-long entry", () => {
    expect(filtersFromSearchParams(new URLSearchParams("sprint=Active&sprint=NONE&sprint=active")).fields?.sprint?.values).toEqual(["active", "none"])
    const tooLong = "x".repeat(MAX_FIELD_VALUE_LENGTH + 1)
    expect(filtersFromSearchParams(new URLSearchParams(`sprint=${tooLong}&sprint=none`)).fields?.sprint?.values).toEqual(["none"])
    expect(filtersFromSearchParams(new URLSearchParams(`sprint=${tooLong}`)).fields?.sprint).toBeUndefined()
  })

  it("lists the chosen entries the menu has no row for, so each can be unticked", () => {
    const all = [ACTIVE, NEXT, OLD]
    expect(unlistedSprintEntries(["none", "active", NEXT.id, "sprint 2", "spr_gone"], all)).toEqual(["spr_gone"])
    expect(unlistedSprintEntries(undefined, all)).toEqual([])
    // A closed sprint past the newest five has no row either.
    const old = Array.from({ length: 6 }, (_, i) => sprint({ id: `spr_old${i}`, name: `Old ${i}`, status: "closed" }))
    expect(unlistedSprintEntries(["spr_old5"], old)).toEqual(["spr_old5"])
  })

  it("matches a sprint the link spelled by name, and unticks it", () => {
    const all = [ACTIVE, NEXT, OLD]
    expect(sprintSelected(["sprint 2"], NEXT.id, all)).toBe(true)
    expect(sprintSelected(["sprint 2"], ACTIVE.id, all)).toBe(false)
    expect(toggleSprintFilter(["none", "sprint 2"], NEXT.id, all)).toEqual(["none"])
    expect(toggleSprintFilter(["none"], NEXT.id, all)).toEqual(["none", NEXT.id])
  })

  it("names the sprint it scopes to, and still reads as set when the sprint is gone", () => {
    const all = [ACTIVE, NEXT, OLD]
    expect(sprintFilterLabel(undefined, all)).toBeUndefined()
    expect(sprintFilterLabel([], all)).toBeUndefined()
    expect(sprintFilterLabel(["none"], all)).toBe("No sprint")
    expect(sprintFilterLabel(["active"], all)).toBe("Sprint 1 (active)")
    expect(sprintFilterLabel(["active"], [NEXT])).toBe("Active sprint")
    expect(sprintFilterLabel([NEXT.id], all)).toBe("Sprint 2")
    expect(sprintFilterLabel(["spr_dddddddddddd"], all)).toBe("Sprint")
    expect(resolveSprintFilter(all, "sprint 2")?.id).toBe(NEXT.id)
  })

  it("reads several sprints as a short list on the chip", () => {
    const all = [ACTIVE, NEXT, OLD]
    expect(sprintFilterLabel(["none", ACTIVE.id], all)).toBe("No sprint, Sprint 1")
    expect(sprintFilterLabel(["none", "active", NEXT.id], all)).toBe("No sprint +2")
  })

  it("ticks an entry in and out, and an emptied selection is no filter", () => {
    expect(toggleSprintFilter(undefined, "none")).toEqual(["none"])
    expect(toggleSprintFilter(["none"], "active")).toEqual(["none", "active"])
    expect(toggleSprintFilter(["none", "active"], "none")).toEqual(["active"])
    expect(toggleSprintFilter(["active"], "active")).toBeUndefined()
  })
})

describe("the sprint planner", () => {
  it("lists sprints by state and creates a new one", async () => {
    sprintApi.createSprint.mockResolvedValue({ sprint: sprint({ id: "spr_eeeeeeeeeeee", name: "Sprint 3" }) })
    renderPlanner()
    expect(await screen.findByTestId(`sprint-row-${ACTIVE.id}`)).toBeTruthy()
    expect(screen.getByTestId(`sprint-row-${NEXT.id}`).textContent).toMatch(/Oct/)
    expect(screen.getByTestId(`sprint-row-${OLD.id}`).textContent).toContain("4 done")
    // A second sprint cannot start while one runs.
    expect((screen.getByTestId(`sprint-start-${NEXT.id}`) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(screen.getByTestId("sprint-name-input"), { target: { value: "  Sprint 3 " } })
    fireEvent.click(screen.getByTestId("sprint-create"))
    await waitFor(() => expect(sprintApi.createSprint).toHaveBeenCalledWith({ name: "Sprint 3", goal: null, startsAt: null, endsAt: null }))
  })

  it("completes the active sprint, carrying unfinished Todos into the next planned sprint and starting it", async () => {
    sprintApi.completeSprint.mockResolvedValue({
      sprint: { ...ACTIVE, status: "closed" },
      carried: ["TSK-1", "TSK-2", "TSK-3"],
      carriedTo: { ...NEXT, status: "active" },
    })
    const { onShowOnBoard } = renderPlanner()
    fireEvent.click(await screen.findByTestId(`sprint-complete-${ACTIVE.id}`))
    const panel = screen.getByTestId("sprint-complete-panel")
    expect(panel.textContent).toContain("3 unfinished Todos will move to:")
    expect((screen.getByRole("radio", { name: /Sprint 2/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    await waitFor(() => expect(sprintApi.completeSprint).toHaveBeenCalledWith(ACTIVE.id, { carryTo: NEXT.id, startNext: true }))
    await waitFor(() => expect(onShowOnBoard).toHaveBeenCalledWith(NEXT.id))
  })

  it("can carry unfinished work into a sprint it creates on the spot, or out of any sprint", async () => {
    sprintApi.createSprint.mockResolvedValue({ sprint: sprint({ id: "spr_ffffffffffff", name: "Hotfix week" }) })
    sprintApi.completeSprint.mockResolvedValue({ sprint: { ...ACTIVE, status: "closed" }, carried: [], carriedTo: null })
    renderPlanner({ completing: ACTIVE.id })
    await screen.findByTestId("sprint-complete-panel")
    fireEvent.click(screen.getByRole("radio", { name: /A new sprint/ }))
    fireEvent.change(screen.getByTestId("sprint-carry-new-name"), { target: { value: "Hotfix week" } })
    fireEvent.click(screen.getByTestId("sprint-start-next")) // leave it planned
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    await waitFor(() => expect(sprintApi.createSprint).toHaveBeenCalledWith({ name: "Hotfix week" }))
    await waitFor(() => expect(sprintApi.completeSprint).toHaveBeenCalledWith(ACTIVE.id, { carryTo: "spr_ffffffffffff", startNext: false }))
  })

  it("never carries into an existing sprint by typing its name: the create is refused and nothing moves", async () => {
    const { ApiError } = await import("@/lib/api")
    sprintApi.createSprint.mockRejectedValue(new ApiError(409, 'a sprint named "Sprint 2" already exists'))
    renderPlanner({ completing: ACTIVE.id })
    await screen.findByTestId("sprint-complete-panel")
    fireEvent.click(screen.getByRole("radio", { name: /A new sprint/ }))
    fireEvent.change(screen.getByTestId("sprint-carry-new-name"), { target: { value: "sprint 2" } })
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    expect((await screen.findByTestId("sprints-error")).textContent).toContain("already exists")
    expect(sprintApi.completeSprint).not.toHaveBeenCalled()
  })

  it("reuses the sprint its own create made when a failed complete is retried", async () => {
    sprintApi.createSprint.mockResolvedValue({ sprint: sprint({ id: "spr_ffffffffffff", name: "Hotfix  week" }) })
    sprintApi.completeSprint
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ sprint: { ...ACTIVE, status: "closed" }, carried: [], carriedTo: null })
    renderPlanner({ completing: ACTIVE.id })
    await screen.findByTestId("sprint-complete-panel")
    fireEvent.click(screen.getByRole("radio", { name: /A new sprint/ }))
    // Two spaces: the server collapses them, so matching by name would miss.
    fireEvent.change(screen.getByTestId("sprint-carry-new-name"), { target: { value: "Hotfix  week" } })
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    await screen.findByTestId("sprints-error")
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    await waitFor(() => expect(sprintApi.completeSprint).toHaveBeenCalledTimes(2))
    expect(sprintApi.createSprint).toHaveBeenCalledTimes(1)
    expect(sprintApi.completeSprint).toHaveBeenLastCalledWith(ACTIVE.id, { carryTo: "spr_ffffffffffff", startNext: true })
  })

  it("shows the gateway's refusal instead of closing", async () => {
    sprintApi.completeSprint.mockRejectedValue(new Error("only the active sprint can be completed"))
    renderPlanner({ completing: ACTIVE.id })
    await screen.findByTestId("sprint-complete-panel")
    fireEvent.click(screen.getByRole("radio", { name: /No sprint/ }))
    fireEvent.click(screen.getByTestId("sprint-complete-confirm"))
    await waitFor(() => expect(sprintApi.completeSprint).toHaveBeenCalledWith(ACTIVE.id, { carryTo: null, startNext: false }))
    expect(await screen.findByTestId("sprints-error")).toBeTruthy()
    expect(screen.getByTestId("sprint-complete-panel")).toBeTruthy()
  })
})

describe("the Todo page's Sprint row", () => {
  function detail(over: { parentId?: string | null; rootId?: string; sprint?: SprintWire | null; status?: string }) {
    const sprint = over.sprint === undefined ? null : over.sprint
    return {
      workItem: { id: "TSK-7", parentId: over.parentId ?? null, rootId: over.rootId ?? "TSK-7", status: over.status ?? "backlog" },
      sprint: sprint && { id: sprint.id, name: sprint.name, status: sprint.status },
    } as unknown as React.ComponentProps<typeof SprintRailRow>["detail"]
  }

  function renderRow(props: React.ComponentProps<typeof SprintRailRow>) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><SprintRailRow {...props} /></QueryClientProvider>)
  }

  // The row is a RailRow, which passes on no props of its own: the menu
  // trigger has to sit on a wrapper or a press on the row never reaches it.
  it("opens the move menu from a press on the row and moves the Todo", async () => {
    sprintApi.setWorkItemSprint.mockResolvedValue({ sprint: { id: NEXT.id, name: NEXT.name, status: "planned" } })
    renderRow({ detail: detail({ sprint: ACTIVE }), editable: true })
    expect(screen.getByTestId("rail-sprint").textContent).toContain("Sprint 1")
    fireEvent.pointerDown(screen.getByTestId("rail-sprint"), { button: 0, ctrlKey: false, pointerType: "mouse" })
    fireEvent.click(await screen.findByTestId(`rail-sprint-${NEXT.id}`))
    await waitFor(() => expect(sprintApi.setWorkItemSprint).toHaveBeenCalledWith("TSK-7", NEXT.id))
    // Closed sprints are history, never a destination.
    expect(screen.queryByTestId(`rail-sprint-${OLD.id}`)).toBeNull()
  })

  it("shows the gateway's own refusal when a move is refused", async () => {
    const { ApiError } = await import("@/lib/api")
    sprintApi.setWorkItemSprint.mockRejectedValue(new ApiError(400, 'TSK-7 is done in closed sprint "Sprint 0", which keeps it as its record'))
    renderRow({ detail: detail({ sprint: OLD }), editable: true })
    fireEvent.pointerDown(screen.getByTestId("rail-sprint"), { button: 0, ctrlKey: false, pointerType: "mouse" })
    fireEvent.click(await screen.findByTestId(`rail-sprint-${NEXT.id}`))
    expect((await screen.findByRole("alert")).textContent).toContain("which keeps it as its record")
  })

  it("makes the row itself the menu's trigger: the button says it opens a menu, and nothing around it does", async () => {
    renderRow({ detail: detail({ sprint: ACTIVE }), editable: true })
    const row = screen.getByRole("button", { name: "Sprint" })
    expect(row).toBe(screen.getByTestId("rail-sprint"))
    expect(row.getAttribute("aria-haspopup")).toBe("menu")
    expect(row.getAttribute("aria-expanded")).toBe("false")
    // aria-expanded belongs on the button alone: on a plain wrapper it is not allowed (axe aria-allowed-attr).
    expect([...document.querySelectorAll("[aria-expanded]")]).toEqual([row])
    fireEvent.keyDown(row, { key: "Enter" })
    await screen.findByTestId(`rail-sprint-${NEXT.id}`)
    expect(row.getAttribute("aria-expanded")).toBe("true")
  })

  it("offers no move for a finished Todo its closed sprint keeps", () => {
    renderRow({ detail: detail({ sprint: OLD, status: "done" }), editable: true })
    const row = screen.getByTestId("rail-sprint")
    expect(row.tagName).toBe("DIV")
    expect(row.textContent).toContain("Sprint 0")
  })

  it("reads a sub-task's sprint from its root and offers no move", () => {
    renderRow({ detail: detail({ parentId: "TSK-3", rootId: "TSK-3", sprint: ACTIVE }), editable: true })
    const row = screen.getByTestId("rail-sprint")
    expect(row.tagName).toBe("DIV")
    expect(row.textContent).toContain("follows TSK-3")
  })
})
