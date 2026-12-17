import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"
import type { BlockWire } from "@/lib/calendar-api"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture, SETTINGS } from "./fixtures"

/**
 * An employee changes the operator's calendar through the agent tool, and the page that has it open shows the change with
 * no reload: the gateway says the calendar changed, and the read that page holds is made again. Only the sidebar, the
 * tab and a phone read it, all through `useCalendar`.
 */

const gateway = vi.hoisted(() => ({ listener: undefined as ((event: string, payload: unknown) => void) | undefined, seq: 0 }))
const calls = vi.hoisted(() => ({ getCalendar: vi.fn() }))

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connectionSeq: gateway.seq,
    subscribe: (next: (event: string, payload: unknown) => void) => {
      const typed = next as unknown as GatewayEventListener
      gateway.listener = (event, payload) => typed({ event, payload } as GatewayEvent)
      return () => { gateway.listener = undefined }
    },
  }),
}))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: { kind: "operator" } }) }))

const TODAY = "2026-03-06"
const block = (title: string): BlockWire => ({
  id: `wb_${title}`, todoId: "TSK-1", title, start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "Earliest free time",
})

function Live({ children }: { children: React.ReactNode }) {
  useQueryInvalidation()
  return children
}
const tree = (view: React.ReactNode, client: QueryClient) => (
  <QueryClientProvider client={client}><MemoryRouter><Live>{view}</Live></MemoryRouter></QueryClientProvider>
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T10:00:00.000Z`))
  resetCalendarUi()
  gateway.seq = 0
  held = calendarFixture()
  calls.getCalendar.mockImplementation(async () => held)
})

// What the gateway holds: empty at first, then with the employee's block.
let held = calendarFixture()
const employeeChanges = () => { held = calendarFixture({ blocks: [block("Review the offer")] }) }
const frame = () => act(() => gateway.listener?.("company:changed", { entity: "calendar", owner: "@operator", kind: "busy" }))

describe.each([
  ["the sidebar", () => <SidebarDay />],
  ["the full tab", () => <DesktopCalendar withLists={false} />],
  ["a phone", () => <PhoneCalendar />],
])("the calendar open in %s", (_where, view) => {
  it("shows what an employee changed, with no reload", async () => {
    render(tree(view(), new QueryClient({ defaultOptions: { queries: { retry: false } } })))
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalled())
    expect(screen.queryByText(/Review the offer/)).toBeNull()
    employeeChanges()
    frame()
    expect(await screen.findAllByText(/Review the offer/, {}, { timeout: 4_000 })).not.toHaveLength(0)
  })

  it("shows it after the connection dropped, when the frame was never heard", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(tree(view(), client))
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalled())
    employeeChanges()
    // No frame: the socket was down. Coming back is what says to read again.
    gateway.seq += 1
    rerender(tree(view(), client))
    expect(await screen.findAllByText(/Review the offer/, {}, { timeout: 4_000 })).not.toHaveLength(0)
  })
})
