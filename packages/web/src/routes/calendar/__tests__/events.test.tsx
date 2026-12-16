import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { ExternalWire } from "@/lib/calendar-api"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture } from "./fixtures"

/** One event read from Google, and what its owner can do with it (FR-064, FR-069). */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() }))
const LINKED = { todoId: "ME-4", blockId: "wb_fixed", doneMin: 0 } as const

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()), post: calls.post, patch: calls.patch, del: calls.del,
}))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()), getCalendar: calls.getCalendar,
}))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const event = (patch: Partial<ExternalWire> = {}): ExternalWire => ({
  id: "gev_1", calendarId: "mia@example.test", eventId: "evt/1", title: "Partner call", start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z`,
  allDay: false, busy: true, ignored: false, calendarIgnored: false, editable: true, ...patch,
})
const URL_OF = "/api/calendar/events/mia%40example.test/evt%2F1"

type Detail = Pick<typeof screen, "queryAllByRole" | "getByRole" | "findByRole">

let path = ""
const Where = () => { path = useLocation().pathname; return null }

function show(external: ExternalWire, View: React.ComponentType<{ withLists: boolean }> = DesktopCalendar) {
  calls.getCalendar.mockResolvedValue(calendarFixture({ external: [external] }))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><View withLists={false} /><Where /></MemoryRouter>
    </QueryClientProvider>,
  )
}

async function open(external: ExternalWire, View?: React.ComponentType<{ withLists: boolean }>): Promise<Detail> {
  show(external, View)
  fireEvent.click((await screen.findAllByRole("button", { name: new RegExp(external.title ?? "Busy") }))[0]!)
  return within(await screen.findByTestId("event-detail"))
}
/** What can be done with it: its × apart. */
const names = (detail: Detail) => detail.queryAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent).filter((name) => name !== "Close")

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T09:00:00.000Z`))
  resetCalendarUi()
})

describe("an event from Google", () => {
  it("is made a Todo, and then shows the Todo it is linked to", async () => {
    const detail = await open(event())
    calls.post.mockImplementation(async () => {
      calls.getCalendar.mockResolvedValue(calendarFixture({ external: [event({ todoId: "ME-4" })] }))
      return { todoId: "ME-4" }
    })
    expect(names(detail)).toEqual(["Make a Todo", "Ignore"])
    detail.getByRole("button", { name: "Make a Todo" }).focus()
    fireEvent.click(detail.getByRole("button", { name: "Make a Todo" }))
    await waitFor(() => expect(calls.post).toHaveBeenCalledWith(`${URL_OF}/todo`, {}))
    await detail.findByRole("button", { name: "Open Todo" })
    // The button that was pressed is gone: focus stays in the popover, so Escape still closes it.
    expect(document.activeElement).toBe(screen.getByTestId("event-detail"))
    fireEvent.click(detail.getByRole("button", { name: "Open Todo" }))
    expect(path).toBe("/todos/ME-4")
  })

  it("linked, is unlinked, and is not ignored as well: its Todo holds its time", async () => {
    const detail = await open(event({ todoId: "ME-4", editable: false }))
    expect(names(detail)).toEqual(["Unlink", "Open Todo"])
    expect(screen.getByTestId("event-detail").textContent).toContain("Its time follows Google")
    fireEvent.click(detail.getByRole("button", { name: "Unlink" }))
    await waitFor(() => expect(calls.del).toHaveBeenCalledWith(`${URL_OF}/todo`))
  })

  it("linked, is marked done as its block is: the whole of its time counts, and the Todo's progress with it", async () => {
    const detail = await open(event({ ...LINKED, editable: false }))
    expect(names(detail)).toEqual(["Mark done", "Unlink", "Open Todo"])
    fireEvent.click(detail.getByRole("button", { name: "Mark done" }))
    // An hour-long event is 60 minutes done, whatever the Todo's own estimate says.
    await waitFor(() => expect(calls.patch).toHaveBeenCalledWith("/api/calendar/blocks/wb_fixed", { doneMin: 60 }))
  })

  it("linked and done, says so and offers no second Mark done", async () => {
    const detail = await open(event({ ...LINKED, doneMin: 60 }))
    expect(names(detail)).toEqual(["Unlink", "Open Todo"])
    expect(screen.getByTestId("event-detail").textContent).toContain("Done: 1h counted")
  })

  it("offers no Mark done on an event the read does not name a block for, or one this person may not read", async () => {
    expect(names(await open(event({ todoId: "ME-4" })))).toEqual(["Unlink", "Open Todo"])
  })

  it("is drawn once, as the event, however many times its Todo is placed", async () => {
    show(event({ ...LINKED }))
    expect(await screen.findAllByRole("button", { name: /Partner call/ })).toHaveLength(1)
  })

  it.each([[false, "Ignore", true], [true, "Stop ignoring", false]] as const)("with ignored %s, offers %s", async (ignored, name, sent) => {
    const detail = await open(event({ ignored }))
    fireEvent.click(detail.getByRole("button", { name }))
    await waitFor(() => expect(calls.patch).toHaveBeenCalledWith(URL_OF, { ignored: sent }))
  })

  it.each([
    ["ignored with its calendar", { ignored: true, calendarIgnored: true }, ["Make a Todo"], "Its calendar is ignored"],
    ["marked free in Google but linked, its Todo holding the time", { busy: false, todoId: "ME-4" }, ["Unlink", "Open Todo"], "follow each other"],
    ["marked free in Google", { busy: false }, ["Make a Todo"], "marked free"],
    ["of a Todo this person may not read", { title: undefined }, ["Ignore"], "Busy"],
    ["on someone else's calendar", { title: undefined, calendarId: undefined, eventId: undefined, calendarIgnored: undefined }, [], "Busy"],
  ] as const)("%s offers only what it allows", async (_what, patch, offered, says) => {
    const detail = await open(event(patch))
    expect(names(detail)).toEqual(offered)
    expect(screen.getByTestId("event-detail").textContent).toContain(says)
  })

  it("that lasts all day is named above the grid, and can be ignored but not made a Todo", async () => {
    const detail = await open(event({ title: "Bank holiday", allDay: true, start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z" }))
    expect(screen.getAllByTestId("all-day-event")).toHaveLength(1)
    expect(screen.getByTestId("event-detail").textContent).toContain("Fri 6 · All day")
    expect(names(detail)).toEqual(["Ignore"])
  })

  it("opens a sheet with the same actions on a phone", async () => {
    const detail = await open(event(), PhoneCalendar)
    expect(names(detail)).toEqual(["Make a Todo", "Ignore"])
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  it("says why an action was refused, and stays open", async () => {
    calls.post.mockRejectedValue(new ApiError(409, "Google access has expired: connect again"))
    const detail = await open(event())
    fireEvent.click(detail.getByRole("button", { name: "Make a Todo" }))
    expect((await detail.findByRole("alert")).textContent).toContain("connect again")
  })
})
