import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { memberCapabilities, OPERATOR_CAPABILITIES, type TodoCapabilities } from "@/lib/todo-capabilities"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { ScheduleGroup } from "../schedule-group"

const getFeatures = vi.fn()
const getTodoSchedule = vi.fn()
const patchTodoSchedule = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getFeatures: () => getFeatures() } }
})
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: (...args: unknown[]) => getTodoSchedule(...args),
  patchTodoSchedule: (...args: unknown[]) => patchTodoSchedule(...args),
  getCalendarSchedules: async () => [],
}))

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
        <ScheduleGroup detail={shown}><div data-testid="dates">dates</div></ScheduleGroup>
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
})
