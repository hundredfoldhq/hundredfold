import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire } from "@/lib/calendar-api"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { across } from "../grid/day-column"
import { layoutLanes } from "../model"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

/** Things that start the same minute share the width, and no block is drawn under 24px on a phone. */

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
const block = (id: string, from: string, to: string): BlockWire => ({
  id, todoId: `TSK-${id}`, title: `Item ${id}`, start: `${TODAY}T${from}:00.000Z`, end: `${TODAY}T${to}:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "",
})

function show(blocks: BlockWire[], phone: boolean) {
  calls.getCalendar.mockResolvedValue(calendarFixture({ blocks }))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{phone ? <PhoneCalendar /> : <DesktopCalendar withLists={false} />}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const placed = async (id: string) => (await screen.findByTestId(`cal-item-${id}`)) as HTMLElement

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T08:00:00.000Z`))
  resetCalendarUi()
})

describe("starts at the same minute", () => {
  it("are tied in a cluster, and a cluster with no tie is not", () => {
    expect(layoutLanes([{ start: 0, end: 60 }, { start: 0, end: 30 }, { start: 0, end: 45 }]).map((one) => [one.lane, one.lanes, one.tied])).toEqual([[0, 3, true], [1, 3, true], [2, 3, true]])
    expect(layoutLanes([{ start: 0, end: 60 }, { start: 30, end: 90 }]).map((one) => one.tied)).toEqual([false, false])
  })

  it("share the width equally, from the first lane to the last, and none lies over another", () => {
    for (const lanes of [2, 3]) {
      const sides = Array.from({ length: lanes }, (_, lane) => across(lane, lanes, true))
      sides.forEach((side, lane) => {
        expect(side.left).toBe(`calc(${Math.round((lane / lanes) * 1e6) / 1e4}% + ${lane === 0 ? 2 : 1}px)`)
        expect(side.right).toBe(`calc(${Math.round(((lanes - lane - 1) / lanes) * 1e6) / 1e4}% + ${lane === lanes - 1 ? 3 : 1}px)`)
      })
    }
  })

  it.each([
    ["on a desktop", false, 2], ["on a desktop", false, 3], ["on a phone", true, 2], ["on a phone", true, 3],
  ])("are drawn side by side %s: %s of them", async (_where, phone, count) => {
    const ids = Array.from({ length: count }, (_, index) => String(index + 1))
    show(ids.map((id, index) => block(id, "09:00", `${10 + count - index}:00`)), phone)
    const cards = await Promise.all(ids.map(placed))
    cards.forEach((card, lane) => {
      expect(card.style.left).toBe(`calc(${Math.round((lane / count) * 1e6) / 1e4}% + ${lane === 0 ? 2 : 1}px)`)
      expect(card.style.right).toBe(`calc(${Math.round(((count - lane - 1) / count) * 1e6) / 1e4}% + ${lane === count - 1 ? 3 : 1}px)`)
      expect(card.dataset.second).toBeUndefined()
    })
  })
})

describe("a block on a phone", () => {
  it("is never drawn under 24px, and a quarter of an hour is 24px: 96px an hour", async () => {
    show([block("1", "09:00", "09:05"), block("2", "11:00", "11:15"), block("3", "13:00", "14:00")], true)
    const heights = await Promise.all(["1", "2", "3"].map(async (id) => parseFloat((await placed(id)).style.height)))
    expect(heights[0]).toBe(24)
    expect(heights[1]).toBeGreaterThanOrEqual(24)
    expect(heights[2]).toBe(96 - 2)
    expect((document.querySelector("[data-cal-column]") as HTMLElement).style.height).toBe(`${24 * 96}px`)
  })

  it("lays two short blocks less than a quarter of an hour apart side by side, as they are drawn", async () => {
    show([block("1", "09:00", "09:05"), block("2", "09:10", "09:15")], true)
    const [one, two] = [await placed("1"), await placed("2")]
    expect(one.style.left).toBe("2px")
    expect(one.style.right).toBe("calc(49% + 1px)")
    expect(two.style.left).toBe("calc(51% + 1px)")
    expect(two.style.right).toBe("3px")
  })

  it("keeps a desktop's own smaller least", async () => {
    show([block("1", "09:00", "09:05")], false)
    expect(parseFloat((await placed("1")).style.height)).toBeLessThan(24)
  })
})
