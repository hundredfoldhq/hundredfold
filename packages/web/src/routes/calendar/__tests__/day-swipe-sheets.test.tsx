import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, ExternalWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

/** A sheet drawn from the phone's day is a React child of the day, so its touches reach the day's swipe through the portal. They are the sheet's: they neither move the day nor step it. */

const calls = vi.hoisted(() => ({ getCalendar: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const touch = (x: number, y: number) => ({ clientX: x, clientY: y })

const block: BlockWire = {
  id: "wb_1", todoId: "TSK-1", title: "Write the plan", start: `${TODAY}T14:00:00.000Z`, end: `${TODAY}T15:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "",
}
const external: ExternalWire = {
  id: "gev_1", calendarId: "mia@example.test", eventId: "evt/1", title: "Partner call", start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z`,
  allDay: false, busy: true, ignored: false, calendarIgnored: false, editable: true,
}

const selected = () => within(screen.getByRole("group", { name: "Day", hidden: true })).getByRole("button", { pressed: true, hidden: true }).getAttribute("aria-label")!
const layer = () => screen.getByTestId("phone-day").firstElementChild as HTMLElement

async function show(data: Partial<CalendarWire>) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PhoneCalendar /></MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByTestId("hours-scroll")
}

/** A sideways drag, far enough to step a day, with `inside` as where the finger is. */
function dragAcross(inside: HTMLElement) {
  fireEvent.touchStart(inside, { touches: [touch(300, 300)] })
  fireEvent.touchMove(inside, { touches: [touch(250, 302)] })
  // Mid-drag the day must not follow the finger.
  expect(layer().getAttribute("style") ?? "").toBe("")
  fireEvent.touchMove(inside, { touches: [touch(100, 305)] })
  expect(layer().getAttribute("style") ?? "").toBe("")
  fireEvent.touchEnd(inside, { changedTouches: [touch(100, 305)] })
}

function expectLeftAlone() {
  expect(selected()).toMatch(/^Friday 6 Mar/)
  expect(layer().getAttribute("style") ?? "").toBe("")
  expect(screen.getByRole("dialog")).toBeTruthy()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T09:00:00.000Z`))
  resetCalendarUi()
  setCalendarUi({ mode: "day" })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("a sideways drag inside a sheet on the phone's day", () => {
  it("leaves the day where it was, with the slot menu open", async () => {
    await show({})
    const day = (await screen.findByTestId("hours-scroll")).querySelector<HTMLElement>(`[data-cal-column="${TODAY}"]`)!
    day.getBoundingClientRect = () => ({ top: 0, left: 0, right: 100, bottom: 1152, width: 100, height: 1152, x: 0, y: 0, toJSON: () => ({}) })
    fireEvent.pointerDown(day, { clientX: 10, clientY: 480.1, pointerType: "touch", button: 0 })
    fireEvent.click(day, { clientX: 10, clientY: 480.1 })
    dragAcross(within(await screen.findByRole("dialog")).getByText(/^Friday 6 Mar, /))
    expectLeftAlone()
  })

  it("leaves the day where it was, with a block's sheet open", async () => {
    await show({ blocks: [block] })
    fireEvent.click((await screen.findAllByRole("button", { name: /Write the plan/ }))[0]!)
    dragAcross(await screen.findByTestId("block-detail"))
    expectLeftAlone()
  })

  it("leaves the day where it was, with an external event's sheet open", async () => {
    await show({ external: [external] })
    fireEvent.click((await screen.findAllByRole("button", { name: /Partner call/ }))[0]!)
    dragAcross(await screen.findByTestId("event-detail"))
    expectLeftAlone()
  })
})
