import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { LinkedSessionWire, WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"

/* The gateway's answer (`tree.dispatch`) decides whether Dispatch shows. When it names the assignee's idle session,
 * the rail's held-by line offers Resume. `idleBetweenTurnsSession` finds which session that is.
 * The gateway refuses Dispatch (409) on an executing Todo whose assignee has a
 * session idle between turns, because that session can be messaged. The rail used
 * to offer the button anyway. A session the operator stopped keeps `idle` but takes
 * no message, and for that one the gateway starts the Todo, so Dispatch stays. */

const { sessions, tree, navigate } = vi.hoisted(() => ({ sessions: { value: [] as unknown[] }, tree: { value: undefined as unknown }, navigate: vi.fn() }))

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom")
  return { ...actual, useNavigate: () => navigate }
})
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listWorkItemSessions: () => Promise.resolve(sessions.value) } }
})
vi.mock("@/lib/session-tree-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-tree-api")>()
  return { ...actual, getWorkItemSessionTree: () => Promise.resolve(tree.value) }
})

import { PropsRail } from "../task-page/props-rail"
import { idleBetweenTurnsSession, useTodoSessions } from "../task-page/use-todo-sessions"

function detail(over: Partial<WorkItemFullWire> = {}): WorkItemDetailWire {
  const workItem = {
    id: "TSK-12", version: 1, title: "Item", body: null, status: "executing", department: "platform",
    assignee: "builder", priority: 2, rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null, ...over,
  } as WorkItemFullWire
  return { workItem, spendUsd: 0, events: [], comments: { comments: [], total: 0 } } as unknown as WorkItemDetailWire
}

const session = (id: string, over: Partial<LinkedSessionWire> = {}): LinkedSessionWire =>
  ({ id, employee: "builder", status: "idle", workItemRole: "execute", ...over })

function Rail({ d, onDispatch }: { d: WorkItemDetailWire; onDispatch: () => void }) {
  const { railSession, idleSession, tree: sessionTree } = useTodoSessions(d.workItem.id, d.workItem)
  return <PropsRail detail={d} byName={new Map()} departments={[]} railSession={railSession} idleSession={idleSession} sessionTree={sessionTree} onDispatch={onDispatch} />
}

/** The gateway's Dispatch answer, as the tree carries it: refused naming the idle session, or allowed. */
function treeWith(dispatch: unknown) {
  return { roots: [], detached: [], dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } }
}

async function mountRail(list: LinkedSessionWire[], d = detail(), dispatch: unknown = { allowed: false, code: "TODO_ALREADY_EXECUTING", sessionId: "s-idle", reason: "held" }) {
  sessions.value = list
  tree.value = treeWith(dispatch)
  const onDispatch = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><Rail d={d} onDispatch={onDispatch} /></MemoryRouter></QueryClientProvider>)
  await waitFor(() => expect(screen.queryByTestId("rail-resume") ?? screen.queryByTestId("rail-dispatch")).toBeTruthy())
  return onDispatch
}

beforeEach(() => navigate.mockReset())

describe("the rail on an executing Todo whose assignee is idle between turns", () => {
  it("offers Resume instead of a Dispatch the gateway would refuse", async () => {
    const onDispatch = await mountRail([session("s-idle")])

    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
    const resume = screen.getByTestId("rail-resume")
    expect(resume.getAttribute("data-session-id")).toBe("s-idle")
    expect(resume.getAttribute("title")).toContain("idle between turns")
    fireEvent.click(resume)
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    expect(JSON.stringify(navigate.mock.calls[0])).toContain("s-idle")
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it("keeps Dispatch when the operator stopped that session: it takes no message", async () => {
    const onDispatch = await mountRail([session("s-stopped", { stopped: true })], detail(), { allowed: true })

    expect(screen.queryByTestId("rail-resume")).toBeNull()
    fireEvent.click(screen.getByTestId("rail-dispatch"))
    expect(onDispatch).toHaveBeenCalledTimes(1)
  })

  it("keeps Dispatch when the Todo is not executing, or the idle session is not the assignee's", async () => {
    await mountRail([session("s-idle")], detail({ status: "backlog" }), { allowed: true })
    expect(screen.queryByTestId("rail-resume")).toBeNull()
    expect(screen.getByTestId("rail-dispatch")).toBeTruthy()
  })
})

describe("idleBetweenTurnsSession mirrors the gateway's Dispatch check", () => {
  const executing = { status: "executing", assignee: "builder" }

  it("counts the newest idle attempt of the assignee", () => {
    expect(idleBetweenTurnsSession(executing, [session("a")])?.id).toBe("a")
  })

  it("ignores a stopped, archived, reassigned, errored or Dispatcher-only session", () => {
    expect(idleBetweenTurnsSession(executing, [session("a", { stopped: true })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a", { archivedAt: "2026-07-20T08:00:00.000Z" })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a", { employee: "someone-else" })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a", { status: "error" })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a", { employee: "todo-dispatcher" })])).toBeUndefined()
  })

  it("looks past a newer Dispatcher to the assignee's idle session, the way the gateway does", () => {
    const list = [session("dispatcher", { employee: "todo-dispatcher" }), session("worker")]
    expect(idleBetweenTurnsSession(executing, list)?.id).toBe("worker")
  })

  it("does not read a review or consult link as the producer, and leaves a live worker to the existing rule", () => {
    expect(idleBetweenTurnsSession(executing, [session("a", { workItemRole: "review" })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a", { workItemRole: "consult" })])).toBeUndefined()
    expect(idleBetweenTurnsSession(executing, [session("a"), session("b", { status: "running" })])).toBeUndefined()
    expect(idleBetweenTurnsSession({ status: "in_review", assignee: "builder" }, [session("a")])).toBeUndefined()
  })
})
