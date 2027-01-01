import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { SeriesWire } from "@/lib/calendar-api"
import type { AfterOrderWire, OrderDraft, OrdersWire } from "@/lib/orders"
import { SeriesEditor } from "../series/series-editor"
import { seriesForm, seriesInput } from "../series/series-form"
import { seriesFixture } from "./series-fixtures"

const calls = vi.hoisted(() => ({ getSeries: vi.fn(), createSeries: vi.fn(), patchSeries: vi.fn(), deleteSeries: vi.fn(), searchWorkItems: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, searchWorkItems: calls.searchWorkItems } }
})
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), getCalendarSchedules: async () => [] }))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: undefined }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock("../series/use-series-boards", () => ({ useSeriesBoards: () => [{ value: "ops", label: "ops" }] }))

const WARM = seriesFixture({ id: "ser_warm", template: { title: "Warm-up" } })
const DEFROST = seriesFixture({ id: "ser_defrost", template: { title: "Defrost" } })
const STARTS = seriesFixture({ id: "ser_agent", template: { title: "Nightly agent", autoStart: true, assignee: "ada" } })

const orders = (after: AfterOrderWire[] = [], patch: Partial<OrdersWire> = {}): OrdersWire => ({ after, before: [], held: false, ...patch })
const warmUp: AfterOrderWire = { id: "ord_1", kind: "after", state: "counts", earlier: { type: "series", id: "ser_warm", title: "Warm-up" } }
const cancelled: AfterOrderWire = { id: "ord_2", kind: "must_after", state: "held", earlier: { type: "todo", id: "TSK-7", title: "Write", status: "cancelled" } }
const practice = (with_: OrdersWire = orders(), patch: Partial<SeriesWire> = {}) => seriesFixture({ id: "ser_practice", template: { title: "Practice" }, orders: with_, ...patch })

function editor(series?: SeriesWire) {
  calls.getSeries.mockResolvedValue({ owner: "@operator", series: [WARM, DEFROST, STARTS, ...(series ? [series] : [])] })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter><SeriesEditor series={series} day="2026-03-06" owner={undefined} sheet={false} onClose={onClose} /></MemoryRouter>
    </QueryClientProvider>,
  )
  return { onClose, group: () => screen.getByTestId("series-order-group") }
}

const addButton = () => screen.getByRole("button", { name: "Add order" })
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }))
/** Opens Add order, picks the setting, then the repeat by its row. */
async function add(kind: "Comes after" | "Must come after", name: string) {
  fireEvent.click(addButton())
  const picker = await screen.findByTestId("series-picker-order-add")
  fireEvent.click(within(picker).getByRole("button", { name: new RegExp(`^${kind}`) }))
  fireEvent.click(await within(picker).findByRole("menuitem", { name: new RegExp(name) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  calls.searchWorkItems.mockResolvedValue({ workItems: [] })
  calls.patchSeries.mockResolvedValue({ series: practice() })
  calls.createSeries.mockResolvedValue({ series: practice() })
})

describe("a repeat's orders in its editor", () => {
  it("says what tells the two settings apart where one is picked, and offers neither itself nor one that starts an agent", async () => {
    editor(practice())
    fireEvent.click(addButton())
    const picker = await screen.findByTestId("series-picker-order-add")
    expect(within(picker).getByText(/Order only\./)).toBeTruthy()
    expect(within(picker).getByText(/Only if the earlier one gets done/)).toBeTruthy()
    await within(picker).findByRole("menuitem", { name: /Warm-up/ })
    expect(within(picker).getAllByRole("menuitem").map((row) => row.textContent)).toEqual(["Warm-up", "Defrost"])
  })

  it("says that an order, unlike other changes, reaches the Todos already made", () => {
    editor(practice())
    expect(screen.getByText(/An order is different: it applies at once, to open ones too\./)).toBeTruthy()
  })

  it("holds an added one until Save, sends it with the rest, and focuses its row", async () => {
    const { group } = editor(practice())
    await add("Must come after", "Warm-up")
    expect(within(group()).getByText("Must come after")).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove Must come after Warm-up"))
    expect(calls.patchSeries).not.toHaveBeenCalled()
    save()
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_practice", expect.objectContaining({ orders: [{ do: "set", earlier: "ser_warm", kind: "must_after" }] })))
  })

  it("takes them for a repeat that does not exist yet", async () => {
    editor()
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Practice" } })
    await add("Comes after", "Warm-up")
    save()
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledWith(undefined, expect.objectContaining({ orders: [{ do: "set", earlier: "ser_warm", kind: "after" }] })))
  })

  it("keeps what was chosen when the gateway refuses, and says its words", async () => {
    calls.patchSeries.mockRejectedValue(new ApiError(409, "That would close a loop, each waiting for the next: Practice → Warm-up → Practice", "calendar_order_loop"))
    const { onClose, group } = editor(practice())
    await add("Comes after", "Warm-up")
    save()
    expect((await screen.findByRole("alert")).textContent).toContain("Practice → Warm-up → Practice")
    expect(within(group()).getByText("Warm-up")).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("sends nothing of orders when none was changed", async () => {
    editor(practice(orders([warmUp])))
    save()
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalled())
    expect(calls.patchSeries.mock.calls[0][1]).not.toHaveProperty("orders")
  })

  it("sets one aside, counts it again and removes it, moving the focus on", async () => {
    const hidden: AfterOrderWire = { id: "ord_9", kind: "must_after", state: "counts", earlier: null }
    const { group } = editor(practice(orders([warmUp, hidden])))
    fireEvent.click(within(group()).getByRole("button", { name: "Set aside Comes after Warm-up" }))
    const first = () => within(within(group()).getByTestId("series-order-ord_1"))
    expect(first().getByText("Set aside")).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Count Comes after Warm-up again"))
    fireEvent.click(within(group()).getByRole("button", { name: "Count Comes after Warm-up again" }))
    expect(first().queryByText("Count again")).toBeNull()
    // One the reader may not open is named to nobody, and is still theirs to remove.
    expect(within(group()).getByText("a Todo you can't open")).toBeTruthy()
    fireEvent.click(within(group()).getByRole("button", { name: "Remove Must come after a Todo you can't open" }))
    fireEvent.click(within(group()).getByRole("button", { name: "Remove Comes after Warm-up" }))
    await waitFor(() => expect(document.activeElement).toBe(addButton()))
    save()
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_practice", expect.objectContaining({
      orders: [{ do: "remove", order: "ord_9" }, { do: "remove", order: "ord_1" }],
    })))
  })

  it("asks of a held one, and Go ahead anyway is sent with Save", async () => {
    const { group } = editor(practice(orders([cancelled], { held: true })))
    const held = within(group()).getByRole("group", { name: "Waiting for your choice" })
    expect(held.textContent).toContain("“Write” was cancelled, so none of its days get time until you choose.")
    fireEvent.click(within(held).getByRole("button", { name: "Go ahead anyway" }))
    expect(within(group()).queryByRole("group", { name: "Waiting for your choice" })).toBeNull()
    save()
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_practice", expect.objectContaining({ orders: [{ do: "set_aside", order: "ord_2" }] })))
  })

  it("waits for another Todo, replacing the cancelled one", async () => {
    calls.searchWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-30", title: "Rewrite", status: "backlog" }, { id: "TSK-31", title: "Old", status: "cancelled" }] })
    editor(practice(orders([cancelled], { held: true })))
    fireEvent.click(screen.getByRole("button", { name: "Wait for another Todo" }))
    const picker = await screen.findByTestId("order-wait-picker")
    fireEvent.change(within(picker).getByLabelText("Search Todos"), { target: { value: "wr" } })
    const found = await within(picker).findByRole("menuitem", { name: /Rewrite/ })
    expect(within(picker).queryByRole("menuitem", { name: /Old/ })).toBeNull()
    fireEvent.click(found)
    await waitFor(() => expect(screen.queryByTestId("order-wait-picker")).toBeNull())
    save()
    await waitFor(() => expect(calls.patchSeries).toHaveBeenCalledWith("ser_practice", expect.objectContaining({ orders: [{ do: "replace", order: "ord_2", earlier: "TSK-30" }] })))
  })

  it("picks nothing with Enter from what was found for other words", async () => {
    calls.searchWorkItems.mockResolvedValue({ workItems: [{ id: "TSK-30", title: "Rewrite", status: "backlog" }] })
    const { group } = editor(practice())
    fireEvent.click(addButton())
    const picker = await screen.findByTestId("series-picker-order-add")
    const box = await within(picker).findByLabelText("Search repeats and Todos")
    fireEvent.change(box, { target: { value: "rew" } })
    await within(picker).findByRole("menuitem", { name: /Rewrite/ })
    calls.searchWorkItems.mockResolvedValue({ workItems: [] })
    fireEvent.change(box, { target: { value: "minutes" } })
    expect(within(picker).queryByRole("menuitem", { name: /Rewrite/ })).toBeNull()
    expect(within(picker).getByText("Searching…")).toBeTruthy()
    fireEvent.keyDown(box, { key: "Enter" })
    expect(within(group()).queryByText("Rewrite")).toBeNull()
    expect(await within(picker).findByText("Nothing matches.")).toBeTruthy()
  })

  it("leaves out an order chosen before \"starts an agent\" was switched on", () => {
    const chosen: OrderDraft = { do: "set", kind: "after", end: { type: "series", id: "ser_warm", title: "Warm-up" } }
    const form = { ...seriesForm(practice(), "2026-03-06", "ops"), orders: [chosen, { do: "remove" as const, order: "ord_1" }] }
    expect(seriesInput({ ...form, start: true, employee: "ada" })).toMatchObject({ orders: [{ do: "remove", order: "ord_1" }] })
    expect(seriesInput(form)).toMatchObject({ orders: [{ do: "set", earlier: "ser_warm", kind: "after" }, { do: "remove", order: "ord_1" }] })
  })

  it("ends a held repeat with the question Delete asks", async () => {
    editor(practice(orders([cancelled], { held: true })))
    fireEvent.click(screen.getByRole("button", { name: "End the repeat" }))
    const asked = screen.getByRole("group", { name: "Delete this repeating Todo" })
    await waitFor(() => expect(asked.contains(document.activeElement)).toBe(true))
    expect(calls.deleteSeries).not.toHaveBeenCalled()
  })

  it("lists what comes after it, to read", () => {
    const { group } = editor(practice(orders([], { before: [{ id: "ord_4", kind: "after", state: "counts", later: { type: "series", id: "ser_late", title: "Cool-down" } }] })))
    expect(within(group()).getByText("Comes before")).toBeTruthy()
    expect(within(group()).getByText("Cool-down")).toBeTruthy()
    expect(within(group()).queryByRole("button", { name: /Cool-down/ })).toBeNull()
  })

  it("offers no order to a repeat that starts an agent", () => {
    editor(practice(orders(), { template: { title: "Practice", autoStart: true, assignee: "ada" } }))
    expect(screen.getByTestId("series-order-none").textContent).toContain("starts an agent")
    expect(screen.queryByRole("button", { name: "Add order" })).toBeNull()
  })

  it("asks nothing of a held repeat that is to start an agent", () => {
    editor(practice(orders([cancelled], { held: true }), { template: { title: "Practice", autoStart: true, assignee: "ada" } }))
    expect(screen.queryByRole("group", { name: "Waiting for your choice" })).toBeNull()
  })

  it("gives a second time of day the orders that count", async () => {
    editor(practice(orders([warmUp, { ...cancelled, state: "set_aside" }]), { fixedTime: "08:00" }))
    fireEvent.click(screen.getByRole("button", { name: "Add another time" }))
    await screen.findByRole("dialog", { name: "New repeating Todo" })
    save()
    await waitFor(() => expect(calls.createSeries).toHaveBeenCalledWith(undefined, expect.objectContaining({ orders: [{ do: "set", earlier: "ser_warm", kind: "after" }] }), "ser_practice"))
  })
})
