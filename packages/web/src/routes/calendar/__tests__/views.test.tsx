import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { UnderStripContext } from "@/components/shell/tabs/under-strip"
import type { BlockWire, CalendarWire, OperatorAccountWire } from "@/lib/calendar-api"
import { useRegisterCommands } from "@/lib/commands"
import { resetCommandRegistry } from "@/lib/commands/registry"
import { resetCalendarUi, setCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture, SETTINGS } from "./fixtures"

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), patchBlock: vi.fn(), createBlock: vi.fn(), deferDayLoad: vi.fn(),
  putOverride: vi.fn(), replanFromNow: vi.fn(), principal: null as unknown, zone: "UTC", operatorAccount: vi.fn(), scheduleId: null as string | null,
  minChunkMin: null as number | null, noChunks: false,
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
  getTodoSchedule: async () => ({ todoId: "TSK-1", estimateMin: 180, estimateKind: "suggested", progressMin: 60, remainingMin: 120, autoSchedule: true, scheduleId: calls.scheduleId, noChunks: calls.noChunks, minChunkMin: calls.minChunkMin, deadlineKind: "soft", version: 3 }),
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
  resetCommandRegistry()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T20:00:00.000Z`))
  resetCalendarUi()
  calls.principal = null
  calls.zone = "UTC"
  calls.scheduleId = null
  calls.minChunkMin = null
  calls.noChunks = false
  calls.operatorAccount.mockResolvedValue(UNSET)
})

function Registrar({ handlers }: { handlers: Parameters<typeof useRegisterCommands>[0] }) {
  useRegisterCommands(handlers)
  return null
}

/** Four deadlines today that can wait and one that will be missed. */
const FULL_DAY: CalendarWire["deadlines"] = ["One", "Two", "Three", "Four", "Late"].map((title, index) => ({
  todoId: `TSK-${index + 20}`, title, dueAt: `${TODAY}T00:00:00.000Z`, dateOnly: true, kind: "soft", state: title === "Late" ? "will_miss" : "on_track",
}))
const dueTitles = () => screen.getAllByTestId("deadline-chip").map((chip) => /^Deadline: (\w+)/.exec(chip.getAttribute("aria-label")!)![1])

describe("a day with many deadlines", () => {
  it("folds them on the grid, and opens them in place by keyboard", async () => {
    show(<DesktopCalendar withLists={false} />, { deadlines: FULL_DAY })
    const more = await screen.findByRole("button", { name: "3 more deadlines, Friday 6 Mar" })
    expect(dueTitles()).toEqual(["Late", "One"])
    expect(more.getAttribute("aria-expanded")).toBe("false")

    const user = userEvent.setup()
    more.focus()
    await user.keyboard("{Enter}")
    expect(dueTitles()).toEqual(["Late", "One", "Two", "Three", "Four"])
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Deadline: Two/ }))

    await user.tab()
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show fewer deadlines, Friday 6 Mar" }))
    await user.keyboard("{Enter}")
    expect(dueTitles()).toEqual(["Late", "One"])
  })

  it("is one target on a phone, which opens the whole list, what will be missed first and said in words", async () => {
    show(<PhoneCalendar />, { deadlines: FULL_DAY })
    fireEvent.click(await screen.findByRole("button", { name: "5 due, 1 will be missed on Friday 6 Mar. Show the list" }))
    const sheet = await screen.findByRole("dialog", { name: "Due Friday 6 March" })
    expect(within(sheet).getAllByRole("button").map((row) => row.querySelector("b")!.textContent)).toEqual(["Late", "One", "Two", "Three", "Four"])
    expect(within(sheet).getByRole("button", { name: /^Late/ }).textContent).toBe("Latewill miss")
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
    // The row's cells follow the day heads, after its label as they do after the hours' names: the chip sits under Monday the 9th.
    const header = screen.getByTestId("day-header-2026-03-09")
    const cell = chip.closest(".cal-strip__c")!
    expect([...cell.parentElement!.children].indexOf(cell)).toBe([...header.parentElement!.children].indexOf(header))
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
    fireEvent.click(await screen.findByTestId("scheduler-status"))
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

  it("offers no partial done on a block whose Todo sets no minimum chunk", async () => {
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    expect(await within(detail).findByText("~3h")).toBeTruthy()
    expect(within(detail).getByRole("button", { name: "Mark done" })).toBeTruthy()
    expect(within(detail).queryByRole("button", { name: /^Mark .* done$/ })).toBeNull()
  })

  it("offers no partial done on a Todo kept in one block", async () => {
    calls.noChunks = true
    calls.minChunkMin = 20
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    expect(await within(detail).findByText("Kept in one block")).toBeTruthy()
    expect(within(detail).queryByRole("button", { name: /^Mark .* done$/ })).toBeNull()
  })

  it("offers exactly the Todo's minimum chunk as the part to mark done, and no other", async () => {
    calls.patchBlock.mockResolvedValue({})
    calls.minChunkMin = 20
    show(<DesktopCalendar withLists={false} />, { blocks: [block({ doneMin: 10 })] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    const part = await within(detail).findByRole("button", { name: "Mark 20m done" })
    expect(within(detail).queryByRole("button", { name: "Mark 30m done" })).toBeNull()
    fireEvent.click(part)
    await waitFor(() => expect(calls.patchBlock).toHaveBeenCalledWith("wb_1", { doneMin: 30 }))
  })

  it("offers no partial done once no more than one minimum chunk is left", async () => {
    calls.minChunkMin = 60
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    expect(await within(detail).findByText("In pieces of 1h or more")).toBeTruthy()
    expect(within(detail).queryByRole("button", { name: /^Mark .* done$/ })).toBeNull()
  })

  it("names the hours schedule a block's Todo follows as Hours, not Schedule", async () => {
    calls.scheduleId = "work"
    show(<DesktopCalendar withLists={false} />, { blocks: [block()] })
    fireEvent.click(await screen.findByRole("button", { name: /Write the plan/ }))
    const detail = await screen.findByTestId("block-detail")
    const label = await within(detail).findByText("Hours")
    expect(label.tagName).toBe("DT")
    expect(label.nextElementSibling?.textContent).toBe("Work hours")
    expect(within(detail).queryByText("Schedule")).toBeNull()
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
    const card = await screen.findByRole("button", { name: "Busy, 18:00–19:00" })
    fireEvent.click(card)
    const detail = await screen.findByTestId("block-detail")
    expect(detail.textContent).toBe("BusyPlannedFri 6 Mar, 18:00–19:00")
    expect(within(detail).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Close"])
  })

  it("calls busy time with no title Busy, and a whole day with none Days off, and opens it with none to change", async () => {
    const untitled = {
      id: "busy_1", kind: "unavailable" as const, note: null, title: null, start: `${TODAY}T13:00:00.000Z`, end: `${TODAY}T14:00:00.000Z`, allDay: false, repeat: null,
      bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T13:00:00.000Z`, seriesEnd: `${TODAY}T14:00:00.000Z`,
    }
    const whole = { ...untitled, id: "busy_2", allDay: true, start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z" }
    show(<DesktopCalendar withLists={false} />, { busy: [untitled, whole] })
    expect(await screen.findByRole("button", { name: "Off: Days off" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Busy, Unavailable, 13:00–14:00" }))
    expect(((await screen.findByLabelText("Title (optional)")) as HTMLInputElement).value).toBe("")
  })

  it("marks an over-capacity day in words and offers to lighten it", async () => {
    calls.deferDayLoad.mockResolvedValue({})
    show(<DesktopCalendar withLists={false} />, { days: [{ date: TODAY, freeMin: 300, plannedMin: 375, loadPercent: 125, level: "over" }] })
    expect((await screen.findByTestId("day-load")).textContent).toBe("1h 15m over")
    fireEvent.click(screen.getByTestId("scheduler-status"))
    fireEvent.click(await screen.findByRole("button", { name: "Move lowest-priority work" }))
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

  it("opens the lists beside the grid, with the placer's words, and says how much is at risk where no sidebar does", async () => {
    show(<DesktopCalendar withLists />, {
      atRisk: [{ kind: "deadline", todoId: "TSK-1", title: "Write the plan", state: "will_miss", shortfallMin: 120, dueAt: "2026-03-10T16:00:00.000Z" }],
      unscheduled: [{ todoId: "TSK-3", title: "Sort insurance", dueAt: null, estimateKind: "suggested", remainingMin: 45, reason: "no_free_time" }],
    })
    fireEvent.click(await screen.findByRole("button", { name: "At risk, unscheduled and repeating: 1 at risk" }))
    expect((await screen.findByRole("region", { name: "At risk" })).textContent).toContain("Will miss. Short by 2h before Tue 10, 16:00")
    expect(screen.getByRole("region", { name: "Unscheduled" }).textContent).toContain("~45m · No free time")
    // Repeating is there with none yet, saying what it is.
    expect(await within(await screen.findByRole("region", { name: "Repeating" })).findByRole("button", { name: "New repeating Todo" })).toBeTruthy()
  })

  it("keeps the lists shut until they are asked for, and a list with nothing in it out of them", async () => {
    show(<DesktopCalendar withLists={false} />, {
      atRisk: [{ kind: "deadline", todoId: "TSK-1", title: "Write the plan", state: "will_miss", shortfallMin: 120, dueAt: "2026-03-10T16:00:00.000Z" }],
    })
    const lists = await screen.findByRole("button", { name: "At risk, unscheduled and repeating" })
    expect(screen.queryByRole("region", { name: "Repeating" })).toBeNull()
    await screen.findByTestId("time-grid")
    fireEvent.click(lists)
    expect(await screen.findByRole("region", { name: "Repeating" })).toBeTruthy()
    expect(screen.getByRole("region", { name: "At risk" })).toBeTruthy()
    expect(screen.queryByRole("region", { name: "Unscheduled" })).toBeNull()
  })
})

const choose = async (view: "Day" | "Week" | "Month") => {
  await userEvent.click(screen.getByRole("button", { name: /^View: / }))
  await userEvent.click(await screen.findByRole("menuitemradio", { name: view }))
}

describe("the phone's daily home", () => {
  it("shows the day as the grid, at 96px an hour, and the week as lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    const hours = await screen.findByTestId("hours-scroll")
    expect(hours.querySelector<HTMLElement>("[data-cal-column]")!.style.height).toBe(`${24 * 96}px`)
    expect(within(hours).getByTestId("now-line")).toBeTruthy()
    expect(screen.queryByTestId(`agenda-${TODAY}`)).toBeNull()
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today")
    await choose("Week")
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This week")
    expect(screen.getAllByTestId(/^agenda-/)).toHaveLength(7)
    expect(screen.queryByTestId("hours-scroll")).toBeNull()
  })

  it("keeps the free time in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    await choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    expect(agenda.textContent).toContain("Free · 2h")
    expect(within(agenda).getByTestId("now-line").textContent).toContain("20:00")
  })

  it("marks work by a solid dot in the week's lists, though it is on no board, and an event by a ring", async () => {
    const external = [{ id: "ev_1", title: "Partner call", start: `${TODAY}T14:00:00.000Z`, end: `${TODAY}T15:00:00.000Z`, allDay: false, busy: true }] as unknown as CalendarWire["external"]
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })], external })
    await screen.findByTestId("hours-scroll")
    await choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    const rings = (name: RegExp) => within(agenda).getByRole("button", { name }).querySelectorAll("[data-event]").length
    expect([rings(/Write the plan/), rings(/Partner call/)]).toEqual([0, 1])
  })

  it("keeps the now mark to the margin of an item going on now, with no line over its card, in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T19:45:00.000Z`, end: `${TODAY}T20:30:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    await choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    const mark = within(agenda).getByTestId("now-line")
    expect(mark.textContent).toContain("20:00")
    expect(mark.textContent).toContain("Now")
    expect(mark.querySelector('span[aria-hidden="true"]')).toBeNull()
  })

  it("keeps the full-width line on a now mark between items, in the week's lists", async () => {
    show(<PhoneCalendar />, { blocks: [block({ start: `${TODAY}T11:00:00.000Z`, end: `${TODAY}T12:00:00.000Z` })] })
    await screen.findByTestId("hours-scroll")
    await choose("Week")
    const agenda = await screen.findByTestId(`agenda-${TODAY}`)
    const mark = within(agenda).getByTestId("now-line")
    expect(mark.textContent).toContain("20:00")
    expect(mark.querySelector('span[aria-hidden="true"]')).not.toBeNull()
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

  it("steps a week, or a month in Month, for whoever does not swipe", async () => {
    show(<PhoneCalendar />)
    await userEvent.click(await screen.findByRole("button", { name: "View: Day" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Next week" }))
    expect(screen.getByTestId("scheduler-status").textContent).toContain("13 March")
    await choose("Month")
    await userEvent.click(screen.getByRole("button", { name: "View: Month" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Previous month" }))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("February")
  })

  it("shortens today's date before it cuts off what the scheduler says", async () => {
    show(<PhoneCalendar />, { lastRun: null })
    expect((await screen.findByTestId("scheduler-status")).textContent).toBe("Friday 6 March, not run yet")
    cleanup()
    show(<PhoneCalendar />, { lastRun: null, sync: { connected: true, lastSyncAt: null, status: "error", lastError: "timeout" } })
    expect((await screen.findByTestId("scheduler-status")).textContent).toBe("Fri 6 Mar, Google isn't syncing")
  })

  it("opens an all-day event from the list of what can happen at any time", async () => {
    const external = [{ id: "ev_1", title: "Team offsite", start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z", allDay: true, busy: false }] as unknown as CalendarWire["external"]
    show(<PhoneCalendar />, { external })
    fireEvent.click(await screen.findByRole("button", { name: /Show the list$/ }))
    fireEvent.click(await screen.findByTestId("all-day-event"))
    expect((await screen.findByTestId("event-detail")).textContent).toContain("Team offsite")
  })

  it("steps between days and back to today", async () => {
    show(<PhoneCalendar />)
    fireEvent.click(await screen.findByRole("button", { name: "Saturday 7 Mar" }))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Saturday")
    await userEvent.click(screen.getByRole("button", { name: "View: Day" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Go to today" }))
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Today")
  })

  it("offers in its view menu only the commands the page has", async () => {
    show(<><Registrar handlers={{ "quick-open": { run: vi.fn() } }} /><PhoneCalendar /></>)
    await screen.findByTestId("hours-scroll")
    await userEvent.click(screen.getByRole("button", { name: "View: Day" }))
    const menu = await screen.findByRole("menu")
    expect(within(menu).getByRole("menuitem", { name: "Search…" })).toBeTruthy()
    expect(within(menu).queryByRole("menuitem", { name: "New chat" })).toBeNull()
  })

  it("leaves out every menu command the page does not have", async () => {
    show(<><Registrar handlers={{ "new-chat": { run: vi.fn() } }} /><PhoneCalendar /></>)
    await screen.findByTestId("hours-scroll")
    await userEvent.click(screen.getByRole("button", { name: "View: Day" }))
    const menu = await screen.findByRole("menu")
    expect(within(menu).getByRole("menuitem", { name: "New chat" })).toBeTruthy()
    expect(within(menu).queryByRole("menuitem", { name: "Search…" })).toBeNull()
  })
})

/** Days off, as the gateway sends them: whole days with a name or none. */
const daysOff = (title: string | null, id = "busy_off") => ({
  id, kind: "unavailable" as const, note: null, title, start: `${TODAY}T00:00:00.000Z`, end: "2026-03-07T00:00:00.000Z", allDay: true, repeat: null,
  bufferBeforeMin: null, bufferAfterMin: null, seriesStart: `${TODAY}T00:00:00.000Z`, seriesEnd: "2026-03-07T00:00:00.000Z",
})

describe("a day off with a name", () => {
  it("says it in the tab's head and in its button's name, each of them when there are two", async () => {
    show(<DesktopCalendar withLists={false} />, { busy: [daysOff("Half-term"), daysOff("Boiler visit", "busy_off2")] })
    const off = await screen.findByRole("button", { name: "Off: Half-term, Boiler visit" })
    expect(within(off).getByTestId("off-name").textContent).toBe("Half-term, Boiler visit")
  })

  it("says it beside the sidebar's date, and in the date's name in the row of days", async () => {
    show(<SidebarDay />, { busy: [daysOff("Half-term")] })
    expect(within(await screen.findByRole("button", { name: "Off: Half-term" })).getByTestId("off-name")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Friday 6 Mar, today, day off: Half-term" })).toBeTruthy()
  })

  it("says it under the phone's day while it fits, always in that line's name, and in the menu that edits it", async () => {
    show(<PhoneCalendar />, { busy: [daysOff("Away")] })
    const line = await screen.findByTestId("scheduler-status")
    expect(line.textContent).toBe("Fri 6 Mar, Away, not run yet")
    expect(line.getAttribute("aria-label")).toBe("Friday 6 March, day off: Away. Scheduler: Not run yet")
    cleanup()
    show(<PhoneCalendar />, { busy: [daysOff("A fortnight by the sea")] })
    const long = await screen.findByTestId("scheduler-status")
    expect(long.textContent).toBe("Day off, not run yet")
    expect(long.getAttribute("aria-label")).toContain("day off: A fortnight by the sea")
    await userEvent.click(screen.getByRole("button", { name: "View: Day" }))
    expect(await screen.findByRole("menuitem", { name: "Edit days off: A fortnight by the sea" })).toBeTruthy()
  })

  it("says it in both months, and over the phone month's list", async () => {
    show(<PhoneCalendar />, { busy: [daysOff("Half-term")] })
    await screen.findByTestId("hours-scroll")
    await choose("Month")
    expect(within(await screen.findByTestId("phone-month")).getByRole("button", { name: /^Friday 6 Mar, today, day off: Half-term/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Off: Half-term" })).toBeTruthy()
    cleanup()
    setCalendarUi({ mode: "month" })
    show(<DesktopCalendar withLists={false} />, { busy: [daysOff("Half-term")] })
    expect((await screen.findByRole("button", { name: /^Friday 6 Mar, today, day off: Half-term/ })).closest("[role=gridcell]")!.textContent).toContain("Half-term")
  })
})

describe("the phone under its strip of tabs", () => {
  it("has one row of Due in place of two, and counts the rest", async () => {
    const due = ["TSK-1", "TSK-2", "TSK-3"].map((todoId) => ({ todoId, title: `Send ${todoId}`, dueAt: `${TODAY}T00:00:00.000Z`, dateOnly: true, kind: "soft" as const, state: null }))
    show(<PhoneCalendar />, { deadlines: due })
    expect((await screen.findByTestId("strips")).textContent).toBe("DueSend TSK-1Send TSK-21 more")
    cleanup()
    show(<UnderStripContext.Provider value><PhoneCalendar /></UnderStripContext.Provider>, { deadlines: due })
    expect((await screen.findByTestId("strips")).textContent).toBe("DueSend TSK-12 more")
  })
})

describe("things at the same time", () => {
  const at = (id: string, title: string, from: string, to: string) => block({ id, title, start: `${TODAY}T${from}:00.000Z`, end: `${TODAY}T${to}:00.000Z` })
  const together = [at("wb_4", "Fourth", "11:00", "12:00"), at("wb_2", "Second", "09:15", "11:00"), at("wb_1", "First", "09:00", "11:00"), at("wb_3", "Third", "09:30", "11:00")]
  const blocked = { ...daysOff("Focus"), id: "busy_1", kind: "block" as const, allDay: false, start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T13:00:00.000Z` }

  it("are gone through by the keyboard in the order of their times, with blocked time among them", async () => {
    show(<PhoneCalendar />, { blocks: together, busy: [blocked] })
    await screen.findByRole("button", { name: /^First/ })
    const names = [...document.querySelectorAll("[data-cal-item] > button")].map((card) => card.getAttribute("aria-label")!.split(",")[0])
    expect(names).toEqual(["First", "Second", "Third", "Focus", "Fourth"])
  })

  it("leave a short card's press on the empty time round it to that card, on a phone only", async () => {
    show(<PhoneCalendar />, { blocks: [at("wb_1", "Short", "09:00", "09:15")] })
    const card = await screen.findByRole("button", { name: /^Short/ })
    const place = card.closest<HTMLElement>("[data-cal-item]")!
    expect(place.dataset.short).toBe("")
    fireEvent.click(place)
    expect((await screen.findByTestId("block-detail")).textContent).toContain("Short")
    cleanup()
    show(<DesktopCalendar withLists={false} />, { blocks: [at("wb_1", "Short", "09:00", "09:15")] })
    const wide = (await screen.findByRole("button", { name: /^Short/ })).closest<HTMLElement>("[data-cal-item]")!
    expect(wide.dataset.short).toBeUndefined()
    fireEvent.click(wide)
    expect(screen.queryByTestId("block-detail")).toBeNull()
  })
})
