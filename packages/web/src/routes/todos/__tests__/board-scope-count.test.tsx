import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, renderHook, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { TodoFilters } from "@/lib/todo-filters"

/* "37 of 212": what the board's chips leave showing, of everything on the board, whichever sprints are ticked. The
 * count is the gateway's own (a limit-1 read carries the whole matched set's total), so these check what is asked. */

const listWorkItems = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listWorkItems } }
})
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

import { BoardHeader } from "../board/board-header"
import { useBoardScopeCount } from "../board/use-board"

type ListParams = { match?: { field: string; values: string[] }[] }
const sprintsOf = (params: ListParams) => params.match?.find((entry) => entry.field === "sprint")?.values
const withSprints = (...values: string[]): Partial<TodoFilters> => ({ fields: { sprint: { values } } })

const SPRINT_ROWS: Record<string, number> = { "": 212, active: 37, none: 90, "active,none": 120, "spr_x": 15 }

beforeEach(() => {
  listWorkItems.mockReset()
  // The gateway counts the matched set: the sprint params pick the row count; no sprint param is every Todo.
  listWorkItems.mockImplementation(async (params: ListParams) => ({
    workItems: [],
    total: SPRINT_ROWS[[...(sprintsOf(params) ?? [])].sort().join(",")] ?? 0,
  }))
})

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

async function count(chips: Partial<TodoFilters>, board: Parameters<typeof useBoardScopeCount>[0] = { kind: "everything" }) {
  const filters: TodoFilters = { status: "open", ...chips }
  const { result } = renderHook(() => useBoardScopeCount(board, filters, 0, true, false), { wrapper })
  await waitFor(() => expect(result.current.data).toBeDefined())
  return result.current.data
}

describe("useBoardScopeCount", () => {
  it("reads every Todo as shown and total with no sprint chosen (All sprints)", async () => {
    expect(await count({})).toEqual({ shown: 212, total: 212 })
  })

  it("counts the running sprint against the whole board", async () => {
    expect(await count(withSprints("active"))).toEqual({ shown: 37, total: 212 })
  })

  it("counts the Backlog (no sprint) on its own", async () => {
    expect(await count(withSprints("none"))).toEqual({ shown: 90, total: 212 })
  })

  it("counts several sprints together, the Backlog among them, against the same total", async () => {
    expect(await count(withSprints("none", "active"))).toEqual({ shown: 120, total: 212 })
    const shownCall = listWorkItems.mock.calls.find(([params]) => sprintsOf(params)?.length === 2)?.[0]
    expect(sprintsOf(shownCall)).toEqual(["none", "active"])
    expect(shownCall.limit).toBe(1)
    // Over every status: no status is asked for, so no column is left out of the count.
    expect(shownCall.status).toBeUndefined()
  })

  it("counts only the chosen status when the Status chip narrows the board to one column", async () => {
    await count({ ...withSprints("active"), status: "executing" })
    const calls = listWorkItems.mock.calls.map(([params]) => params)
    expect(calls.find((params) => sprintsOf(params))?.status).toBe("executing")
    // The total is the board's whole scope, whatever the chip says.
    expect(calls.find((params) => !sprintsOf(params))?.status).toBeUndefined()
  })

  it("asks for every status under Open and All", async () => {
    for (const status of ["open", "all"] as const) {
      listWorkItems.mockClear()
      await count({ ...withSprints("active"), status })
      expect(listWorkItems.mock.calls.every(([params]) => params.status === undefined)).toBe(true)
    }
  })

  it("keeps the total when only a chip changes, and does not ask for it again", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const keyed = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
    const board = { kind: "everything" } as const
    const { result, rerender } = renderHook(({ filters }) => useBoardScopeCount(board, filters, 0, true, false), { wrapper: keyed, initialProps: { filters: { status: "open" } as TodoFilters } })
    await waitFor(() => expect(result.current.data).toBeDefined())
    // One read for what shows, one for the board's scope.
    expect(listWorkItems).toHaveBeenCalledTimes(2)
    rerender({ filters: { status: "open", ...withSprints("active") } })
    await waitFor(() => expect(result.current.data?.shown).toBe(37))
    // The chip change asked only for what shows.
    expect(listWorkItems).toHaveBeenCalledTimes(3)
  })

  it("keeps the board's own scope in the total, and drops only the chips", async () => {
    await count({ fields: { sprint: { values: ["active"] }, agent: { values: ["scout"] } } }, { kind: "department", slug: "platform" })
    const calls = listWorkItems.mock.calls.map(([params]) => params)
    const shown = calls.find((params) => sprintsOf(params))
    const total = calls.find((params) => !sprintsOf(params))
    expect(shown).toMatchObject({ rootDepartment: "platform", rootsOnly: true, match: [{ field: "assignee", values: ["scout"] }, { field: "sprint", values: ["active"] }] })
    expect(total).toMatchObject({ rootDepartment: "platform", rootsOnly: true })
    expect(total.match).toBeUndefined()
  })
})

describe("the board header's count", () => {
  function header(scopeCount?: { shown: number; total: number }) {
    return render(
      <BoardHeader
        board={{ kind: "everything" }}
        title="Everything"
        departments={[]}
        deptPrefix={undefined}
        isAttention={false}
        attentionCount={0}
        openCount={4}
        blockedTotal={1}
        filters={{ status: "open" }}
        announce={() => {}}
        scopeCount={scopeCount}
      />,
      { wrapper },
    )
  }

  it("says how many of the board's Todos show", () => {
    header({ shown: 37, total: 212 })
    expect(screen.getByTestId("board-scope-count").textContent).toBe("37 of 212 shown")
  })

  it("says nothing until the gateway has counted", () => {
    header(undefined)
    expect(screen.queryByTestId("board-scope-count")).toBeNull()
  })
})
