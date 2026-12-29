import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

/** The phone's day: a swipe across the hours slides the day the way the finger went, a short one settles back, and reduced motion moves nothing. */

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: async () => calendarFixture({}),
  getCalendarSettings: async () => SETTINGS,
  getSeries: async () => ({ owner: "@operator", series: [] }),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: null, dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

const TODAY = "2026-03-06"
const WIDTH = 390

const selected = () => within(screen.getByRole("group", { name: "Day" })).getByRole("button", { pressed: true }).getAttribute("aria-label")!
const touch = (x: number, y: number) => ({ clientX: x, clientY: y })
const layer = () => screen.getByTestId("phone-day").firstElementChild as HTMLElement

/** A finger that goes down at `from` and is at `to` when it lifts, with a move on the way. */
function swipe(from: [number, number], to: [number, number], lift = true) {
  const day = screen.getByTestId("phone-day")
  fireEvent.touchStart(day, { touches: [touch(...from)] })
  fireEvent.touchMove(day, { touches: [touch(...to)] })
  if (lift) fireEvent.touchEnd(day, { changedTouches: [touch(...to)] })
}

function reducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion"), media: query, addEventListener() {}, removeEventListener() {} }))
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
  setCalendarUi({ mode: "day" })
  reducedMotion(false)
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PhoneCalendar /></MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByTestId("hours-scroll")
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  Object.defineProperty(layer(), "clientWidth", { configurable: true, value: WIDTH })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("the phone's day swipe", () => {
  it("follows the finger across, and settles back when it lifts short of a swipe", () => {
    expect(selected()).toMatch(/^Friday 6 Mar/)
    swipe([300, 300], [270, 300], false)
    expect(layer().style.transform).toBe("translateX(-30px)")
    fireEvent.touchEnd(screen.getByTestId("phone-day"), { changedTouches: [touch(270, 300)] })
    // It goes back to where it was, over time, and the day is the same.
    expect(layer().style.transform).toBe("translateX(0px)")
    expect(layer().style.transition).toContain("transform")
    act(() => void vi.advanceTimersByTime(400))
    expect(layer().getAttribute("style") ?? "").toBe("")
    expect(selected()).toMatch(/^Friday 6 Mar/)
  })

  it("leaves to the left for the next day, which arrives from the right and settles", () => {
    swipe([300, 300], [100, 305])
    // Still the day it was: it is going out of the way first.
    expect(selected()).toMatch(/^Friday 6 Mar/)
    expect(layer().style.transform).toBe(`translateX(${-WIDTH}px)`)
    act(() => void vi.advanceTimersByTime(140))
    expect(selected()).toMatch(/^Saturday 7 Mar/)
    expect(layer().style.transform).toBe("translateX(0px)")
    expect(layer().style.transition).toContain("transform")
    act(() => void vi.advanceTimersByTime(300))
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("goes to the previous day with a swipe to the right, arriving from the left", () => {
    swipe([100, 300], [300, 295])
    expect(layer().style.transform).toBe(`translateX(${WIDTH}px)`)
    act(() => void vi.advanceTimersByTime(140))
    expect(selected()).toMatch(/^Thursday 5 Mar/)
  })

  it("does not move for a scroll, which is mostly up and down", () => {
    swipe([200, 300], [230, 450], false)
    expect(layer().getAttribute("style") ?? "").toBe("")
    fireEvent.touchEnd(screen.getByTestId("phone-day"), { changedTouches: [touch(230, 450)] })
    expect(selected()).toMatch(/^Friday 6 Mar/)
  })

  it("keeps a scroll a scroll when the finger drifts sideways after it went down", () => {
    const day = screen.getByTestId("phone-day")
    fireEvent.touchStart(day, { touches: [touch(200, 300)] })
    fireEvent.touchMove(day, { touches: [touch(204, 340)] })
    fireEvent.touchMove(day, { touches: [touch(260, 345)] })
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("does not follow a finger that starts in the screen's edge, which is the back gesture's", () => {
    swipe([10, 300], [60, 300], false)
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("settles back when the touch is cancelled", () => {
    swipe([300, 300], [250, 300], false)
    fireEvent.touchCancel(screen.getByTestId("phone-day"))
    expect(layer().style.transform).toBe("translateX(0px)")
    act(() => void vi.advanceTimersByTime(400))
    expect(selected()).toMatch(/^Friday 6 Mar/)
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("makes the first swipe's step at once when a finger lands while it is still going out, and then the second's", () => {
    swipe([300, 300], [100, 300])
    expect(selected()).toMatch(/^Friday 6 Mar/)
    swipe([300, 300], [100, 300])
    expect(selected()).toMatch(/^Saturday 7 Mar/)
    act(() => void vi.advanceTimersByTime(140))
    expect(selected()).toMatch(/^Sunday 8 Mar/)
    act(() => void vi.advanceTimersByTime(300))
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("moves nothing for reduced motion, which changes the day and nothing more", () => {
    reducedMotion(true)
    swipe([300, 300], [100, 300], false)
    expect(layer().getAttribute("style") ?? "").toBe("")
    fireEvent.touchEnd(screen.getByTestId("phone-day"), { changedTouches: [touch(100, 300)] })
    expect(selected()).toMatch(/^Saturday 7 Mar/)
    expect(layer().getAttribute("style") ?? "").toBe("")
  })

  it("steps nothing when a scroll drifts sideways after it was a scroll, and moves nothing", () => {
    const day = screen.getByTestId("phone-day")
    fireEvent.touchStart(day, { touches: [touch(200, 520)] })
    fireEvent.touchMove(day, { touches: [touch(200, 480)] })
    fireEvent.touchMove(day, { touches: [touch(80, 480)] })
    fireEvent.touchEnd(day, { changedTouches: [touch(80, 480)] })
    expect(layer().getAttribute("style") ?? "").toBe("")
    act(() => void vi.advanceTimersByTime(400))
    expect(selected()).toMatch(/^Friday 6 Mar/)
  })

  it("steps nothing for reduced motion either when a scroll drifts sideways after it was a scroll", () => {
    reducedMotion(true)
    const day = screen.getByTestId("phone-day")
    fireEvent.touchStart(day, { touches: [touch(200, 520)] })
    fireEvent.touchMove(day, { touches: [touch(200, 480)] })
    fireEvent.touchMove(day, { touches: [touch(80, 480)] })
    fireEvent.touchEnd(day, { changedTouches: [touch(80, 480)] })
    expect(layer().getAttribute("style") ?? "").toBe("")
    expect(selected()).toMatch(/^Friday 6 Mar/)
  })

  it("steps a swipe from the screen's edge as it always did, with nothing to slide", () => {
    swipe([10, 300], [160, 300])
    expect(layer().getAttribute("style") ?? "").toBe("")
    expect(selected()).toMatch(/^Thursday 5 Mar/)
  })

  it("sets the layer apart from touches only up and down, so the hours still scroll", () => {
    expect(screen.getByTestId("phone-day").className).toContain("cal-ph__day")
  })
})
