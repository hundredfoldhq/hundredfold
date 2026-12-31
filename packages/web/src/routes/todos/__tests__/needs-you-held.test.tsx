import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import type { AfterOrderWire, OrdersWire } from "@/lib/orders"
import { deriveNeedsYou } from "@/lib/todos"
import { heldWords } from "../needs-you-held"
import { NeedsYouView } from "../needs-you-view"

const calls = vi.hoisted(() => ({ getTodoSchedule: vi.fn() }))

vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: calls.getTodoSchedule }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: null, authState: { accountsEnabled: false, hasAccounts: false } }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getWorkItems: async () => ({ workItems: [] }), getWorkItemTrees: async () => ({ trees: {} }) } }
})

const item = (id: string, status: WorkItemStatusWire, patch: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire =>
  ({ id, title: id, status, department: null, assignee: null, source: "human", sourceRef: null, updatedAt: "2026-03-05T11:00:00.000Z", ...patch })

const cancelled: AfterOrderWire = { id: "ord_1", kind: "must_after", state: "held", earlier: { type: "todo", id: "TSK-7", title: "Write", status: "cancelled" } }
const orders = (after: AfterOrderWire[]): OrdersWire => ({ after, before: [], held: true })

beforeEach(() => vi.clearAllMocks())

describe("a held Todo in Needs you", () => {
  const items = [
    item("TSK-1", "backlog", { attentionLane: "held" }),
    item("TSK-2", "blocked", { attentionLane: "operator" }),
    item("TSK-3", "backlog"),
  ]

  it("is shown once, in its own group, while a blocked one stays under Blocked", async () => {
    calls.getTodoSchedule.mockResolvedValue({ orders: orders([cancelled]) })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><NeedsYouView items={deriveNeedsYou(items)} byName={new Map()} onOpen={vi.fn()} /></MemoryRouter>
      </QueryClientProvider>,
    )
    const held = screen.getByTestId("needs-group-held")
    expect(held.textContent).toContain("Waiting for your choice1")
    expect(within(held).getAllByTestId("needs-item")).toHaveLength(1)
    expect(within(held).queryByTestId("needs-unblock")).toBeNull()
    expect(within(screen.getByTestId("needs-group-blocked")).getAllByTestId("needs-item")).toHaveLength(1)
    expect(screen.getAllByTestId("needs-item")).toHaveLength(2)
    await waitFor(() => expect(held.textContent).toContain("“Write” was cancelled, so this is waiting for your choice. Open it to choose."))
  })

  it("goes when the choice is made", () => {
    expect(deriveNeedsYou([item("TSK-1", "backlog", { attentionLane: null })])).toEqual([])
  })

  it("says that it is the repeat that waits, where the order is the repeat's", () => {
    expect(heldWords(orders([{ ...cancelled, from: "series" }]))).toBe(
      "It is its repeat that waits. “Write” was cancelled, so none of its days get time until you choose. Open it, then Open the repeat.",
    )
    expect(heldWords(orders([]))).toBeUndefined()
  })
})
