import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { setRequestSource } from "@/lib/auth"
import { createMemberSource } from "@/lib/member-source"
import { resetCalendarUi } from "../calendar-store"
import SidebarDay from "../sidebar-day"
import { calendarFixture } from "./fixtures"
import { seriesFixture } from "./series-fixtures"

/** A board member's "Sub-Todo of", through the member's own data source: what is found, and what is asked of the gateway. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn(), createSeries: vi.fn() }))
const request = vi.hoisted(() => vi.fn())

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/lib/gateway-transport", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/gateway-transport")>()), gatewayTransport: () => ({ request }) }))
vi.mock("@/lib/todo-schedule-api", () => ({ getTodoSchedule: vi.fn(), patchTodoSchedule: vi.fn(), getCalendarSchedules: async () => [] }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => ({ user: "u", boards: [] }) }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))

const TODAY = "2026-03-06"
const todo = (id: string, title: string, patch: Record<string, unknown> = {}) => ({ id, title, status: "executing", department: null, depth: 0, ...patch })

/** `finance` is a board the member does not hold; a repeat of theirs may be made on the other two. */
let boards: Record<string, ReturnType<typeof todo>[]>

/** The gateway's member board list: one board's Todos, by whole words of the title or by ID. */
function gateway(path: string): Response {
  const url = new URL(path, "http://gateway.test")
  const board = /^\/api\/member\/boards\/([^/]+)\/todos$/.exec(url.pathname)?.[1]
  if (!board || !["home", "ops"].includes(board)) return new Response("{}", { status: 404 })
  const q = url.searchParams.get("q")?.toLowerCase()
  const found = boards[board]!.filter((row) => !q || row.id.toLowerCase() === q || row.title.toLowerCase().split(" ").includes(q))
  return new Response(JSON.stringify({ workItems: found.slice(0, Number(url.searchParams.get("limit"))) }), { status: 200 })
}

const asked = () => request.mock.calls.map(([path]) => path as string)

async function openPicker() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><SidebarDay /></MemoryRouter></QueryClientProvider>)
  fireEvent.click(await screen.findByRole("button", { name: /^Repeating/, expanded: false }))
  fireEvent.click(await within(await screen.findByRole("region", { name: "Repeating" })).findByRole("button", { name: "New repeating Todo" }))
  const dialog = within(await screen.findByRole("dialog", { name: /repeating Todo/ }))
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await user.click(dialog.getByRole("button", { name: "Sub-Todo of: none" }))
  const type = async (text: string) => {
    const box = await screen.findByTestId("parent-search")
    await user.clear(box)
    await user.type(box, text)
  }
  return { dialog, user, type }
}

const offered = () => screen.queryAllByTestId(/^parent-result-/).map((row) => row.getAttribute("data-testid")!.replace("parent-result-", ""))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  boards = {
    home: [todo("TSK-5", "Quarterly reporting"), todo("TSK-6", "Old reporting", { status: "done" })],
    ops: [todo("TSK-9", "Launch")],
    finance: [todo("TSK-20", "Payroll reporting")],
  }
  request.mockImplementation(async (path: string) => gateway(path))
  calls.getCalendar.mockResolvedValue(calendarFixture({}))
  calls.getSeries.mockResolvedValue({ owner: "user:u", series: [], boards: [{ slug: "home", displayName: null }, { slug: "ops", displayName: null }] })
  setRequestSource(createMemberSource())
})

afterEach(() => {
  setRequestSource(null)
  vi.useRealTimers()
})

describe("a board member's Sub-Todo of field", () => {
  it("lists the open Todos of their boards before anything is typed", async () => {
    await openPicker()
    await waitFor(() => expect(offered()).toEqual(["TSK-5", "TSK-9"]))
  })

  it("finds one by title or by ID, and never names one of another board", async () => {
    const { type } = await openPicker()
    await type("reporting")
    // The closed one is shown as found, and cannot be picked.
    await waitFor(() => expect(offered()).toEqual(["TSK-5", "TSK-6"]))
    await type("TSK-9")
    await waitFor(() => expect(offered()).toEqual(["TSK-9"]))
    await type("payroll")
    await waitFor(() => expect(asked()).toContain("/api/member/boards/ops/todos?q=payroll&limit=8"))
    await waitFor(() => expect(offered()).toEqual([]))
    expect(screen.queryByText("Couldn't search Todos. Try again.")).toBeNull()
    expect(asked().filter((path) => path.includes("/todos")).every((path) => /^\/api\/member\/boards\/(home|ops)\/todos\?/.test(path))).toBe(true)
    expect(asked().some((path) => path.includes("/search/"))).toBe(false)
  })

  it("makes the repeat under the one picked, on the board it was found on", async () => {
    calls.createSeries.mockResolvedValue({ series: seriesFixture() })
    const { dialog, user, type } = await openPicker()
    await type("launch")
    await user.click(await screen.findByTestId("parent-result-TSK-9"))
    expect(await dialog.findByRole("button", { name: "Sub-Todo of TSK-9 Launch" })).toBeTruthy()
    expect(dialog.getByTestId("rail-schedule-board").textContent).toBe("Board (its parent's)Ops")
  })

  it("shows a match on a second board when the first has a full page of them", async () => {
    boards.home = Array.from({ length: 8 }, (_, i) => todo(`TSK-${30 + i}`, "Weekly reporting"))
    boards.ops = [todo("TSK-9", "Launch reporting")]
    const { type } = await openPicker()
    await type("reporting")
    await waitFor(() => expect(offered()).toHaveLength(8))
    expect(offered()).toContain("TSK-9")
  })

  it("says so when a board cannot be read", async () => {
    request.mockImplementation(async (path: string) => (path.includes("/boards/ops/") ? new Response("{}", { status: 500 }) : gateway(path)))
    await openPicker()
    expect(await screen.findByText("Couldn't search Todos. Try again.")).toBeTruthy()
  })
})
