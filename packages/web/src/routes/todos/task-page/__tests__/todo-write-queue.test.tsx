import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import { useTodoSchedule } from "../schedule/use-todo-schedule"
import { useQueuedTodoEdit } from "../todo-write-queue"

const updateWorkItem = vi.fn()
const patchTodoSchedule = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { updateWorkItem: (...args: unknown[]) => updateWorkItem(...args) } }
})
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ owner: "@operator", version: 3 }),
  patchTodoSchedule: (...args: unknown[]) => patchTodoSchedule(...args),
  getCalendarSchedules: async () => [],
}))

const item = { id: "TSK-1", version: 3, title: "t", body: "", assignee: null, department: null, priority: 1 }
const detail = { workItem: item } as unknown as WorkItemDetailWire

describe("one Todo's versioned writes", () => {
  it("holds a schedule write until the date write before it has answered, then names the version that left", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(["work-item", "TSK-1"], detail)
    let answer: (value: unknown) => void = () => {}
    updateWorkItem.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    patchTodoSchedule.mockResolvedValue({ owner: "@operator", version: 5 })
    const refused = vi.fn()
    const { result } = renderHook(
      () => ({ edit: useQueuedTodoEdit("TSK-1", refused), schedule: useTodoSchedule(detail, true) }),
      { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> },
    )

    act(() => {
      result.current.edit({ todoId: "TSK-1", patch: { dueAt: "2026-12-22" }, version: 3 })
      result.current.schedule.save({ dailyCapMin: 60 })
    })
    await waitFor(() => expect(updateWorkItem).toHaveBeenCalledTimes(1))
    expect(patchTodoSchedule).not.toHaveBeenCalled()

    await act(async () => { answer({ workItem: { ...item, version: 4 }, replayed: false }) })
    await waitFor(() => expect(patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { dailyCapMin: 60, expectedVersion: 4 }))
    expect(refused).not.toHaveBeenCalled()
  })
})
