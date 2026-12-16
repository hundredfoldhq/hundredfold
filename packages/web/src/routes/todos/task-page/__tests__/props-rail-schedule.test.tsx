import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import { PropsRail } from "../props-rail"

const getFeatures = vi.fn()
const getTodoSchedule = vi.fn()

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: async () => null,
  getDeadlineFixes: async () => ({ fixes: [] }),
}))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getFeatures: () => getFeatures(),
      getWorkItemTree: async () => ({ tree: { root: null } }),
    },
  }
})
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: (...args: unknown[]) => getTodoSchedule(...args),
  patchTodoSchedule: vi.fn(),
  getCalendarSchedules: async () => [],
}))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))

function detailOf(id: string, dueAt: string): WorkItemDetailWire {
  return {
    workItem: {
      id, version: 1, title: id, body: null, status: "backlog", department: null, assignee: null, priority: 2,
      rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator",
      parentId: null, rootId: id, depth: 0, dueAt, dueDateOnly: true,
      createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null,
    },
    spendUsd: 0,
    events: [],
  } as unknown as WorkItemDetailWire
}

function rail(detail: WorkItemDetailWire) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PropsRail detail={detail} byName={new Map()} departments={[]} />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  getFeatures.mockResolvedValue({ calendarEnabled: false })
})

describe("the rail's Schedule section across Todos", () => {
  it("keeps one Schedule section, showing the due date of the Todo now open", async () => {
    const { rerender } = render(rail(detailOf("TSK-1", "2026-03-10T00:00:00.000Z")))
    await waitFor(() => expect(getFeatures).toHaveBeenCalled())
    expect(screen.getAllByTestId("rail-schedule")).toHaveLength(1)
    expect(screen.getByTestId("rail-due").textContent).toContain("Due Mar 10")

    rerender(rail(detailOf("TSK-2", "2026-03-11T00:00:00.000Z")))
    expect(screen.getAllByTestId("rail-schedule")).toHaveLength(1)
    expect(screen.getByTestId("rail-due").textContent).toContain("Due Mar 11")

    rerender(rail(detailOf("TSK-3", "2026-03-12T00:00:00.000Z")))
    expect(screen.getAllByTestId("rail-schedule")).toHaveLength(1)
    expect(screen.getByTestId("rail-due").textContent).toContain("Due Mar 12")
  })
})
