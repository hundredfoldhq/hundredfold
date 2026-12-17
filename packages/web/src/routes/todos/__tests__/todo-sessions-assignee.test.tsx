import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ tree: vi.fn(), sessions: vi.fn() }))
vi.mock("@/lib/session-tree-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/session-tree-api")>()), getWorkItemSessionTree: calls.tree }))
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { listWorkItemSessions: calls.sessions } }))

import { useTodoSessions } from "../task-page/use-todo-sessions"

const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>

describe("what Dispatch would do, read from the session tree", () => {
  it("is read again once the Todo is given to somebody, since whom it starts decides whether Dispatch starts anything", async () => {
    calls.sessions.mockResolvedValue([])
    calls.tree.mockResolvedValueOnce({ dispatch: { allowed: false } }).mockResolvedValue({ dispatch: { allowed: true } })
    const { result, rerender } = renderHook(({ assignee }) => useTodoSessions("TSK-1", { status: "backlog", assignee }), { wrapper, initialProps: { assignee: null as string | null } })
    await waitFor(() => expect(result.current.tree).toEqual({ dispatch: { allowed: false } }))
    rerender({ assignee: "ada" })
    await waitFor(() => expect(result.current.tree).toEqual({ dispatch: { allowed: true } }))
    expect(calls.tree).toHaveBeenCalledTimes(2)
  })
})
