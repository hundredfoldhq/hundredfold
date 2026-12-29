import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"

/* The rail's verdict as the page assembles it: the Todo's own query, the shared tree query, and the cache writes
 * that happen around them. Cache writes must not make an old verdict look new. */

const calls = vi.hoisted(() => ({ detail: vi.fn(), tree: vi.fn(), sessions: vi.fn() }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getWorkItem: calls.detail, listWorkItemSessions: calls.sessions } }
})
// The real queryFn stamps `fetchedAt`; the mock stands in for the network under it.
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), authFetch: (url: string) => calls.tree(url) }))

import { useTodoById } from "../use-todos"
import { useTodoSessions } from "../task-page/use-todo-sessions"
import { freshestDispatch } from "../task-page/dispatch-verdict"
import { invalidateTodoCaches, mergeTodoIntoCaches } from "../todo-edit-request"

const ALLOWED = { allowed: true } as const
const HELD = { allowed: false, code: "TODO_ALREADY_EXECUTING", sessionId: "s1", reason: "held" } as const
const detailOf = (dispatch: TodoDispatchWire, version = 1) =>
  ({ workItem: { id: "TSK-1", version, status: "backlog", assignee: "ada" }, spendUsd: 0, events: [], dispatch }) as unknown as WorkItemDetailWire
const treeResponse = (dispatch: TodoDispatchWire) =>
  ({ ok: true, status: 200, json: async () => ({ roots: [], detached: [], dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } } satisfies Partial<SessionTreeWire>) })

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => {
    const detail = useTodoById("TSK-1")
    const sessions = useTodoSessions("TSK-1", detail.data?.workItem)
    return { verdict: freshestDispatch(detail.data ?? undefined, sessions.tree), loaded: !!detail.data && !!sessions.tree }
  }, { wrapper })
  return { client, hook }
}

beforeEach(() => {
  vi.clearAllMocks()
  calls.sessions.mockResolvedValue([])
})

describe("the rail's Dispatch verdict against cache writes", () => {
  it("keeps the tree's newer answer when an event on ANOTHER Todo is merged into the caches", async () => {
    calls.detail.mockResolvedValue(detailOf(ALLOWED))
    calls.tree.mockResolvedValue(treeResponse(HELD))
    const { client, hook } = mount()
    await waitFor(() => expect(hook.result.current.loaded).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 5))
    // The tree started after the Todo did in this ordering only if it was read again: read it again now.
    calls.tree.mockResolvedValue(treeResponse(HELD))
    await act(() => client.invalidateQueries({ queryKey: ["work-item-sessions", "TSK-1"] }))
    await waitFor(() => expect(hook.result.current.verdict).toEqual(HELD))

    act(() => mergeTodoIntoCaches(client, { id: "TSK-999", version: 5 }))

    expect(hook.result.current.verdict).toEqual(HELD)
  })

  it("keeps the Todo's newer answer when a slower tree read, started earlier, lands after the Todo's refetch", async () => {
    calls.detail.mockResolvedValue(detailOf(HELD))
    let landTree: (value: unknown) => void = () => {}
    calls.tree.mockImplementation(() => new Promise((resolve) => { landTree = resolve }))
    const { client, hook } = mount()
    await waitFor(() => expect(hook.result.current.verdict).toEqual(HELD))

    // The Todo is reassigned: its refetch (a later request) says Dispatch would start, then the older tree read lands.
    await new Promise((resolve) => setTimeout(resolve, 5))
    calls.detail.mockResolvedValue(detailOf(ALLOWED, 2))
    await act(() => invalidateTodoCaches(client, "TSK-1"))
    await waitFor(() => expect(hook.result.current.verdict).toEqual(ALLOWED))
    await act(async () => { landTree(treeResponse(HELD)); await new Promise((resolve) => setTimeout(resolve, 5)) })

    expect(hook.result.current.verdict).toEqual(ALLOWED)
  })

  it("keeps the verdict's age through a local merge of this Todo's own save, so the tree still wins over it", async () => {
    calls.detail.mockResolvedValue(detailOf(ALLOWED))
    calls.tree.mockResolvedValue(treeResponse(ALLOWED))
    const { client, hook } = mount()
    await waitFor(() => expect(hook.result.current.loaded).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 5))
    calls.tree.mockResolvedValue(treeResponse(HELD))
    await act(() => client.invalidateQueries({ queryKey: ["work-item-sessions", "TSK-1"] }))
    await waitFor(() => expect(hook.result.current.verdict).toEqual(HELD))

    act(() => mergeTodoIntoCaches(client, { id: "TSK-1", version: 2, title: "Renamed" }))

    expect(hook.result.current.verdict).toEqual(HELD)
  })
})
