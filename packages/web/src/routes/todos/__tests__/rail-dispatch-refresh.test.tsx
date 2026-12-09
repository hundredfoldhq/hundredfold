import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, renderHook, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"
import type { WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"

/* The rail reads Dispatch's verdict from the Todo's sessions tree. That tree must follow the Todo itself: a Todo
 * event (a start date passing, a status move from elsewhere) and the status mutation both refresh it, or the rail
 * keeps a held line, or a Dispatch button, the gateway no longer stands behind. */

const { tree, setWorkItemStatus, gateway } = vi.hoisted(() => ({
  tree: { value: undefined as unknown },
  setWorkItemStatus: vi.fn(),
  gateway: { listener: undefined as ((event: string, payload: unknown) => void) | undefined },
}))

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connectionSeq: 1,
    subscribe: (next: (event: string, payload: unknown) => void) => {
      const typedNext = next as unknown as GatewayEventListener
      gateway.listener = (event, payload) => typedNext({ event, payload } as GatewayEvent)
      return () => { gateway.listener = undefined }
    },
  }),
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: { ...actual.api, listWorkItemSessions: () => Promise.resolve([]), setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args) },
  }
})
vi.mock("@/lib/session-tree-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-tree-api")>()
  return { ...actual, getWorkItemSessionTree: () => Promise.resolve(tree.value) }
})

import { PropsRail } from "../task-page/props-rail"
import { useTodoSessions } from "../task-page/use-todo-sessions"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import { useSetWorkItemStatus } from "../use-todos"

function detail(): WorkItemDetailWire {
  const workItem = {
    id: "TSK-12", version: 1, title: "Item", body: null, status: "backlog", department: "platform",
    assignee: "builder", priority: 2, rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null,
  } as WorkItemFullWire
  return { workItem, spendUsd: 0, events: [], comments: { comments: [], total: 0 } } as unknown as WorkItemDetailWire
}

const treeWith = (dispatch: unknown) =>
  ({ roots: [], detached: [], dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } })

const HELD = { allowed: false, code: "TODO_START_DATE_AHEAD", reason: "held TODO_START_DATE_AHEAD" }

function Rail() {
  useQueryInvalidation()
  const d = detail()
  const { railSession, idleSession, tree: sessionTree } = useTodoSessions(d.workItem.id, d.workItem)
  return <PropsRail detail={d} byName={new Map()} departments={[]} railSession={railSession} idleSession={idleSession} sessionTree={sessionTree} onDispatch={() => {}} />
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><Rail /></MemoryRouter></QueryClientProvider>)
  return client
}

beforeEach(() => vi.clearAllMocks())

describe("the rail's Dispatch verdict follows the Todo", () => {
  it("clears the held line after a Todo event, without a reload", async () => {
    tree.value = treeWith(HELD)
    mount()
    expect((await screen.findByTestId("rail-dispatch-held")).textContent).toContain("held TODO_START_DATE_AHEAD")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()

    tree.value = treeWith({ allowed: true })
    act(() => gateway.listener?.("company:changed", {
      entity: "todo", action: "updated", id: "TSK-12", version: 2, value: { id: "TSK-12", version: 2, status: "backlog" },
    }))

    await waitFor(() => expect(screen.getByTestId("rail-dispatch")).toBeTruthy(), { timeout: 4_000 })
    expect(screen.queryByTestId("rail-dispatch-held")).toBeNull()
  })

  it("stops offering Dispatch once the status mutation settles on done", async () => {
    tree.value = treeWith({ allowed: true })
    const client = mount()
    expect(await screen.findByTestId("rail-dispatch")).toBeTruthy()

    tree.value = treeWith({ allowed: false, code: "TODO_DONE", reason: "TSK-12 is done" })
    setWorkItemStatus.mockResolvedValue({ workItem: { id: "TSK-12", version: 2, status: "done" }, escalated: false })
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSetWorkItemStatus(), { wrapper })
    act(() => result.current.mutate({ id: "TSK-12", status: "done" }))

    await waitFor(() => expect(screen.getByTestId("rail-dispatch-held").textContent).toContain("is done"))
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })
})
