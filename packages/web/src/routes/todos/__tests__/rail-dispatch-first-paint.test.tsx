import "@/test/preload-dialogs"
import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import type { TodoDispatchWire } from "@/lib/session-tree-api"
import { PropsRail } from "../task-page/props-rail"

/* Dispatch and Auto-start draw on the rail's first render from the Todo's own payload, with the session tree (a slow
 * whole-table read) not yet answered: no loading state, no later pop-in. */

function detail(autoStart: boolean): WorkItemDetailWire {
  return {
    workItem: {
      id: "ABC-1", version: 1, title: "Item", body: null, status: "backlog", department: "platform", assignee: "builder", priority: 2,
      rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null,
      rootId: "ABC-1", depth: 0, dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null,
    },
    spendUsd: 0,
    events: [],
    dispatchConfig: { autoStart },
  } as unknown as WorkItemDetailWire
}

function renderRail(dispatch: TodoDispatchWire | undefined, autoStart: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PropsRail detail={detail(autoStart)} byName={new Map()} departments={[]} sessionTree={undefined} dispatch={dispatch} onDispatch={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("the rail's first render, before the session tree has answered", () => {
  it("offers Dispatch and shows Auto-start in its stored state", () => {
    renderRail({ allowed: true }, false)
    expect(screen.getByTestId("rail-dispatch")).toBeTruthy()
    expect(screen.getByTestId("rail-auto-start").textContent).toContain("never starts")
    expect((screen.getByRole("switch", { name: "Auto-dispatch this Todo" }) as HTMLInputElement).checked).toBe(false)
  })

  it("shows why Dispatch is refused instead of the button", () => {
    renderRail({ allowed: false, code: "TODO_NOT_DISPATCHABLE", reason: "ABC-1 is done and cannot be dispatched" }, true)
    expect(screen.getByTestId("rail-dispatch-held").textContent).toContain("is done")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
    expect((screen.getByRole("switch", { name: "Auto-dispatch this Todo" }) as HTMLInputElement).checked).toBe(true)
  })

  it("holds a place for the Dispatch group without a verdict, so the rail does not shift when it lands", () => {
    renderRail(undefined, true)
    expect(screen.getByTestId("rail-dispatch-group")).toBeTruthy()
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })
})
