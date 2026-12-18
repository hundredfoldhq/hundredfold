import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ tree: vi.fn(), sessions: vi.fn() }))
vi.mock("@/lib/session-tree-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/session-tree-api")>()), getWorkItemSessionTree: calls.tree }))
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { listWorkItemSessions: calls.sessions } }))

import { useTodoSessions } from "../task-page/use-todo-sessions"

const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>

describe("the Todo's session tree", () => {
  it("is read once however the Todo is given to somebody, since the Dispatch verdict rides on the Todo itself", async () => {
    calls.sessions.mockResolvedValue([])
    calls.tree.mockResolvedValue({ dispatch: { allowed: true } })
    const { result, rerender } = renderHook(({ assignee }) => useTodoSessions("TSK-1", { status: "backlog", assignee }), { wrapper, initialProps: { assignee: null as string | null } })
    await waitFor(() => expect(result.current.tree).toEqual({ dispatch: { allowed: true } }))
    rerender({ assignee: "ada" })
    // The tree stays on screen across the change rather than blanking while it is read again.
    expect(result.current.tree).toEqual({ dispatch: { allowed: true } })
    expect(result.current.treeUpdatedAt).toBeGreaterThan(0)
    expect(calls.tree).toHaveBeenCalledTimes(1)
  })
})
