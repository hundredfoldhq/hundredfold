import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memberCapabilities, movedCapabilities, OPERATOR_CAPABILITIES, type TodoCapabilities } from "@/lib/todo-capabilities"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { calendarFixture } from "@/routes/calendar/__tests__/fixtures"
import { resetCalendarUi, useCalendarUi } from "@/routes/calendar/calendar-store"
import { ScheduleGroup } from "../schedule-group"

const getFeatures = vi.fn()
const getTodoSchedule = vi.fn()
const patchTodoSchedule = vi.fn()
const getCalendar = vi.fn()
const getDeadlineFixes = vi.fn()
const applyDeadlineFix = vi.fn()
const undoChange = vi.fn()

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: (...args: unknown[]) => getCalendar(...args),
  getDeadlineFixes: (...args: unknown[]) => getDeadlineFixes(...args),
  applyDeadlineFix: (...args: unknown[]) => applyDeadlineFix(...args),
  undoChange: (...args: unknown[]) => undoChange(...args),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getFeatures: () => getFeatures() } }
})
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: (...args: unknown[]) => getTodoSchedule(...args),
  patchTodoSchedule: (...args: unknown[]) => patchTodoSchedule(...args),
  getCalendarSchedules: async () => [],
}))

const member = vi.hoisted(() => ({ current: null as null | { user: { id: string }; boards: never[] } }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => member.current,
}))

let where = ""
let focused: string | undefined
let focusedBlock: string | undefined
function Where() {
  where = useLocation().pathname
  focused = useCalendarUi().focusSeries
  focusedBlock = useCalendarUi().focusBlock
  return null
}

const view: TodoScheduleWire = {
  todoId: "TSK-1", owner: "@operator", estimateMin: null, estimateKind: null, progressMin: 0, remainingMin: null,
  autoSchedule: false, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
  fixedStart: null, fixedDurationMin: null, version: 3,
}

const detail = { workItem: { id: "TSK-1", version: 3, dueAt: null } } as unknown as WorkItemDetailWire

function renderGroup(caps: TodoCapabilities = OPERATOR_CAPABILITIES, first: WorkItemDetailWire = detail) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const group = (shown: WorkItemDetailWire) => (
    <QueryClientProvider client={queryClient}>
      <TodoCapabilitiesProvider value={caps}>
        <MemoryRouter>
          <ScheduleGroup detail={shown}><div data-testid="dates">dates</div></ScheduleGroup>
          <Where />
        </MemoryRouter>
      </TodoCapabilitiesProvider>
    </QueryClientProvider>
  )
  const { rerender } = render(group(first))
  /** The page reads the Todo again at the version a write left it. */
  return { queryClient, readTodoAt: (version: number) => rerender(group({ workItem: { ...detail.workItem, version } } as WorkItemDetailWire)) }
}

beforeEach(() => {
  vi.clearAllMocks()
  member.current = null
  getFeatures.mockResolvedValue({ calendarEnabled: true })
  getTodoSchedule.mockResolvedValue(view)
  getCalendar.mockResolvedValue(calendarFixture())
  getDeadlineFixes.mockResolvedValue({ todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 120, fixes: [], version: 3 })
  resetCalendarUi()
  patchTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, estimateMin: 30, estimateKind: "default", version: 4 })
})

afterEach(() => vi.unstubAllGlobals())

describe("the rail's Schedule group", () => {
  it("pairs up the short fields, name over value, and leaves the rest a row each", async () => {
    renderGroup()
    const grid = () => screen.getByTestId("rail-field-grid")
    await screen.findByTestId("rail-schedule-estimate")
    const cells = [...grid().querySelectorAll("[data-testid^=rail-schedule-]")].map((cell) => cell.getAttribute("data-testid"))
    expect(cells).toEqual(["estimate", "progress", "chunk", "cap", "schedule"].map((key) => `rail-schedule-${key}`))
    expect(screen.getByTestId("rail-schedule-estimate").firstElementChild!.className).toContain("flex-col")
    for (const key of ["fixed", "preferred", "auto"]) expect(grid().contains(screen.getByTestId(`rail-schedule-${key}`))).toBe(false)
  })

  it("keeps one field to a row on a phone", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    renderGroup()
    const estimate = await screen.findByTestId("rail-schedule-estimate")
    expect(screen.queryByTestId("rail-field-grid")).toBeNull()
    expect(estimate.firstElementChild!.className).not.toContain("flex-col")
  })

  it("is the two dates alone with the calendar off, and asks the schedule route nothing", async () => {
    getFeatures.mockResolvedValue({ calendarEnabled: false })
    renderGroup()
    await waitFor(() => expect(getFeatures).toHaveBeenCalled())
    expect(screen.getByTestId("dates")).toBeTruthy()
    expect(screen.queryByTestId("rail-schedule-estimate")).toBeNull()
    expect(screen.queryByTestId("rail-schedule-pending")).toBeNull()
    expect(getTodoSchedule).not.toHaveBeenCalled()
  })

  /** The rows' names in the order they are drawn: each row's first word, without its value. */
  const namesIn = (testId: string) => [...screen.getByTestId(testId).querySelectorAll("span.flex-none.font-normal, [data-testid=rail-schedule-auto] > span:first-child, h4")].map((name) => name.textContent)

  it.each([["a due date", "2027-01-09T00:00:00.000Z"], ["no due date", null]])("names its rows at once, with %s, where they stay when their values come", async (_what, dueAt) => {
    let answer: (schedule: TodoScheduleWire) => void = () => {}
    getTodoSchedule.mockReturnValue(new Promise<TodoScheduleWire>((resolve) => { answer = resolve }))
    renderGroup(OPERATOR_CAPABILITIES, { workItem: { ...detail.workItem, dueAt } } as WorkItemDetailWire)
    const waiting = await screen.findByTestId("rail-schedule-pending")
    const names = namesIn("rail-schedule-pending")
    expect(names).toContain("Estimate")
    expect(names.includes("Deadline type")).toBe(dueAt !== null)
    expect(screen.getByTestId("rail-schedule").getAttribute("aria-busy")).toBe("true")
    expect(waiting.querySelectorAll("[data-testid=late-skeleton]").length).toBe(names.length)
    expect(waiting.querySelector("button")).toBeNull()

    answer({ ...view, planned: { state: "not_scheduled", why: "auto_off", text: "Auto-schedule is off" } })
    await screen.findByTestId("rail-schedule-estimate")
    expect(screen.queryByTestId("rail-schedule-pending")).toBeNull()
    expect(screen.getByTestId("rail-schedule").hasAttribute("aria-busy")).toBe(false)
    expect(namesIn("rail-schedule")).toEqual(names)
  })

  it("waits for no plan on a closed Todo, and for nothing once the fields cannot be read", async () => {
    getTodoSchedule.mockReturnValueOnce(new Promise(() => {}))
    renderGroup(OPERATOR_CAPABILITIES, { workItem: { ...detail.workItem, status: "done" } } as WorkItemDetailWire)
    expect((await screen.findByTestId("rail-schedule-pending")).textContent).not.toContain("Planned")
    cleanup()
    getTodoSchedule.mockRejectedValue(new ApiError(500, "no"))
    renderGroup()
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load the scheduling fields")
    expect(screen.queryByTestId("rail-schedule-pending")).toBeNull()
  })

  it("is the same group for a collaborator on the board, whoever made the Todo, and saves what they set", async () => {
    renderGroup(memberCapabilities("collaborator", false))
    fireEvent.click(await screen.findByTestId("rail-schedule-estimate"))
    fireEvent.click(await screen.findByTestId("schedule-estimate-60"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { estimateMin: 60, estimateKind: "confirmed", expectedVersion: 3 }))
    expect(screen.getByRole("switch", { name: "Auto-schedule this Todo" })).toBeTruthy()
    expect(screen.getByTestId("rail-add-to-calendar")).toBeTruthy()
  })

  it.each([
    ["a viewer", memberCapabilities("viewer", true)],
    ["someone whose Todo left their boards", movedCapabilities(true)],
  ])("is read-only for %s: every value, and nothing to press", async (_who, caps) => {
    getTodoSchedule.mockResolvedValue({ ...view, estimateMin: 90, estimateKind: "suggested", deadlineState: "will_miss", riskReason: "No room left" })
    getDeadlineFixes.mockResolvedValue({
      todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 120, version: 3,
      fixes: [{ kind: "make_hard", state: "on_track", shortfallMin: 0 }, { kind: "move_deadline", dueAt: "2027-01-09T00:00:00.000Z", state: "on_track", shortfallMin: 0 }],
    })
    renderGroup(caps)
    expect((await screen.findByTestId("rail-schedule-estimate")).textContent).toContain("~1h 30mSuggested")
    expect(screen.getByTestId("rail-schedule-auto").textContent).toBe("Auto-scheduleOff")
    expect(screen.getByTestId("rail-deadline-state").textContent).toContain("No room left")
    await waitFor(() => expect(getDeadlineFixes).toHaveBeenCalled())
    expect(screen.queryAllByRole("button")).toEqual([])
    expect(screen.queryByRole("switch")).toBeNull()
  })

  it("offers a collaborator the quick fixes their role takes, and not those that edit someone else's Todo or calendar", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, deadlineState: "will_miss" })
    getDeadlineFixes.mockResolvedValue({
      todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 120, version: 3,
      fixes: [
        { kind: "make_hard", state: "on_track", shortfallMin: 0 }, { kind: "raise_priority", state: "on_track", shortfallMin: 0 },
        { kind: "move_deadline", dueAt: "2027-01-09T00:00:00.000Z", state: "on_track", shortfallMin: 0 },
        { kind: "free_block", blockId: "wb_1", state: "on_track", shortfallMin: 0 },
      ],
    })
    member.current = { user: { id: "mia" }, boards: [] }
    renderGroup(memberCapabilities("collaborator", false))
    await waitFor(() => expect(screen.getByTestId("quick-fixes").querySelectorAll("button")).toHaveLength(1))
    expect(screen.getByTestId("quick-fixes").textContent).toMatch(/hard/i)
    // The Todo is on the operator's calendar, which is not a member's to read.
    expect(getCalendar).not.toHaveBeenCalled()
  })

  it("adds to the calendar by turning auto-scheduling on alone, and shows the estimate the gateway gave it", async () => {
    // The reply, and every read after it, carry what the gateway filled in.
    const written = { ...view, autoSchedule: true, estimateMin: 30, estimateKind: "default", version: 4 }
    patchTodoSchedule.mockImplementation(async () => {
      getTodoSchedule.mockResolvedValue(written)
      return written
    })
    const page = renderGroup()
    fireEvent.click(await screen.findByTestId("rail-add-to-calendar"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", {
      autoSchedule: true, expectedVersion: 3,
    }))
    page.readTodoAt(4)
    await waitFor(() => expect(screen.getByTestId("rail-schedule-estimate").textContent).toContain("~30mDefault"))
    expect(screen.queryByTestId("rail-add-to-calendar")).toBeNull()
  })

  it("says why a refused write was refused", async () => {
    patchTodoSchedule.mockRejectedValue(new ApiError(400, "fixedStart must be on a 5-minute step"))
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-add-to-calendar"))
    expect((await screen.findByRole("alert")).textContent).toContain("5-minute step")
  })

  it("turns Add to calendar into Open in calendar once a block exists, and opens on the block", async () => {
    const soon = new Date(Date.now() + 86_400_000)
    soon.setUTCHours(10, 0, 0, 0)
    getCalendar.mockResolvedValue(calendarFixture({ blocks: [{
      id: "wb_1", todoId: "TSK-1", title: "Plan", start: soon.toISOString(), end: new Date(soon.getTime() + 3_600_000).toISOString(),
      source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "",
    }] }))
    renderGroup()
    const open = await screen.findByTestId("rail-open-in-calendar")
    expect(open.textContent).toContain("Open in calendar")
    expect(screen.queryByTestId("rail-add-to-calendar")).toBeNull()
    fireEvent.click(open)
    expect(where).toBe("/calendar")
  })

  it("has Open in calendar with the fields when they name the next block, and reads no calendar for it", async () => {
    const start = new Date(Date.now() + 86_400_000).toISOString()
    const end = new Date(Date.now() + 90_000_000).toISOString()
    getTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: true, estimateMin: 60, estimateKind: "confirmed",
      planned: { state: "planned", timeZone: "UTC", atFixedTime: false, removable: 1, blocks: [{ id: "wb_9", start, end, pinned: false, fixed: false, doneMin: 0 }] },
    })
    renderGroup()
    await screen.findByTestId("rail-schedule-estimate")
    fireEvent.click(screen.getByTestId("rail-open-in-calendar"))
    expect([where, focusedBlock]).toEqual(["/calendar", "wb_9"])
    expect(getCalendar).not.toHaveBeenCalled()
  })

  it("passes over a block that has ended since the fields were read", async () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
    const block = (id: string, from: number) => ({ id, start: at(from), end: at(from + 1), pinned: false, fixed: false, doneMin: 0 })
    getTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: true,
      planned: { state: "planned", timeZone: "UTC", atFixedTime: false, removable: 1, blocks: [block("wb_ended", -2), block("wb_next", 24)] },
    })
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-open-in-calendar"))
    expect(focusedBlock).toBe("wb_next")
  })

  it("asks the calendar about a fixed time that no block has been made of yet, which there is nothing to open on", async () => {
    const start = new Date(Date.now() + 86_400_000).toISOString()
    getTodoSchedule.mockResolvedValue({
      ...view, fixedStart: start, fixedDurationMin: 60,
      planned: { state: "planned", timeZone: "UTC", atFixedTime: true, removable: 0, blocks: [{ id: "", start, end: start, pinned: false, fixed: true, doneMin: 0 }] },
    })
    renderGroup()
    await waitFor(() => expect(getCalendar).toHaveBeenCalled())
    expect(screen.queryByTestId("rail-open-in-calendar")).toBeNull()
  })

  it("still offers Add to calendar when the Todo's only blocks are from earlier days", async () => {
    const past = new Date(Date.now() - 3 * 86_400_000)
    getCalendar.mockResolvedValue(calendarFixture({ blocks: [{
      id: "wb_1", todoId: "TSK-1", title: "Plan", start: past.toISOString(), end: new Date(past.getTime() + 3_600_000).toISOString(),
      source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "",
    }] }))
    renderGroup()
    await waitFor(() => expect(getCalendar).toHaveBeenCalled())
    expect(await screen.findByTestId("rail-add-to-calendar")).toBeTruthy()
    expect(screen.queryByTestId("rail-open-in-calendar")).toBeNull()
  })

  it("says the deadline state in words, why, and offers the quick fixes", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, deadlineState: "will_miss", riskReason: "4h left and only 2h free" })
    getDeadlineFixes.mockResolvedValue({
      todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 120, version: 3,
      fixes: [{ kind: "shorten_estimate", estimateMin: 120, state: "on_track", shortfallMin: 0 }],
    })
    applyDeadlineFix.mockResolvedValue({ todoId: "TSK-1", deadlineState: "on_track", riskReason: null, shortfallMin: 0, fixes: [], version: 4 })
    renderGroup()
    expect((await screen.findByTestId("rail-deadline-state")).textContent).toContain("Will miss")
    expect(screen.getByTestId("rail-deadline-state").textContent).toContain("4h left and only 2h free")
    fireEvent.click(await screen.findByRole("button", { name: /Shorten estimate to 2h/ }))
    await waitFor(() => expect(applyDeadlineFix).toHaveBeenCalledWith("TSK-1", expect.objectContaining({ kind: "shorten_estimate", estimateMin: 120 })))
    expect((await screen.findByRole("status")).textContent).toContain("Now: On track")
  })
})

/* ── The Planned line (plan call C62) ─────────────────────────────────────────── */

const block = (id: string, start: string, end: string, more: object = {}) => ({ id, start, end, pinned: false, fixed: false, doneMin: 0, ...more })
const planned = (blocks: ReturnType<typeof block>[], more: object = {}) =>
  ({ state: "planned" as const, timeZone: "Europe/London", blocks, atFixedTime: false, removable: blocks.length, ...more })
const notScheduled = (why: string, text: string) => ({ state: "not_scheduled" as const, why: why as never, text })

describe("the Planned line", () => {
  it("gives the Todo's blocks in the calendar's zone, the next first and the rest on request, apart from the dates", async () => {
    getTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: true,
      planned: planned([
        block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z"),
        block("b2", "2026-12-17T14:00:00.000Z", "2026-12-17T15:00:00.000Z"),
        block("b3", "2026-12-18T14:00:00.000Z", "2026-12-18T15:00:00.000Z"),
      ]),
    })
    renderGroup()
    const line = await screen.findByTestId("rail-planned")
    expect(line.textContent).toContain("Planned")
    expect(line.textContent).toContain("Wed 16 Dec, 09:00 to 09:30")
    expect(line.textContent).toContain("and 2 more")
    expect(screen.queryByTestId("rail-planned-all")).toBeNull()
    // It is not in the group's dates, which limit the plan and are not the plan.
    expect(screen.getByTestId("dates").contains(line)).toBe(false)
    fireEvent.click(screen.getByTestId("rail-planned-more"))
    expect(screen.getByTestId("rail-planned-all").textContent).toContain("Thu 17 Dec, 14:00 to 15:00")
    expect(screen.getByTestId("rail-planned-all").textContent).toContain("Fri 18 Dec, 14:00 to 15:00")
  })

  it("reads the times in the calendar's zone, not the reader's", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z")], { timeZone: "America/New_York" }) })
    renderGroup()
    expect((await screen.findByTestId("rail-planned-blocks")).textContent).toContain("Wed 16 Dec, 04:00 to 04:30")
  })

  it.each([
    ["auto_off", "Auto-schedule is off"],
    ["calendar_off", "the calendar is turned off"],
    ["sprint_not_started", "its sprint hasn't started"],
    ["needs_estimate", "it needs an estimate"],
    ["no_free_time", "no free time before the plan ends"],
    ["beyond_horizon", "not planned yet: it is due after the plan ends"],
    ["no_schedule", "its schedule has no hours"],
    ["no_single_slot", "no single slot is long enough"],
    ["waiting", "it is being planned now"],
  ])("says Not scheduled, and why: %s", async (why, text) => {
    getTodoSchedule.mockResolvedValue({ ...view, planned: notScheduled(why, text) })
    renderGroup()
    expect((await screen.findByTestId("rail-planned-none")).textContent).toBe(`Not scheduled: ${text}`)
  })

  it("says what is still to place", async () => {
    getTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: true,
      planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T10:00:00.000Z")], { rest: { min: 120, why: "no_free_time", text: "no free time before the plan ends" } }),
    })
    renderGroup()
    expect((await screen.findByTestId("rail-planned-rest")).textContent).toBe("2h not placed: no free time before the plan ends")
  })

  it("has no line when the gateway has none to give", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, planned: null })
    renderGroup()
    await screen.findByTestId("rail-schedule-estimate")
    expect(screen.queryByTestId("rail-planned")).toBeNull()
  })

  it("takes the Todo off the calendar in one request, and offers Undo, which puts it back", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z")]) })
    patchTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: false, version: 4, changeId: "chg_1", planned: notScheduled("auto_off", "Auto-schedule is off"),
    })
    undoChange.mockResolvedValue({})
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-planned-remove"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { removeFromCalendar: true, expectedVersion: 3 }))
    expect((await screen.findByTestId("rail-planned-undo")).textContent).toBe("Taken off the calendar.Undo")
    fireEvent.click(screen.getByText("Undo"))
    await waitFor(() => expect(undoChange).toHaveBeenCalledWith("chg_1"))
    await waitFor(() => expect(screen.queryByTestId("rail-planned-undo")).toBeNull())
  })

  it("offers Undo for Auto-schedule turned off from its switch, which takes the blocks with it", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z")]) })
    patchTodoSchedule.mockResolvedValue({ ...view, autoSchedule: false, version: 4, changeId: "chg_2", planned: notScheduled("auto_off", "Auto-schedule is off") })
    renderGroup()
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-schedule this Todo" }))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { autoSchedule: false, expectedVersion: 3 }))
    expect((await screen.findByTestId("rail-planned-undo")).textContent).toBe("Auto-schedule turned off.Undo")
  })

  it("turns Auto-schedule on again with Schedule it", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, planned: notScheduled("auto_off", "Auto-schedule is off") })
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-planned-schedule"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { autoSchedule: true, expectedVersion: 3 }))
    // It replaces the older Add to calendar, which did the same.
    expect(screen.queryByTestId("rail-add-to-calendar")).toBeNull()
  })

  it("has no Remove for a Todo at its fixed time, and says where to change it", async () => {
    getTodoSchedule.mockResolvedValue({
      ...view, fixedStart: "2026-12-16T09:00:00.000Z", fixedDurationMin: 30,
      planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z", { fixed: true })], { atFixedTime: true }),
    })
    renderGroup()
    const line = await screen.findByTestId("rail-planned")
    expect(line.textContent).toContain("At its fixed time:Wed 16 Dec, 09:00 to 09:30")
    expect(line.textContent).toContain("Change it under Fixed time.")
    expect(screen.queryByTestId("rail-planned-remove")).toBeNull()
    expect(screen.queryByTestId("rail-planned-schedule")).toBeNull()
  })

  it("has no Remove when no block has yet to start", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z")], { removable: 0 }) })
    renderGroup()
    await screen.findByTestId("rail-planned")
    expect(screen.queryByTestId("rail-planned-remove")).toBeNull()
  })

  it("is read-only for a viewer: the line, and nothing to press", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, planned: notScheduled("auto_off", "Auto-schedule is off") })
    renderGroup(memberCapabilities("viewer", true))
    expect((await screen.findByTestId("rail-planned-none")).textContent).toContain("Auto-schedule is off")
    expect(screen.queryByTestId("rail-planned-schedule")).toBeNull()
    expect(screen.queryByTestId("rail-planned-remove")).toBeNull()
  })

  it("reads the line again when it is asked to, with no reload", async () => {
    getTodoSchedule.mockResolvedValueOnce({ ...view, autoSchedule: true, planned: notScheduled("waiting", "it is being planned now") })
    getTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, planned: planned([block("b1", "2026-12-16T09:00:00.000Z", "2026-12-16T09:30:00.000Z")]) })
    const { queryClient } = renderGroup()
    expect((await screen.findByTestId("rail-planned-none")).textContent).toContain("it is being planned now")
    await queryClient.invalidateQueries({ queryKey: ["work-item"], predicate: (query) => query.queryKey[2] === "schedule" })
    expect((await screen.findByTestId("rail-planned-blocks")).textContent).toContain("Wed 16 Dec, 09:00 to 09:30")
  })
})

describe("the preferred time", () => {
  it("is None for a Todo with none, and reads as the calendar aims at it for one with", async () => {
    renderGroup()
    expect((await screen.findByTestId("rail-schedule-preferred")).textContent).toBe("Preferred timeNone")
  })

  it("reads around the time and how far it may move", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, preferredTime: "12:30", preferredFlexMin: 60 })
    renderGroup()
    expect((await screen.findByTestId("rail-schedule-preferred")).textContent).toBe("Preferred timearound 12:30, give or take 1 hour")
    cleanup()
    getTodoSchedule.mockResolvedValue({ ...view, preferredTime: "07:00", preferredFlexMin: 1440 })
    renderGroup()
    expect((await screen.findByTestId("rail-schedule-preferred")).textContent).toBe("Preferred timeAny time that day")
  })

  it("takes any time that day with no time of day: no time field, Save is open and sends the neutral clock", async () => {
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-schedule-preferred"))
    expect(screen.getByTestId("schedule-preferred-save").getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(screen.getByTestId("schedule-preferred-flex-1440"))
    expect(screen.queryByTestId("schedule-preferred-time")).toBeNull()
    expect(screen.getByTestId("schedule-preferred-save").getAttribute("aria-disabled")).not.toBe("true")
    fireEvent.click(screen.getByTestId("schedule-preferred-save"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { preferredTime: "00:00", preferredFlexMin: 1440, expectedVersion: 3 }))
  })

  it("opens a saved any time with none shown, and asks for a time again once it is moved to an hour", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, preferredTime: "00:00", preferredFlexMin: 1440 })
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-schedule-preferred"))
    expect(screen.queryByTestId("schedule-preferred-time")).toBeNull()
    fireEvent.click(screen.getByTestId("schedule-preferred-flex-60"))
    expect((screen.getByTestId("schedule-preferred-time") as HTMLInputElement).value).toBe("")
    expect(screen.getByTestId("schedule-preferred-save").getAttribute("aria-disabled")).toBe("true")
  })

  it("is saved with the time and how far it may move, an hour unless another is chosen", async () => {
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-schedule-preferred"))
    expect(screen.getByTestId("schedule-preferred-save").getAttribute("aria-disabled")).toBe("true")
    expect(screen.queryByTestId("schedule-preferred-clear")).toBeNull()
    fireEvent.change(screen.getByTestId("schedule-preferred-time"), { target: { value: "12:30" } })
    fireEvent.click(screen.getByTestId("schedule-preferred-save"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { preferredTime: "12:30", preferredFlexMin: 60, expectedVersion: 3 }))
  })

  it("takes any of the four, and says what it clears", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, fixedStart: "2026-12-16T09:00:00.000Z", fixedDurationMin: 30 })
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-schedule-preferred"))
    expect(screen.getByTestId("schedule-picker-preferred").textContent).toContain("Saving a preferred time clears the fixed time.")
    fireEvent.change(screen.getByTestId("schedule-preferred-time"), { target: { value: "13:00" } })
    fireEvent.click(screen.getByTestId("schedule-preferred-flex-120"))
    fireEvent.click(screen.getByTestId("schedule-preferred-save"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { preferredTime: "13:00", preferredFlexMin: 120, expectedVersion: 3 }))
  })

  it("is cleared, and the fixed time's picker says it clears the preferred one", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, preferredTime: "12:30", preferredFlexMin: 30 })
    renderGroup()
    fireEvent.click(await screen.findByTestId("rail-schedule-fixed"))
    expect(screen.getByTestId("schedule-picker-fixed").textContent).toContain("Saving a fixed time clears the preferred time.")
    fireEvent.click(screen.getByTestId("rail-schedule-fixed"))
    fireEvent.click(await screen.findByTestId("rail-schedule-preferred"))
    fireEvent.click(screen.getByTestId("schedule-preferred-clear"))
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { preferredTime: null, expectedVersion: 3 }))
  })

  it("is read-only for a viewer, and says where a block went that was outside its window", async () => {
    getTodoSchedule.mockResolvedValue({
      ...view, autoSchedule: true, preferredTime: "12:30", preferredFlexMin: 60,
      planned: planned([block("b1", "2026-12-16T15:00:00.000Z", "2026-12-16T15:30:00.000Z")], { preferredNote: "No room around 12:30 on Wed; placed at 15:00" }),
    })
    renderGroup(memberCapabilities("viewer", true))
    expect((await screen.findByTestId("rail-planned-preferred")).textContent).toBe("No room around 12:30 on Wed; placed at 15:00")
    expect(screen.queryAllByRole("button")).toEqual([])
  })
})

describe("the repeat that made the Todo", () => {
  const repeat = { seriesId: "ser_1", owner: "@operator", rule: { freq: "daily" as const, interval: 1 }, fixedTime: "09:00", paused: false, endsOn: null }

  it("says that it repeats, with the pattern and the time, once, and opens the repeat", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, repeat })
    renderGroup()
    const line = await screen.findByTestId("rail-repeat")
    expect(screen.getAllByTestId("rail-repeat")).toHaveLength(1)
    expect(line.textContent).toBe("Repeats every day at 09:00")
    fireEvent.click(line)
    await waitFor(() => expect(where).toBe("/calendar"))
    expect(focused).toBe("ser_1")
  })

  it.each([
    [{ freq: "weekly" as const, interval: 1, days: ["mon" as const, "wed" as const, "fri" as const] }, null, false, "Repeats every Mon, Wed and Fri"],
    [{ freq: "weekly" as const, interval: 2, days: ["tue" as const] }, "18:30", true, "Repeats every 2 weeks on Tue at 18:30 (paused)"],
    [{ freq: "monthly" as const, interval: 1, monthDay: 1 }, null, false, "Repeats every month on the 1st"],
  ])("reads %j", async (rule, fixedTime, paused, text) => {
    getTodoSchedule.mockResolvedValue({ ...view, repeat: { ...repeat, rule, fixedTime, paused } })
    renderGroup()
    expect((await screen.findByTestId("rail-repeat")).textContent).toBe(text)
  })

  it("says around a time for a repeat that has a preferred time and no fixed one", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, repeat: { ...repeat, fixedTime: null, preferredTime: "12:30", preferredFlexMin: 60 } })
    renderGroup()
    expect((await screen.findByTestId("rail-repeat")).textContent).toBe("Repeats every day around 12:30")
  })

  it.each([[false], [true]])("is shown with auto-schedule %s, and before the rows the rail scrolls below it", async (autoSchedule) => {
    getTodoSchedule.mockResolvedValue({ ...view, autoSchedule, repeat })
    renderGroup()
    const line = await screen.findByTestId("rail-repeat")
    for (const later of ["rail-schedule-estimate", "rail-schedule-auto"]) {
      expect(line.compareDocumentPosition(await screen.findByTestId(later)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it("is not on the page of a Todo no repeat made, or one whose repeat the reader may not see", async () => {
    getTodoSchedule.mockResolvedValue({ ...view, repeat: null })
    renderGroup()
    await screen.findByTestId("rail-schedule-estimate")
    expect(screen.queryByTestId("rail-repeat")).toBeNull()
  })
})
