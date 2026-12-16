import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BlockWire, CalendarWire, OperatorAccountWire } from "@/lib/calendar-api"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, SETTINGS } from "./fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), patchBlock: vi.fn(), createBlock: vi.fn(), deferDayLoad: vi.fn(),
  putOverride: vi.fn(), replanFromNow: vi.fn(), principal: null as unknown, zone: "UTC", operatorAccount: vi.fn(),
}))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getCalendar: calls.getCalendar,
  getCalendarSettings: async () => SETTINGS,
  getOperatorAccount: calls.operatorAccount,
  getSeries: async () => ({ owner: "@operator", series: [] }),
  patchBlock: calls.patchBlock,
  createBlock: calls.createBlock,
  deferDayLoad: calls.deferDayLoad,
  putOverride: calls.putOverride,
  replanFromNow: calls.replanFromNow,
}))
vi.mock("@/lib/todo-schedule-api", () => ({
  getTodoSchedule: async () => ({ todoId: "TSK-1", estimateMin: 180, estimateKind: "suggested", progressMin: 60, remainingMin: 120, autoSchedule: true, scheduleId: null, noChunks: false, minChunkMin: null, deadlineKind: "soft", version: 3 }),
  patchTodoSchedule: vi.fn(),
}))
vi.mock("@/lib/todo-preview", () => ({ useTodoPreview: () => ({ data: { workItem: { parentId: "TSK-9", dueAt: null } } }) }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => calls.zone }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => (calls.principal ? { principal: calls.principal } : null) }))

const TODAY = "2026-03-06"
const UNSET: OperatorAccountWire = {
  accountId: null, lapsed: false, state: "unset", keptFor: [], choices: [{ id: "ada", displayName: "Ada" }, { id: "bo", displayName: "Bo" }],
  choice: "never", chosenBy: null, chosenAt: null, confirmed: false, confirmedAt: null, events: [], secondOwnerBlocked: true,
}

const block = (patch: Partial<BlockWire> = {}): BlockWire => ({
  id: "wb_1", todoId: "TSK-1", title: "Write the plan", start: `${TODAY}T18:00:00.000Z`, end: `${TODAY}T19:00:00.000Z`,
  source: "placer", pinned: false, doneMin: 0, deadlineState: null, private: false, reason: "Earliest free time", ...patch,
})

let path = ""
function Where() {
  path = useLocation().pathname
  return null
}

function show(view: React.ReactNode, data: Partial<CalendarWire> = {}) {
  calls.getCalendar.mockResolvedValue(calendarFixture(data))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{view}<Where /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  calls.principal = null
  calls.zone = "UTC"
  calls.operatorAccount.mockResolvedValue(UNSET)
})

/** Four deadlines today that can wait and one that will be missed. */
const FULL_DAY: CalendarWire["deadlines"] = ["One", "Two", "Three", "Four", "Late"].map((title, index) => ({
  todoId: `TSK-${index + 20}`, title, dueAt: `${TODAY}T00:00:00.000Z`, dateOnly: true, kind: "soft", state: title === "Late" ? "will_miss" : "on_track",
}))
const dueTitles = () => screen.getAllByTestId("deadline-chip").map((chip) => /^Deadline: (\w+)/.exec(chip.getAttribute("aria-label")!)![1])

describe("a day with many deadlines", () => {
  it.each([["the grid", () => <DesktopCalendar withLists={false} />], ["a phone", () => <PhoneCalendar />]])("folds them on %s, and opens them in place by keyboard", async (_where, view) => {
    show(view(), { deadlines: FULL_DAY })
    const more = await screen.findByRole("button", { name: "2 more deadlines, Friday 6 Mar" })
    expect(dueTitles()).toEqual(["Late", "One", "Two"])
    expect(more.getAttribute("aria-expanded")).toBe("false")

    const user = userEvent.setup()
    more.focus()
    await user.keyboard("{Enter}")
    expect(dueTitles()).toEqual(["Late", "One", "Two", "Three", "Four"])
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Deadline: Three/ }))

    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show fewer deadlines, Friday 6 Mar" }))
    await user.keyboard("{Enter}")
    expect(dueTitles()).toEqual(["Late", "One", "Two"])
  })
})

describe("the calendar tab", () => {
  it("draws a date-only deadline on its own day for a reader west of UTC", async () => {
    calls.zone = "America/Los_Angeles"
    show(<DesktopCalendar withLists={false} />, {
      deadlines: [{ todoId: "TSK-2", title: "Send the quote", dueAt: "2026-03-09T00:00:00.000Z", dateOnly: true, kind: "soft", state: null }],
    })
    const chip = await screen.findByTestId("deadline-chip")
    expect(chip.getAttribute("aria-label")).toContain("Deadline: Send the quote")
    // The strip's cells follow the day headers: Friday, Monday, so the chip sits under Monday the 9th.
    const cells = [...screen.getByTestId("time-grid").children]
    const headers = cells.findIndex((cell) => cell.getAttribute("data-testid") === "day-header-2026-03-09")
    const strip = cells.findIndex((cell) => cell.contains(chip))
    // One cell a day, after the "Due" label.
    expect(strip - headers).toBe(cells.filter((cell) => cell.getAttribute("data-testid")?.startsWith("day-header")).length + 1)
  })

  it("names the owner to nobody unless one is chosen (call C27)", async () => {
    show(<DesktopCalendar withLists={false} />)
    await screen.findByTestId("time-grid")
    expect(calls.getCalendar).toHaveBeenCalledWith(expect.objectContaining({ owner: undefined }))
    expect(screen.queryByRole("combobox", { name: "Whose calendar" })).toBeNull()
  })

  it("lets a signed-in instance owner switch to their own calendar", async () => {
    calls.principal = { kind: "operator", user: { id: "ada", displayName: "Ada" } }
    show(<DesktopCalendar withLists={false} />)
    await screen.findByTestId("time-grid")
    expect(await screen.findByRole("combobox", { name: "Whose calendar" })).toBeTruthy()
    setCalendarUi({ owner: "user:ada" })
    await waitFor(() => expect(calls.getCalendar).toHaveBeenCalledWith(expect.objectContaining({ owner: "user:ada" })))
  })

  describe("for the owner account that is the operator's (call C60)", () => {
    // The setting is read alongside the calendar: wait until it has been, so that a switcher that wrongly came is on the page.
    const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    const signedInAs = (id: string) => { calls.principal = { kind: "operator", user: { id, displayName: id === "ada" ? "Ada" : "Bo" } } }

    it.each([["the grid", () => <DesktopCalendar withLists={false} />], ["a phone", () => <PhoneCalendar />]])("has no switcher on %s, and is never asked for the own-name calendar", async (_where, view) => {
      signedInAs("ada")
      calls.operatorAccount.mockResolvedValue({ ...UNSET, accountId: "ada", state: "merged" })
      // A choice kept in memory from before the setting was made.
      setCalendarUi({ owner: "user:ada" })
      show(view())
      await waitFor(() => expect(calls.getCalendar).toHaveBeenCalled())
      await settled()
      expect(screen.queryByRole("combobox", { name: "Whose calendar" })).toBeNull()
      expect(calls.getCalendar.mock.calls.every(([params]) => params.owner === undefined)).toBe(true)
    })

    it("keeps the switcher for another owner account, and for the one whose own-name calendar is kept", async () => {
      signedInAs("bo")
      calls.operatorAccount.mockResolvedValue({ ...UNSET, accountId: "ada", state: "merged" })
      const first = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DesktopCalendar withLists={false} /></MemoryRouter></QueryClientProvider>)
      calls.getCalendar.mockResolvedValue(calendarFixture())
      expect(await screen.findByRole("combobox", { name: "Whose calendar" })).toBeTruthy()
      first.unmount()
      signedInAs("ada")
      calls.operatorAccount.mockResolvedValue({ ...UNSET, accountId: "ada", state: "kept", keptFor: ["busy time"] })
      render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DesktopCalendar withLists={false} /></MemoryRouter></QueryClientProvider>)
      expect(await screen.findByRole("combobox", { name: "Whose calendar" })).toBeTruthy()
    })

    it("does not offer the switcher before the setting is read, and falls back to it if it cannot be", async () => {
      signedInAs("ada")
      let answer: (value: OperatorAccountWire) => void = () => {}
      calls.operatorAccount.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      show(<DesktopCalendar withLists={false} />)
      await screen.findByTestId("time-grid")
      expect(screen.queryByRole("combobox", { name: "Whose calendar" })).toBeNull()
      answer({ ...UNSET, accountId: "bo", state: "merged" })
      expect(await screen.findByRole("combobox", { name: "Whose calendar" })).toBeTruthy()
    })

    it("shows the switcher when the setting cannot be read", async () => {
      signedInAs("ada")
      calls.operatorAccount.mockRejectedValue(new Error("down"))
      show(<DesktopCalendar withLists={false} />)
      expect(await screen.findByRole("combobox", { name: "Whose calendar" })).toBeTruthy()
    })
  })

  it("re-plans from now in one step", async () => {
    calls.replanFromNow.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />)
    fireEvent.click(await screen.findByRole("button", { name: "Re-plan from now" }))
    await waitFor(() => expect(calls.replanFromNow).toHaveBeenCalledWith(undefined))
  })

  it("opens a block on why it is there, and marks it done", async () => {
    calls.patchBlock.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    const card = await screen.findByRole("button", { name: /Write the plan/ })
    expect(card.getAttribute("aria-label")).toContain("under TSK-9")
    fireEvent.click(card)
    const detail = await screen.findByTestId("block-detail")
    expect(detail.textContent).toContain("Why here: Earliest free time")
    expect(await within(detail).findByText("~3h")).toBeTruthy()
    fireEvent.click(within(detail).getByRole("button", { name: "Mark done" }))
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("wb_1", { doneMin: 60 }))
  })

  it("says an estimate is a guess until somebody confirms it, and nothing of one it was not given", async () => {
    const at = (hour: string) => ({ start: `${TODAY}T${hour}:00:00.000Z`, end: `${TODAY}T${hour}:45:00.000Z` })
    show(<DesktopCalendar withLists={false} />, { blocks: [
      block({ id: "a", title: "Guess", estimateMin: 45, estimateKind: "suggested", ...at("09") }),
      block({ id: "b", title: "Preset", estimateMin: 30, estimateKind: "default", ...at("10") }),
      block({ id: "c", title: "Sure", estimateMin: 45, estimateKind: "confirmed", ...at("11") }),
      { ...block({ id: "d", private: true, ...at("12") }), todoId: undefined, title: undefined },
    ] })
    const sub = async (name: RegExp) => (await screen.findByRole("button", { name })).getAttribute("aria-label")
    expect(await sub(/^Guess/)).toContain("Suggested ~45m")
    expect(await sub(/^Preset/)).toContain("Default ~30m")
    expect(await sub(/^Sure/)).not.toContain("~")
    expect(await sub(/^Busy/)).not.toContain("~")
  })

  it("says a block's reason was withheld, which is not that it has none", async () => {
    show(<DesktopCalendar withLists={false} />, { blocks: [block({ reason: "", reasonWithheld: true })] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    expect((await screen.findByTestId("block-detail")).textContent).toContain("Why here: Private.")
  })

  it("opens the Todo on a double click", async () => {
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.doubleClick(await screen.findByRole("button", { name: /Write the plan/ }))
    expect(path).toBe("/todos/TSK-1")
  })

  it("draws a block its reader may not see as busy time, with nothing to do to it", async () => {
    const hidden = block({ private: true, reason: "" })
    delete hidden.todoId
    delete hidden.title
    show(<DesktopCalendar withLists={false} />, { blocks: [hidden] })
    const card = await screen.findByRole("button", { name: "Busy, Busy" })
    fireEvent.click(card)
    const detail = await screen.findByTestId("block-detail")
    expect(detail.textContent).toContain("Private board")
    expect(within(detail).queryAllByRole("button")).toHaveLength(0)
  })

  it("calls busy time with no title Busy, and a whole day with none Days off, and opens it with none to change", async () => {
    const untitled = {
      id: "busy_1", kind: "unavailable" as const, note: null, title: null, start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false, repeat: null,
      bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T13:00:00.000Z`, seriesEnd: `${TODAY}T14:00:00.000Z`,
    }
    const whole = { ...untitled, id: "busy_2", allDay: true, start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z" }
    show(<DesktopCalendar withLists={false} />, { busy: [untitled, whole] })
    expect(await screen.findByRole("button", { name: "Days off" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Busy, Unavailable" }))
    expect(((await screen.findByLabelText("Title (optional)")) as HTMLInputElement).value).toBe("")
  })

  it("marks an over-capacity day in words and offers to lighten it", async () => {
    calls.deferDayLoad.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />, { days: [{ date: TODAY, freeMin: 300, plannedMin: 375, loadPercent: 125, level: "over" }] })
    expect((await screen.findByTestId("day-load")).textContent).toContain("Over 1h 15m")
    fireEvent.click(screen.getByRole("button", { name: "Move lowest-priority work" }))
    await waitFor(() => expect(calls.deferDayLoad).toHaveBeenCalledWith(undefined, TODAY))
  })

  it("closes a whole day from its menu, and offers nothing to reset until it has a change", async () => {
    calls.putOverride.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />)
    await userEvent.click(await screen.findByRole("button", { name: "Change Friday 6 Mar" }))
    expect(screen.queryByRole("menuitem", { name: /Reset/ })).toBeNull()
    await userEvent.click(screen.getByRole("menuitem", { name: /No tasks/ }))
    await waitFor(() => expect(calls.putOverride).toHaveBeenCalledWith(undefined, TODAY, "off", []))
  })

  it("holds the lists itself when no sidebar does, with the placer's words", async () => {
    show(<DesktopCalendar withLists />, {
      atRisk: [{ kind: "deadline", todoId: "TSK-1", title: "Write the plan", state: "will_miss", shortfallMin: 120, dueAt: "2026-03-10T16:00:00.000Z" }],
      unscheduled: [{ todoId: "TSK-3", title: "Sort insurance", dueAt: null, estimateKind: "suggested", remainingMin: 45, reason: "no_free_time" }],
    })
    expect((await screen.findByRole("region", { name: "At risk" })).textContent).toContain("Will miss · Short by 2h before Tue 10, 16:00")
    expect(screen.getByRole("region", { name: "Unscheduled" }).textContent).toContain("~45m · No free time")
    // Repeating is there with none yet, saying what it is.
    expect(await within(await screen.findByRole("region", { name: "Repeating" })).findByRole("button", { name: "Make a repeating Todo" })).toBeTruthy()
  })

  it("keeps the Repeating list on the tab beside the sidebar, which holds the other two", async () => {
    show(<DesktopCalendar withLists={false} />, {
      atRisk: [{ kind: "deadline", todoId: "TSK-1", title: "Write the plan", state: "will_miss", shortfallMin: 120, dueAt: "2026-03-10T16:00:00.000Z" }],
    })
    expect(await screen.findByRole("region", { name: "Repeating" })).toBeTruthy()
    expect(screen.queryByRole("region", { name: "At risk" })).toBeNull()
    expect(screen.queryByRole("region", { name: "Unscheduled" })).toBeNull()
  })
})

const choose = (view: "Day" | "Week" | "Month") => fireEvent.click(screen.getByRole("radio", { name: view }))

describe("the phone's daily home", () => {
  it("shows the day as the grid, at 88px an hour, and the week as lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    const hours = await screen.findByTestId("hours-scroll")
    expect(hours.querySelector<HTMLElement>("[data-cal-column]")!.style.height).toBe(`${24 * 88}px`)
    expect(within(hours).getByTestId("now-line")).toBeTruthy()
    expect(screen.queryByTestId(`agenda-${TODAY}`)).toBeNull()
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Friday 6 Mar")
    choose("Week")
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Week")
    expect(screen.getAllByTestId(/^agenda-/)).toHaveLength(7)
    expect(screen.queryByTestId("hours-scroll")).toBeNull()
  })

  it("keeps the free time in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    expect(agenda.textContent).toContain("Free · 2h")
    expect(within(agenda).getByTestId("now-line").textContent).toContain("20:00")
  })

  it("keeps the now mark to the margin of an item going on now, with no line over its card, in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T19:45:00.000Z`, end: `${TODAY}T20:30:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    const mark = within(agenda).getByTestId("now-line")
    expect(mark.textContent).toContain("20:00")
    expect(mark.textContent).toContain("Now")
    expect(mark.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it("keeps the full-width line on a now mark between items, in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    const mark = within(agenda).getByTestId("now-line")
    expect(mark.textContent).toContain("20:00")
    expect(mark.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })

  it("moves a block from its sheet, keeping its length", async () => {
    calls.patchBlock.mockResolvedValue({})
    show(<PhoneCalendar />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const fields = await screen.findByTestId("move-fields")
    fireEvent.click(within(fields).getByRole("button", { name: "Later" }))
    fireEvent.click(within(fields).getByRole("button", { name: "Move" }))
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("wb_1", { start: `${TODAY}T18:15:00.000Z` }))
  })

  it("steps between days and back to today", async () => {
    show(<PhoneCalendar />)
    fireEvent.click(await screen.findByRole("button", { name: "Saturday 7 Mar" }))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Saturday 7 Mar")
    fireEvent.click(screen.getByRole("button", { name: "Today" }))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Friday 6 Mar")
  })
})
