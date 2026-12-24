import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, SeriesWire } from "@/lib/calendar-api"
import type { ProjectWire } from "@/lib/project-api"
import { installVirtualLayout, type VirtualLayout } from "@/test/virtual-layout"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import SidebarDay from "../sidebar-day"
import { changeWords } from "../runs/change-text"
import { asNew, seriesForm, seriesInput, type SeriesForm } from "../series/series-form"
import { seriesWarning } from "../series/series-text"
import { calendarFixture, recentChange, SETTINGS } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** The project the calendar says beside a board (specs/018-todo-projects, FR-015 and FR-032). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn(), createSeries: vi.fn(), patchSeries: vi.fn(), list: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar, getSeries: calls.getSeries, createSeries: calls.createSeries, patchSeries: calls.patchSeries,
  getCalendarSettings: async () => SETTINGS,
  getOperatorAccount: async () => ({ accountId: null, lapsed: false, state: "unset", keptFor: [], choices: [], choice: "never", chosenBy: null, chosenAt: null, confirmed: false, confirmedAt: null, events: [], secondOwnerBlocked: true }),
}))
vi.mock("@/lib/project-api", () => ({ projectApi: { list: calls.list } }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: async () => ({}), patchTodoSchedule: vi.fn(), getCalendarSchedules: async () => [] }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "Ops" }, { value: "home", label: "Home" }] }))

const TODAY = "2026-03-06"
const at = (time: string) => `${TODAY}T${time}:00.000Z`

const project = (ref: string, name: string, patch: Partial<ProjectWire> = {}): ProjectWire =>
  ({ id: `prj_${ref}`, ref, department: ref.split(":")[0]!, slug: ref.split(":")[1]!, name, description: null, archived: false, ...patch })
const PROJECTS = [project("ops:website", "Website"), project("ops:billing", "Billing"), project("ops:old", "Old site", { archived: true })]
const website = { ref: "ops:website", name: "Website" }
const BOARDS = [{ slug: "ops", displayName: "Platform", hue: 1 }]

const block = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Update the plugins", start: at("10:00"), end: at("11:00"), source: "placer", pinned: false, doneMin: 0,
  deadlineState: null, private: false, reason: "Earliest free time", board: "ops", project: website, ...patch,
})

let layout: VirtualLayout
function show(data: Partial<CalendarWire>, view: React.ReactNode = <DesktopCalendar withLists={false} />, series: SeriesWire[] = []) {
  calls.getCalendar.mockResolvedValue(calendarFixture({ boards: BOARDS, ...data }))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series })
  calls.list.mockResolvedValue(PROJECTS)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}</MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(at("08:00")))
  resetCalendarUi()
  layout = installVirtualLayout(150, 600, { scroller: ".cal-ag", row: "[data-index]", rowId: "data-key" }, () => 0, { eagerBinding: true })
})
afterEach(() => {
  cleanup()
  layout.release()
})

describe("a block", () => {
  it("says its board and then its project, on its card and in its details, in the board's colour", async () => {
    show({ blocks: [block()] })
    const card = await screen.findByRole("button", { name: /^Update the plugins, Platform · Website, / })
    expect(card.getAttribute("data-board")).toBe("Platform")
    fireEvent.click(card)
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("Platform · Website")).toBeTruthy()
  })

  it("says only its board when it is in no project", async () => {
    show({ blocks: [block({ project: undefined })] })
    expect(await screen.findByRole("button", { name: /^Update the plugins, Platform, / })).toBeTruthy()
  })

  it("says neither to a reader who is told no board", async () => {
    show({ blocks: [block({ board: undefined, todoId: undefined, title: undefined, private: true })] })
    await screen.findByRole("button", { name: /^Busy/ })
    expect(screen.queryByText(/Website/)).toBeNull()
  })
})

describe("the Agenda", () => {
  it("says it on a block's row and a deadline's", async () => {
    setCalendarUi({ mode: "agenda" })
    show({
      blocks: [block()],
      deadlines: [{ todoId: "TSK-2", title: "Send the invoices", dueAt: at("17:00"), dateOnly: false, kind: "soft", state: null, employee: null, nextBlock: null, board: "ops", project: { ref: "ops:billing", name: "Billing" } }],
    })
    expect(await screen.findByRole("button", { name: /Update the plugins, Platform · Website, / })).toBeTruthy()
    expect(await screen.findByRole("button", { name: /Due: Send the invoices, Platform · Billing/ })).toBeTruthy()
  })
})

describe("the lists", () => {
  const openLists = async () => {
    for (const name of [/^At risk/, /^Unscheduled/, /^Repeating/]) fireEvent.click(await screen.findByRole("button", { name, expanded: false }))
  }

  it("say it on an unscheduled Todo, an at-risk one and a repeat", async () => {
    show({
      unscheduled: [{ todoId: "TSK-3", title: "Draft the page", dueAt: null, estimateKind: null, remainingMin: 30, reason: null, board: "ops", project: website }],
      atRisk: [{ kind: "needs_estimate", todoId: "TSK-4", title: "Size the move", board: "ops", project: website }],
    }, <SidebarDay />, [seriesFixture({ project: { id: "prj_1", ...website, archived: false } })])
    await openLists()
    expect((await screen.findByTestId("unscheduled-TSK-3")).textContent).toContain("Platform · Website")
    expect((await screen.findByRole("button", { name: /Size the move/ })).textContent).toContain("Platform · Website")
    expect(await screen.findByRole("button", { name: /Weekly review, repeating\. Platform · Website\./ })).toBeTruthy()
  })

  it("say a repeat's archived project is why its Todos are in none", async () => {
    show({}, <SidebarDay />, [seriesFixture({
      project: { id: "prj_3", ref: "ops:old", name: "Old site", archived: true },
      problem: { code: "project_archived", message: "x" },
    })])
    await openLists()
    expect(await screen.findByText("Its project is archived, so its Todos are in no project")).toBeTruthy()
  })
})

describe("the form of a repeating Todo", () => {
  const openEditor = async (patch: Partial<SeriesWire> = {}) => {
    calls.patchSeries.mockResolvedValue({ series: seriesFixture() })
    show({}, <SidebarDay />, [seriesFixture(patch)])
    fireEvent.click(await screen.findByRole("button", { name: /^Repeating/, expanded: false }))
    fireEvent.click(await screen.findByRole("button", { name: /Weekly review, repeating\./ }))
    return within(await screen.findByRole("dialog", { name: "Edit repeating Todo" }))
  }
  const saved = async () => {
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledTimes(1))
    return calls.patchSeries.mock.calls[0]![1] as { board?: string }
  }
  const save = (dialog: ReturnType<typeof within>) => {
    fireEvent.pointerDown(document.body)
    fireEvent.click(dialog.getByRole("button", { name: "Save" }))
  }

  it("has Project beside Board, of that board's open projects, and sends the one chosen", async () => {
    const dialog = await openEditor()
    fireEvent.click(await dialog.findByRole("button", { name: "Project, No project" }))
    expect(screen.queryByTestId("schedule-project-ops:old")).toBeNull()
    fireEvent.click(screen.getByTestId("schedule-project-ops:website"))
    expect(dialog.getByRole("button", { name: "Project, Website" })).toBeTruthy()
    save(dialog)
    expect((await saved()).board).toBe("ops:website")
  })

  it("leaves a project alone by sending the plain board", async () => {
    const dialog = await openEditor({ project: { id: "prj_1", ...website, archived: false } })
    expect(await dialog.findByRole("button", { name: "Project, Website" })).toBeTruthy()
    save(dialog)
    expect((await saved()).board).toBe("ops")
  })

  it("is not shown for a repeat under a Todo, which sends no board", async () => {
    const dialog = await openEditor({ parentId: "TSK-5", project: { id: "prj_1", ...website, archived: false } })
    expect(dialog.queryByRole("button", { name: /^Project, / })).toBeNull()
    save(dialog)
    expect(await saved()).not.toHaveProperty("board")
  })

  it("is not shown for a board with no projects, which reads as before", async () => {
    const dialog = await openEditor({ board: "home" })
    await waitFor(() => expect(calls.list).toHaveBeenCalled())
    expect(dialog.queryByRole("button", { name: /^Project, / })).toBeNull()
  })
})

describe("what a save says of the project", () => {
  const form = (patch: Partial<SeriesForm>, series: Partial<SeriesWire> = {}): SeriesForm =>
    ({ ...seriesForm(seriesFixture(series), TODAY, "ops"), ...patch })
  const boardOf = (made: SeriesForm) => (seriesInput(made) as { board?: string }).board
  const held = { project: { id: "prj_1", ...website, archived: false } }

  it.each<[string, SeriesForm, string]>([
    ["none, none chosen", form({}), "ops"],
    ["one chosen", form({ project: "ops:website" }), "ops:website"],
    ["the one it has", form({}, held), "ops"],
    ["another", form({ project: "ops:billing" }, held), "ops:billing"],
    ["cleared", form({ project: "" }, held), "ops:-"],
    ["another board, which clears it by itself", form({ board: "home" }, held), "home"],
    ["another board and back", form({ board: "ops" }, held), "ops"],
  ])("%s", (_case, made, board) => {
    expect(boardOf(made)).toBe(board)
  })
})

describe("a repeat whose project has a problem", () => {
  const problem = { code: "project_archived", message: "x" } as const

  it("still says its stack is full, which the problem does not stop", () => {
    const atRisk = { kind: "stack_full", open: 5, limit: 5, waiting: 3 } as const
    expect(seriesWarning(seriesFixture({ problem, atRisk }))).toBe("Stack full (5 of 5): 3 waiting. Its project is archived, so its Todos are in no project")
  })

  it("lets go of one that is no longer on its board when it is saved", () => {
    const stale = seriesFixture({ project: null, problem: { code: "project_unavailable", message: "x" } })
    expect((seriesInput(seriesForm(stale, TODAY, "ops")) as { board?: string }).board).toBe("ops:-")
  })
})

describe("another of the same repeat", () => {
  const again = (archived: boolean) =>
    seriesInput(asNew(seriesForm(seriesFixture({ project: { id: "prj_1", ...website, archived } }), TODAY, "ops"), false)) as { board?: string }

  it("is filed in the same project, unless that one is archived and takes no new repeat", () => {
    expect(again(false).board).toBe("ops:website")
    expect(again(true).board).toBe("ops")
  })
})

describe("a repeat's change in the list of changes", () => {
  const words = (before: object | null, after: object) =>
    changeWords(recentChange({ entity: "series", todoId: undefined, title: undefined, before: before as never, after: after as never }), { zone: "UTC", calendar: "UTC" })
  const template = { title: "Water the plants" }
  const billing = { ref: "ops:billing", name: "Billing" }

  it("names the project it was in and the one it is in", () => {
    expect(words({ template, project: website }, { template, project: billing }).to).toBe("Changed · Project Website → Billing")
    expect(words({ template, project: website }, { template, project: null }).to).toBe("Changed · Project Website → none")
    expect(words({ template, project: null }, { template, project: billing }).to).toBe("Changed · Project none → Billing")
  })

  it("names it on one made, and says nothing where it stayed", () => {
    expect(words(null, { template, project: website }).to).toBe("Added · Project Website")
    expect(words({ template, project: website }, { template, project: website }).to).toBe("Changed")
    expect(words({ template }, { template }).to).toBe("Changed")
  })
})
