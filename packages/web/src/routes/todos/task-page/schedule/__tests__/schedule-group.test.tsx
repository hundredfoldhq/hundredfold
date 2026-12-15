import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { memberCapabilities, OPERATOR_CAPABILITIES, type TodoCapabilities } from "@/lib/todo-capabilities"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { calendarFixture } from "@/routes/calendar/__tests__/fixtures"
import { resetCalendarUi } from "@/routes/calendar/calendar-store"
import { ScheduleGroup } from "../schedule-group"

const getFeatures = vi.fn()
const getTodoSchedule = vi.fn()
const patchTodoSchedule = vi.fn()
const getCalendar = vi.fn()
const getDeadlineFixes = vi.fn()
const applyDeadlineFix = vi.fn()

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: (...args: unknown[]) => getCalendar(...args),
  getDeadlineFixes: (...args: unknown[]) => getDeadlineFixes(...args),
  applyDeadlineFix: (...args: unknown[]) => applyDeadlineFix(...args),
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

let where = ""
function Where() {
  where = useLocation().pathname
  return null
}

const view: TodoScheduleWire = {
  todoId: "TSK-1", owner: "@operator", estimateMin: null, estimateKind: null, progressMin: 0, remainingMin: null,
  autoSchedule: false, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
  fixedStart: null, fixedDurationMin: null, version: 3,
}

const detail = { workItem: { id: "TSK-1", version: 3, dueAt: null } } as unknown as WorkItemDetailWire

function renderGroup(caps: TodoCapabilities = OPERATOR_CAPABILITIES) {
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
  const { rerender } = render(group(detail))
  /** The page reads the Todo again at the version a write left it. */
  return { readTodoAt: (version: number) => rerender(group({ workItem: { ...detail.workItem, version } } as WorkItemDetailWire)) }
}

beforeEach(() => {
  vi.clearAllMocks()
  getFeatures.mockResolvedValue({ calendarEnabled: true })
  getTodoSchedule.mockResolvedValue(view)
  getCalendar.mockResolvedValue(calendarFixture())
  getDeadlineFixes.mockResolvedValue({ todoId: "TSK-1", deadlineState: "will_miss", riskReason: null, shortfallMin: 120, fixes: [], version: 3 })
  resetCalendarUi()
  patchTodoSchedule.mockResolvedValue({ ...view, autoSchedule: true, estimateMin: 30, estimateKind: "default", version: 4 })
})

describe("the rail's Schedule group", () => {
  it("is the two dates alone with the calendar off, and asks the schedule route nothing", async () => {
    getFeatures.mockResolvedValue({ calendarEnabled: false })
    renderGroup()
    await waitFor(() => expect(getFeatures).toHaveBeenCalled())
    expect(screen.getByTestId("dates")).toBeTruthy()
    expect(screen.queryByTestId("rail-schedule-estimate")).toBeNull()
    expect(getTodoSchedule).not.toHaveBeenCalled()
  })

  it("is the two dates alone for a board member, whatever the switch says", async () => {
    renderGroup(memberCapabilities("collaborator", false))
    expect(screen.getByTestId("dates")).toBeTruthy()
    expect(getFeatures).not.toHaveBeenCalled()
    expect(getTodoSchedule).not.toHaveBeenCalled()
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
