import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemDetailWire, type WorkItemRelationWire } from "@/lib/api"
import type { AfterOrderWire, OrdersWire } from "@/lib/orders"
import { cancelChoice, useTaskRelations } from "../use-task-relations"

const calls = vi.hoisted(() => ({
  getFeatures: vi.fn(), getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), searchWorkItems: vi.fn(), listWorkItems: vi.fn(),
  addWorkItemRelation: vi.fn(), removeWorkItemRelation: vi.fn(),
}))
const who = vi.hoisted(() => ({ member: false }))

vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: calls }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: calls.getTodoSchedule, patchTodoSchedule: calls.patchTodoSchedule }))
vi.mock("@/hooks/use-principal", () => ({
  useMember: () => (who.member ? { user: { id: "u" }, boards: [] } : null),
  useMemberGrants: () => (who.member ? [{ department: "ops", role: "collaborator" }] : null),
}))

const todo = (id: string, title: string, status = "backlog") => ({ type: "todo" as const, id, title, status })
const orders = (after: AfterOrderWire[] = [], patch: Partial<OrdersWire> = {}): OrdersWire => ({ after, before: [], held: false, ...patch })
const afterWrite: AfterOrderWire = { id: "ord_1", kind: "after", state: "counts", earlier: todo("TSK-2", "Write") }
const view = (of: OrdersWire, patch = {}) => ({ todoId: "TSK-1", version: 1, orders: of, repeat: null, ...patch })

const blockedBy = (id: string, title: string, status = "backlog"): WorkItemRelationWire =>
  ({ kind: "blocks", direction: "in", other: { id, title, status } }) as unknown as WorkItemRelationWire

interface Props { relations?: WorkItemRelationWire[]; status?: string; editable?: boolean; orderable?: boolean; cancel?: { run: () => void; blocked?: string } }

const stored = { version: 1 }

/** The Todo as the page reads it: from its query, which a write moves to the version it answered. */
function Harness({ relations = [], status = "backlog", editable = true, orderable = true, cancel }: Props) {
  const read = () => ({ workItem: { id: "TSK-1", version: stored.version, status }, relations }) as unknown as WorkItemDetailWire
  const { data: detail } = useQuery({ queryKey: ["work-item", "TSK-1"], queryFn: async () => read(), initialData: read })
  const page = useTaskRelations({ detail, editable, orderable, cancel, failWith: () => () => {} })
  return (
    <>
      <button type="button" disabled={!page.startAdding} onClick={page.startAdding}>More: add relation</button>
      {page.section}
    </>
  )
}

function show(props: Props = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter><Harness {...props} /></MemoryRouter></QueryClientProvider>)
}

const startAdding = async () => {
  const more = screen.getByRole("button", { name: "More: add relation" })
  await waitFor(() => expect(more).toHaveProperty("disabled", false))
  fireEvent.click(more)
  return screen.findByTestId("relation-add-form")
}
const type = (form: HTMLElement, text: string) => fireEvent.change(within(form).getByLabelText("Search todos to relate"), { target: { value: text } })
const focused = () => document.activeElement?.getAttribute("aria-label")

/** The gateway after a write: what it answers is also what it reads from then on. */
function writes(of: OrdersWire) {
  calls.patchTodoSchedule.mockImplementation(async () => {
    stored.version = 2
    calls.getTodoSchedule.mockResolvedValue(view(of, { version: 2 }))
    return view(of, { version: 2 })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  who.member = false
  stored.version = 1
  calls.getFeatures.mockResolvedValue({ calendarEnabled: true })
  calls.getTodoSchedule.mockResolvedValue(view(orders()))
  calls.searchWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-2", title: "Write", status: "backlog" }, { id: "TSK-1", title: "Writer", status: "backlog" }] })
})

describe("a Todo's orders among its relations", () => {
  it("shows nothing of orders with the calendar off, and asks for none", async () => {
    calls.getFeatures.mockResolvedValue({ calendarEnabled: false })
    show()
    const form = await startAdding()
    await waitFor(() => expect(calls.getFeatures).toHaveBeenCalled())
    expect(within(form).queryByRole("button", { name: "Comes after" })).toBeNull()
    expect(calls.getTodoSchedule).not.toHaveBeenCalled()
  })

  it("shows both ends to who may read the schedule and not change it, with no control", async () => {
    const link: AfterOrderWire = { id: "link:TSK-3", kind: "blocked_by", state: "held", earlier: todo("TSK-3", "Buy", "cancelled") }
    const own: AfterOrderWire = { id: "ord_2", kind: "must_after", state: "held", earlier: todo("TSK-8", "Book", "cancelled") }
    calls.getTodoSchedule.mockResolvedValue(view(orders([afterWrite, own, link], {
      held: true, before: [{ id: "ord_4", kind: "after", state: "counts", later: todo("TSK-40", "Send") }],
    })))
    show({ orderable: false, editable: false, relations: [blockedBy("TSK-3", "Buy", "cancelled")] })
    expect((await screen.findByTestId("order-row-ord_1")).textContent).toContain("Comes after")
    expect(screen.getByTestId("order-row-ord_2").textContent).toContain("Cancelled: waiting for a choice")
    expect(screen.getByTestId("relation-row-TSK-3").textContent).toContain("Cancelled: waiting for a choice")
    expect(screen.getByTestId("order-before-ord_4").textContent).toContain("Comes before")
    expect(screen.queryByText(/your choice/)).toBeNull()
    expect(screen.queryByRole("group", { name: "Waiting for your choice" })).toBeNull()
    // The one button left is the page's own, which has nothing to open.
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["More: add relation"])
    expect(screen.getByRole("button", { name: "More: add relation" })).toHaveProperty("disabled", true)
  })

  it.each([
    ["is refused the read", () => calls.getTodoSchedule.mockRejectedValue(new ApiError(404, "Not found"))],
    ["is told of no orders", () => calls.getTodoSchedule.mockResolvedValue({ todoId: "TSK-1", version: 1, repeat: null })],
  ])("shows nothing of orders to who %s", async (_, answer) => {
    answer()
    show({ orderable: false, editable: false })
    await waitFor(() => expect(calls.getTodoSchedule).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByTestId("task-relations")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("adds one after saying what the setting means, and focuses its row", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(orders([{ ...afterWrite, id: "ord_0", earlier: todo("TSK-9", "Plan") }])))
    writes(orders([afterWrite]))
    show()
    await screen.findByText("Plan")
    const form = await startAdding()
    fireEvent.click(within(form).getByRole("button", { name: "Must come after" }))
    expect(within(form).getByTestId("relation-kind-hint").textContent).toContain("Only if the earlier one gets done")
    type(form, "wri")
    const found = await within(form).findByTestId("relation-result-TSK-2")
    expect(within(form).queryByTestId("relation-result-TSK-1")).toBeNull()
    fireEvent.click(found)
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "set", earlier: "TSK-2", kind: "must_after" }], expectedVersion: 1 }))
    await waitFor(() => expect(focused()).toBe("Set aside Comes after TSK-2 Write"))
    expect(screen.queryByTestId("relation-add-form")).toBeNull()
  })

  it("keeps what was typed when refused, and says why", async () => {
    calls.patchTodoSchedule.mockRejectedValue(new ApiError(409, "That would close a loop, each waiting for the next: TSK-1 Send → TSK-2 Write → TSK-1 Send", "calendar_order_loop"))
    show()
    await waitFor(() => expect(calls.getTodoSchedule).toHaveBeenCalled())
    const form = await startAdding()
    fireEvent.click(within(form).getByRole("button", { name: "Comes after" }))
    type(form, "wri")
    fireEvent.click(await within(form).findByTestId("relation-result-TSK-2"))
    expect((await within(form).findByRole("alert")).textContent).toContain("TSK-1 Send → TSK-2 Write")
    expect((within(form).getByLabelText("Search todos to relate") as HTMLInputElement).value).toBe("wri")
  })

  it("removes one, one that is never named included, and moves the focus on", async () => {
    const hidden: AfterOrderWire = { id: "ord_9", kind: "must_after", state: "counts", earlier: null }
    calls.getTodoSchedule.mockResolvedValue(view(orders([afterWrite, hidden])))
    writes(orders([hidden]))
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Comes after TSK-2 Write" }))
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "remove", order: "ord_1" }], expectedVersion: 1 }))
    await waitFor(() => expect(focused()).toBe("Set aside Must come after a Todo you can't open"))
    writes(orders())
    fireEvent.click(screen.getByRole("button", { name: "Remove Must come after a Todo you can't open" }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("relation-add")))
  })

  it("reads a repeat's orders on its day, changed on the repeat", async () => {
    const fromRepeat: AfterOrderWire = { ...afterWrite, from: "series" }
    calls.getTodoSchedule.mockResolvedValue(view(orders([fromRepeat]), { repeat: { seriesId: "ser_1", owner: "@operator", title: "Practice" } }))
    show()
    const row = await screen.findByTestId("order-row-ord_1")
    expect(within(row).getByText(/Set on its repeat/)).toBeTruthy()
    expect(within(row).getByRole("link", { name: "Open the repeat" })).toBeTruthy()
    expect(within(row).queryByRole("button")).toBeNull()
  })

  it("lists what comes after it, to read", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(orders([], { before: [
      { id: "ord_4", kind: "after", state: "counts", later: todo("TSK-40", "Send") },
      // A link the other way is already its "Blocks" row.
      { id: "link:TSK-1", kind: "blocked_by", state: "counts", later: todo("TSK-41", "Ship") },
    ] })))
    show()
    const row = await screen.findByTestId("order-before-ord_4")
    expect(row.textContent).toContain("Comes before")
    expect(row.textContent).toContain("Send")
    expect(screen.queryByText("Ship")).toBeNull()
    expect(within(row).queryByRole("button")).toBeNull()
  })

  it("says when the calendar has set a Blocked by link aside, and makes it count again", async () => {
    const link: AfterOrderWire = { id: "link:TSK-2", kind: "blocked_by", state: "set_aside", earlier: todo("TSK-2", "Write") }
    calls.getTodoSchedule.mockResolvedValue(view(orders([link])))
    writes(orders([{ ...link, state: "counts" }]))
    show({ relations: [blockedBy("TSK-2", "Write")] })
    const row = await screen.findByTestId("relation-row-TSK-2")
    expect(await within(row).findByText("Set aside on the calendar")).toBeTruthy()
    // One row for the link, not a second one for its order.
    expect(screen.queryByTestId("order-row-link:TSK-2")).toBeNull()
    fireEvent.click(within(row).getByRole("button", { name: "Count Blocked by TSK-2 Write again" }))
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "count", order: "link:TSK-2" }], expectedVersion: 1 }))
    await waitFor(() => expect(focused()).toBe("Set aside Blocked by TSK-2 Write"))
  })

  it("gives a link from a hidden Todo a row of its own, to set aside", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(orders([{ id: "link:at:2026-01-01T00:00:00.000Z", kind: "blocked_by", state: "counts", earlier: null }])))
    writes(orders())
    show()
    fireEvent.click(await screen.findByRole("button", { name: "Set aside Blocked by a Todo you can't open" }))
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "set_aside", order: "link:at:2026-01-01T00:00:00.000Z" }], expectedVersion: 1 }))
    expect(screen.queryByRole("button", { name: /^Remove Blocked by/ })).toBeNull()
  })

  const held = orders([{ id: "link:TSK-2", kind: "blocked_by", state: "held", earlier: todo("TSK-2", "Write", "cancelled") }], { held: true })

  it("offers the three choices for a held one", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(held))
    writes(orders())
    const cancel = vi.fn()
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")], cancel: cancelChoice(0, cancel) })
    const group = await screen.findByRole("group", { name: "Waiting for your choice" })
    expect(group.textContent).toContain("“Write” was cancelled, so this is waiting for your choice.")
    fireEvent.click(within(group).getByRole("button", { name: "Cancel this one too" }))
    expect(cancel).toHaveBeenCalled()
    // Not onto a row, whose first button would remove the order on the next Enter.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("relation-add")))
    fireEvent.click(within(group).getByRole("button", { name: "Go ahead anyway" }))
    await waitFor(() => expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "set_aside", order: "link:TSK-2" }], expectedVersion: 1 }))
  })

  it("says only Cancelled of an order whose later one is closed, where nobody is to choose", async () => {
    calls.getTodoSchedule.mockResolvedValue(view({ ...held, held: false }))
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")] })
    const row = await screen.findByTestId("relation-row-TSK-2")
    expect(await within(row).findByText("Cancelled")).toBeTruthy()
    expect(screen.queryByText(/waiting for your choice/)).toBeNull()
  })

  it.each(["cancelled", "done"])("does not say a %s one goes ahead, whether its earlier one was cancelled or done", async (status) => {
    const warm: AfterOrderWire = { id: "ord_1", kind: "must_after", state: "cancelled", earlier: todo("TSK-2", "Warm-up", "cancelled"), from: "series" }
    calls.getTodoSchedule.mockResolvedValue(view(orders([warm], {
      before: [{ id: "ord_4", kind: "after", state: "done", later: todo("TSK-40", "Send", "cancelled") }],
    })))
    show({ status })
    const row = await screen.findByTestId("order-row-ord_1")
    expect(row.textContent).toContain("Cancelled")
    expect(row.textContent).not.toContain("goes ahead")
    expect(screen.getByTestId("order-before-ord_4").textContent).not.toContain("goes ahead")
  })

  it("says an open one goes ahead where its earlier one was cancelled", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(orders([{ ...afterWrite, state: "cancelled" }])))
    show({ status: "backlog" })
    expect((await screen.findByTestId("order-row-ord_1")).textContent).toContain("Cancelled, so this goes ahead")
  })

  it("does not offer to cancel over open sub-Todos, and says how many", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(held))
    const cancel = vi.fn()
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")], cancel: cancelChoice(2, cancel) })
    const group = await screen.findByRole("group", { name: "Waiting for your choice" })
    expect(within(group).getByRole("button", { name: "Cancel this one too" })).toHaveProperty("disabled", true)
    expect(within(group).getByText("2 sub-Todos still open")).toBeTruthy()
  })

  it("focuses the row left behind once Go ahead anyway has removed the card", async () => {
    const link: AfterOrderWire = { id: "link:TSK-2", kind: "blocked_by", state: "held", earlier: todo("TSK-2", "Write", "cancelled") }
    calls.getTodoSchedule.mockResolvedValue(view(held))
    writes(orders([{ ...link, state: "set_aside" }]))
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")] })
    fireEvent.click(await screen.findByRole("button", { name: "Go ahead anyway" }))
    await waitFor(() => expect(focused()).toBe("Count Blocked by TSK-2 Write again"))
    expect(screen.queryByRole("group", { name: "Waiting for your choice" })).toBeNull()
  })

  it("focuses the new row once waiting for another has removed the card", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(held))
    calls.searchWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-30", title: "Rewrite", status: "backlog" }] })
    writes(orders([{ id: "ord_8", kind: "must_after", state: "counts", earlier: todo("TSK-30", "Rewrite") }]))
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")] })
    fireEvent.click(await screen.findByRole("button", { name: "Wait for another Todo" }))
    const picker = await screen.findByTestId("order-wait-picker")
    fireEvent.change(within(picker).getByLabelText("Search Todos"), { target: { value: "rew" } })
    fireEvent.click(await within(picker).findByRole("menuitem", { name: /Rewrite/ }))
    await waitFor(() => expect(focused()).toBe("Set aside Must come after TSK-30 Rewrite"))
  })

  it("keeps the picker and the typing when waiting for another is refused", async () => {
    calls.getTodoSchedule.mockResolvedValue(view(held))
    calls.patchTodoSchedule.mockRejectedValue(new ApiError(404, "No such Todo or repeating Todo", "calendar_not_found"))
    calls.searchWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-30", title: "Rewrite", status: "backlog" }] })
    show({ relations: [blockedBy("TSK-2", "Write", "cancelled")] })
    fireEvent.click(await screen.findByRole("button", { name: "Wait for another Todo" }))
    const picker = await screen.findByTestId("order-wait-picker")
    fireEvent.change(within(picker).getByLabelText("Search Todos"), { target: { value: "rew" } })
    fireEvent.click(await within(picker).findByRole("menuitem", { name: /Rewrite/ }))
    expect((await within(picker).findByRole("alert")).textContent).toContain("No such Todo")
    expect((within(picker).getByLabelText("Search Todos") as HTMLInputElement).value).toBe("rew")
    expect(calls.patchTodoSchedule).toHaveBeenCalledWith("TSK-1", { orders: [{ do: "replace", order: "link:TSK-2", earlier: "TSK-30" }], expectedVersion: 1 })
  })

  it("gives a board member the orders alone, found on their own boards, and no Cancel", async () => {
    who.member = true
    calls.getTodoSchedule.mockResolvedValue(view(held))
    calls.listWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-30", title: "Rewrite", status: "backlog" }, { id: "TSK-31", title: "Other", status: "backlog" }], nextOffset: null })
    writes(orders([afterWrite]))
    show({ editable: false, relations: [blockedBy("TSK-2", "Write", "cancelled")] })
    await screen.findByRole("group", { name: "Waiting for your choice" })
    expect(screen.queryByRole("button", { name: "Cancel this one too" })).toBeNull()
    const form = await startAdding()
    expect(within(form).queryByRole("button", { name: "Blocks" })).toBeNull()
    expect(within(form).getByRole("button", { name: "Comes after" }).getAttribute("aria-pressed")).toBe("true")
    type(form, "rewr")
    await within(form).findByTestId("relation-result-TSK-30")
    expect(within(form).queryByTestId("relation-result-TSK-31")).toBeNull()
    expect(calls.listWorkItems).toHaveBeenCalledWith({ department: "ops", offset: 0, limit: 100 })
    expect(calls.searchWorkItems).not.toHaveBeenCalled()
  })
})
