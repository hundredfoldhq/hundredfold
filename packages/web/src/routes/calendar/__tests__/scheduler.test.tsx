import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { CalendarSettingsWire, CalendarWire, RecentChangeWire, UndoWire } from "@/lib/calendar-api"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import SidebarDay from "../sidebar-day"
import { calendarFixture, lastRun, recentChange, run, SETTINGS } from "./fixtures"

/** T046b and T063: the scheduler's line, its history, Run now and Undo, each as the API says it is. */

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getCalendarSettings: vi.fn(), markChangesSeen: vi.fn(), startRun: vi.fn(), listRuns: vi.fn(), getRun: vi.fn(),
  previewUndoRun: vi.fn(), undoRun: vi.fn(), listChanges: vi.fn(), undoChange: vi.fn(),
}))
const signedIn = vi.hoisted(() => ({ principal: null as object | null }))
const gateway = vi.hoisted(() => ({ hear: undefined as ((event: unknown) => void) | undefined }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: signedIn.principal }) }))
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ connectionSeq: 1, subscribe: (hear: (event: unknown) => void) => { gateway.hear = hear; return () => { gateway.hear = undefined } } }),
}))

const TODAY = "2026-03-06"

/** What the gateway holds now; a read answers with it. */
let held: Partial<CalendarWire>
let settings: CalendarSettingsWire

function App({ phone }: { phone: boolean }) {
  useQueryInvalidation()
  return phone ? <PhoneCalendar /> : <DesktopCalendar withLists={false} />
}

async function show(data: Partial<CalendarWire> = {}, phone = false) {
  held = data
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><App phone={phone} /></MemoryRouter>
    </QueryClientProvider>,
  )
  return openStatus()
}

/** Everything about the scheduler is behind its one button. */
async function openStatus() {
  fireEvent.click(await screen.findByTestId("scheduler-status"))
  return screen.findByTestId("scheduler-bar")
}

/** The gateway says the calendar reads differently, and how it now does. */
function frame(kind: string, data: Partial<CalendarWire>) {
  held = data
  act(() => gateway.hear?.({ event: "company:changed", payload: { entity: "calendar", owner: "@operator", kind } }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(`${TODAY}T12:00:00.000Z`))
  resetCalendarUi()
  signedIn.principal = null
  settings = SETTINGS
  calls.getCalendar.mockImplementation(async () => calendarFixture(held))
  calls.getCalendarSettings.mockImplementation(async () => settings)
  calls.listRuns.mockResolvedValue({ runs: [] })
  calls.listChanges.mockResolvedValue({ changes: [] })
  calls.getRun.mockImplementation(async (id: string) => run({ id }))
})
afterEach(() => vi.useRealTimers())

describe("the scheduler's line", () => {
  it("follows the gateway from never run, through a run, to what it did, with no polling", async () => {
    const bar = await show({ nextRunAt: `${TODAY}T13:00:00.000Z` })
    expect(bar.textContent).toContain("Not run yet")
    expect(bar.textContent).toContain("Next\u00a0~13:00")
    const reads = calls.getCalendar.mock.calls.length
    frame("run", { lastRun: lastRun({ status: "running", endedAt: null }) })
    await waitFor(() => expect(bar.textContent).toContain("RunningStarted 11:02"))
    frame("run", { lastRun: lastRun({ changeCount: 2 }) })
    await waitFor(() => expect(bar.textContent).toContain("2 changes"))
    // Read again when told to, and only then.
    expect(calls.getCalendar.mock.calls.length).toBe(reads + 2)
    frame("run", { lastRun: lastRun({ status: "failed", failReason: "deadline" }) })
    await waitFor(() => expect(bar.textContent).toContain("Stopped at its deadline"))
  })

  it("is on hold with what is wrong in the config file", async () => {
    settings = { ...SETTINGS, configProblems: ["engine x is not one the operator allows"] }
    const bar = await show({ lastRun: lastRun() })
    await waitFor(() => expect(bar.textContent).toContain("On hold"))
    expect(within(bar).getByRole("list", { name: "Problems in the config file" }).textContent).toContain("engine x is not one the operator allows")
  })

  it("is on hold for a model with no known price, says which, and does not blame the file", async () => {
    settings = { ...SETTINGS, runsHeld: "The price of the model x is not known, and the monthly limit can't be applied to it." }
    const bar = await show({ lastRun: lastRun() })
    await waitFor(() => expect(bar.textContent).toContain("On holdIts model's price is not known"))
    expect(bar.textContent).toContain("The price of the model x is not known")
    expect(bar.textContent).not.toContain("config file")
    expect(within(bar).queryByRole("list")).toBeNull()
  })

  it("is on the phone too", async () => {
    const bar = await show({ lastRun: lastRun({ changeCount: 1 }) }, true)
    expect(bar.textContent).toContain("Up to date")
    expect(within(bar).getByRole("button", { name: "Run the scheduler now" })).toBeTruthy()
  })
})

describe("the sync's status", () => {
  const sync = (patch: Partial<CalendarWire["sync"]>) => ({ sync: { connected: true, lastSyncAt: `${TODAY}T11:45:00.000Z`, status: "ok", lastError: null, ...patch } })

  it("follows the gateway from synced to failing and back, and says what puts it right", async () => {
    await show(sync({}))
    expect(screen.getByText("Synced 11:45")).toBeTruthy()
    frame("sync", sync({ status: "error", lastError: "Google is unavailable" }))
    const alert = await screen.findByText(/Google Calendar isn't syncing/)
    // The button says it too, without being opened.
    expect(screen.getByTestId("scheduler-status").textContent).toBe("Google isn't syncing")
    expect(alert.parentElement!.textContent).toBe("Google Calendar isn't syncing: Google is unavailable. It is tried again by itself. If it goes on failing, see Settings → Calendar. Last synced 11:45.")
    frame("sync", sync({ status: "auth_expired", lastError: "Google access has expired or was removed. Connect Google again in the calendar's settings." }))
    await waitFor(() => expect(screen.getByText(/Google Calendar isn't syncing/).parentElement!.textContent).toBe("Google Calendar isn't syncing: Google access has expired or was removed. Reconnect it in Settings → Calendar. Last synced 11:45."))
    frame("sync", sync({ lastSyncAt: `${TODAY}T11:58:00.000Z` }))
    await screen.findByText(/Synced 11:58/)
    expect(screen.getByTestId("scheduler-status").textContent).toBe("Not run yet")
    expect(screen.queryByText(/Google Calendar isn't syncing/)).toBeNull()
  })

  it("is not there when nothing is connected", async () => {
    await show()
    expect(screen.queryByText("Google")).toBeNull()
  })
})

describe("Run now", () => {
  const press = (bar: HTMLElement) => fireEvent.click(within(bar).getByRole("button", { name: "Run the scheduler now" }))

  it("starts a run, and the line shows it", async () => {
    const bar = await show({ lastRun: lastRun() })
    calls.startRun.mockImplementation(async () => {
      held = { lastRun: lastRun({ id: "run_2", status: "running", endedAt: null }) }
      return { runId: "run_2" }
    })
    press(bar)
    await waitFor(() => expect(bar.textContent).toContain("Running"))
    expect(calls.startRun).toHaveBeenCalledWith(undefined)
    expect(within(bar).queryByRole("alert")).toBeNull()
  })

  it.each([
    [{ skipped: "daily_cap" }, "used its runs for today"],
    [{ skipped: "monthly_cost_cap" }, "spending limit"],
    [{ skipped: "config_problem" }, "config file has a problem"],
    [{ skipped: "unpriced_model" }, "price of the model is not known"],
    [{ skipped: "concurrency" }, "Waiting"],
  ])("says why none started: %j", async (answer, words) => {
    const bar = await show({ lastRun: lastRun() })
    calls.startRun.mockResolvedValue(answer)
    press(bar)
    expect((await within(bar).findByRole("alert")).textContent).toContain(words)
  })

  it("asks for nothing while a run is going, and says so until it ends", async () => {
    const bar = await show({ lastRun: lastRun({ status: "running", endedAt: null }) })
    press(bar)
    expect((await within(bar).findByRole("alert")).textContent).toContain("already going")
    expect(calls.startRun).not.toHaveBeenCalled()
    frame("run", { lastRun: lastRun() })
    await waitFor(() => expect(within(bar).queryByRole("alert")).toBeNull())
  })

  it("says another run follows when one had started unseen, though the line then changes", async () => {
    const bar = await show({ lastRun: lastRun() })
    calls.startRun.mockImplementation(async () => {
      held = { lastRun: lastRun({ id: "run_2", status: "running", endedAt: null }) }
      return { followUp: true }
    })
    press(bar)
    await waitFor(() => expect(bar.textContent).toContain("Running"))
    expect(within(bar).getByRole("alert").textContent).toContain("Another follows")
  })
})

const CHANGE = { kind: "moved", blockId: "wb_1", todoId: "TSK-1", title: "Write the plan", start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z`, from: { start: `${TODAY}T08:00:00.000Z`, end: `${TODAY}T09:00:00.000Z` }, reason: "A meeting landed", actor: "run:run_1", at: "" } as const

const MOVED = { op: "move", todoId: "TSK-1", title: "Write the plan", blockId: "wb_1", before: { start: `${TODAY}T08:00:00.000Z`, end: `${TODAY}T09:00:00.000Z` }, after: { start: `${TODAY}T10:00:00.000Z`, end: `${TODAY}T11:00:00.000Z` }, why: "A meeting landed" } as const

const PREVIEW: UndoWire = {
  restored: [{ op: "move", todoId: "TSK-1", title: "Write the plan", blockId: "wb_1" }],
  notRestored: [{ op: "move", todoId: "TSK-2", title: "Call the bank", blockId: "wb_2", reason: "It changed since the run" }],
}

describe("what moved", () => {
  it("is listed with its reasons, said on the button, and marked reviewed", async () => {
    calls.markChangesSeen.mockResolvedValue({})
    const bar = await show({ lastRun: lastRun({ changeCount: 1 }), changedSinceSeen: [CHANGE, { ...CHANGE, blockId: "wb_3", todoId: "TSK-3", title: "Plan the trip", reason: null, reasonWithheld: true }] })
    expect(screen.getByTestId("scheduler-status").textContent).toBe("2 moved")
    expect(within(bar).getByRole("heading", { name: "2 blocks moved at 11:02" })).toBeTruthy()
    const [moved, hidden] = within(await screen.findByTestId("changes-review")).getAllByRole("listitem")
    expect(moved!.textContent).toBe("Write the planFri 6 · 08:00 to Fri 6 · 10:00. A meeting landed")
    expect(hidden!.textContent).toContain("Private. The scheduler was shown a board you are not on.")
    fireEvent.click(within(bar).getByRole("button", { name: "Mark reviewed" }))
    await waitFor(() => expect(calls.markChangesSeen).toHaveBeenCalledWith(undefined))
  })

  it("offers Undo only for a last run that changed something", async () => {
    const bar = await show({ lastRun: lastRun({ changeCount: 0 }), changedSinceSeen: [CHANGE] })
    expect(within(bar).queryByRole("button", { name: /Undo/ })).toBeNull()
    frame("run", { lastRun: lastRun({ changeCount: 1 }), changedSinceSeen: [CHANGE] })
    await within(bar).findByRole("button", { name: /Undo/ })
    frame("run", { lastRun: lastRun({ status: "undone", changeCount: 1 }) })
    await waitFor(() => expect(within(bar).queryByRole("button", { name: /Undo/ })).toBeNull())
  })
})

describe("undoing a run", () => {
  it("says first what goes back and what stays, and then what did", async () => {
    calls.previewUndoRun.mockResolvedValue(PREVIEW)
    calls.getRun.mockResolvedValue(run({ changes: [MOVED] }))
    // Something else was touched between the question and the answer: the result is the gateway's own.
    calls.undoRun.mockResolvedValue({ restored: [], notRestored: [{ ...PREVIEW.restored[0]!, reason: "It changed since the run" }, PREVIEW.notRestored[0]!] })
    const bar = await show({ lastRun: lastRun({ changeCount: 2 }) })
    fireEvent.click(within(bar).getByRole("button", { name: "Undo the last run" }))
    const preview = await screen.findByTestId("undo-preview")
    expect(calls.undoRun).not.toHaveBeenCalled()
    await waitFor(() => expect(within(preview).getByRole("region", { name: "Will be put back" }).textContent).toContain("Back to Fri 6 · 08:00"))
    expect(within(preview).getByRole("region", { name: "Will stay as it is" }).textContent).toContain("Call the bankIt changed since the run")
    fireEvent.click(within(preview).getByRole("button", { name: "Undo run" }))
    const result = await screen.findByTestId("undo-result")
    expect(calls.undoRun).toHaveBeenCalledWith("run_1")
    expect(within(result).getByRole("status").textContent).toBe("Run undone. 0 changes put back. 2 changes were left as they are.")
    expect(within(result).getByRole("region", { name: "Left as it is" }).textContent).toContain("Write the plan")
  })

  it("says when the run also changed what the reader may not see, and still undoes that", async () => {
    calls.previewUndoRun.mockResolvedValue({ restored: [], notRestored: PREVIEW.notRestored, hidden: true })
    calls.undoRun.mockResolvedValue({ restored: [], notRestored: PREVIEW.notRestored, hidden: true })
    const bar = await show({ lastRun: lastRun({ changeCount: 1 }) })
    fireEvent.click(within(bar).getByRole("button", { name: "Undo the last run" }))
    const preview = await screen.findByTestId("undo-preview")
    expect(preview.textContent).not.toContain("everything this run did")
    expect(preview.textContent).toContain("also changed work on boards you are not on, which is not listed. It goes back too, unless it has changed since.")
    fireEvent.click(within(preview).getByRole("button", { name: "Undo run" }))
    expect((await screen.findByTestId("undo-result")).textContent).toContain("It went back too, unless it had changed since.")
  })

  it("is not offered when nothing can go back, or when the gateway refuses it", async () => {
    calls.previewUndoRun.mockResolvedValue({ restored: [], notRestored: PREVIEW.notRestored })
    const bar = await show({ lastRun: lastRun({ changeCount: 1 }) })
    fireEvent.click(within(bar).getByRole("button", { name: "Undo the last run" }))
    const preview = await screen.findByTestId("undo-preview")
    expect(preview.textContent).toContain("There is nothing to put back")
    expect((within(preview).getByRole("button", { name: "Undo run" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(preview).getByRole("button", { name: "Keep it" }))
    await waitFor(() => expect(screen.queryByTestId("undo-preview")).toBeNull())
    calls.previewUndoRun.mockRejectedValue(new ApiError(409, "A run is in progress"))
    fireEvent.click(within(await openStatus()).getByRole("button", { name: "Undo the last run" }))
    expect((await screen.findByText(/can't be undone/)).textContent).toContain("A run is in progress")
  })
})

describe("the scheduler's history", () => {
  const open = async (data: Partial<CalendarWire> = {}) => fireEvent.click(within(await show(data)).getByRole("button", { name: "Calendar history" }))

  it("says there is none before the first run", async () => {
    await open()
    expect(await screen.findByText(/has not run yet/)).toBeTruthy()
  })

  it("steps from the list to a run, its undo and back", async () => {
    calls.listRuns.mockResolvedValue({ runs: [run({ id: "run_9", changes: [MOVED] }), run({ id: "run_8", changes: [MOVED] })] })
    calls.getRun.mockImplementation(async (id: string) => run({
      id, changes: [MOVED], summary: "Cleared the morning.\n\nDecided against:\n- Moving Tuesday",
      rejected: [{ todoId: "TSK-4", title: "Too long", change: { op: "place", todoId: "TSK-4" }, reason: "It is outside the schedule" }],
      atRisk: [{ kind: "needs_estimate", todoId: "TSK-5", title: "Unsized" }],
    }))
    calls.previewUndoRun.mockResolvedValue(PREVIEW)
    await open()
    const list = await screen.findByTestId("runs-list")
    fireEvent.click(within(list).getAllByRole("button")[0]!)
    const detail = await screen.findByTestId("run-detail")
    for (const words of ["Cleared the morning.", "- Moving Tuesday", "A meeting landed", "It is outside the schedule", "Needs an estimate"]) expect(detail.textContent).toContain(words)
    fireEvent.click(within(detail).getByRole("button", { name: "Undo run…" }))
    await screen.findByTestId("undo-preview")
    expect(calls.previewUndoRun).toHaveBeenCalledWith("run_9")
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await screen.findByTestId("run-detail")
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    fireEvent.click(within(await screen.findByTestId("runs-list")).getAllByRole("button")[1]!)
    const older = await screen.findByTestId("run-detail")
    expect(older.textContent).toContain("Only the last applied run can be undone")
    expect(within(older).queryByRole("button", { name: /Undo/ })).toBeNull()
  })

  it("says in a plain line that a run's words are private, and shows none", async () => {
    const withheld = run({ summary: null, reasonWithheld: true, changes: [{ ...MOVED, why: "" }] })
    calls.listRuns.mockResolvedValue({ runs: [withheld] })
    calls.getRun.mockResolvedValue(withheld)
    await open()
    fireEvent.click(within(await screen.findByTestId("runs-list")).getByRole("button"))
    const detail = await screen.findByTestId("run-detail")
    expect(detail.textContent).toContain("Its reasons: Private. The scheduler was shown a board you are not on.")
    expect(detail.textContent).toContain("Write the plan")
  })

  it("says why a run failed and why one was skipped", async () => {
    calls.listRuns.mockResolvedValue({ runs: [run({ id: "a", status: "failed", failReason: "session_error" }), run({ id: "b", status: "skipped", skipReason: "engine_unavailable", summary: null }), run({ id: "c", status: "skipped", skipReason: "unpriced_model", summary: null }), run({ id: "d", status: "skipped", skipReason: "monthly_cost_cap", summary: "This member's limit is $0, so none of their employees' work or scheduler runs start. An owner can raise it." })] })
    await open()
    const rows = within(await screen.findByTestId("runs-list")).getAllByRole("listitem")
    expect(rows.map((row) => row.textContent)).toEqual([
      "11:02FailedIts session failed · The hourly check", "Skipped 11:02 · Its engine could not be used", "Skipped 11:02 · The model's price is not known",
      // A run a board member's allowance stopped says its own reason, not the skip reason it is filed under.
      "Skipped 11:02 · This member's limit is $0, so none of their employees' work or scheduler runs start. An owner can raise it.",
    ])
  })
})

describe("what others changed", () => {
  /** The gateway's list, whichever sources are asked for. */
  let changes: RecentChangeWire[]
  const open = async (phone = false) => {
    calls.listChanges.mockImplementation(async (_owner: unknown, _limit: number, source?: string) => ({ changes: changes.filter((change) => !source || change.source === source) }))
    fireEvent.click(within(await show({}, phone)).getByRole("button", { name: "Calendar history" }))
    fireEvent.click(await screen.findByRole("tab", { name: "Recent changes" }))
  }
  const rows = async () => within(await screen.findByTestId("recent-changes")).getAllByRole("listitem")

  it("says there is none", async () => {
    changes = []
    await open()
    expect(await screen.findByText(/No changes by anyone else/)).toBeTruthy()
  })

  it("says who changed what and when, and puts one back", async () => {
    changes = [recentChange(), recentChange({ id: "chg_2", at: `${TODAY}T09:00:00.000Z`, entity: "config", todoId: undefined, title: undefined, before: null, after: { version: "b" }, reason: null, undoable: false })]
    calls.undoChange.mockImplementation(async () => {
      changes = [{ ...changes[0]!, undoable: false }, changes[1]!]
      return { undone: true }
    })
    await open()
    const [moved, config] = await rows()
    for (const words of ["10:40", "planner", "TSK-1 Write the plan", "Fri 6 Mar, 08:00–09:00 → Fri 6 Mar, 14:00–15:00", "Why You asked for the afternoon"]) expect(moved!.textContent).toContain(words)
    expect(config!.textContent).toContain("This kind of change can't be undone here.")
    expect(within(config!).queryByRole("button")).toBeNull()
    fireEvent.click(within(moved!).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(within(moved!).getByRole("status").textContent).toBe("Undone."))
    expect(calls.undoChange.mock.calls).toEqual([["chg_1"]])
    expect(within(moved!).queryByRole("button")).toBeNull()
  })

  it("says so when the block was edited since: told by a frame, or refused on the press", async () => {
    changes = [recentChange(), recentChange({ id: "chg_2", entityId: "wb_2" })]
    await open()
    changes = [changes[0]!, { ...changes[1]!, undoable: false }]
    frame("block", {})
    await waitFor(async () => expect((await rows())[1]!.textContent).toContain("Can't be undone: it has changed since"))
    calls.undoChange.mockRejectedValue(new ApiError(409, "What it changed has moved on since, so there is nothing to put back"))
    fireEvent.click(within((await rows())[0]!).getByRole("button", { name: "Undo" }))
    expect((await screen.findByRole("alert")).textContent).toBe("Not undone. What it changed has moved on since, so there is nothing to put back.")
  })

  it("tells a member which changes were automatic, though the gateway gives them its generic authors", async () => {
    signedIn.principal = { kind: "member", user: { id: "usr_1", displayName: "Mia" }, boards: [] }
    changes = [
      recentChange({ id: "a", at: `${TODAY}T10:04:00.000Z`, actor: "agent", source: "placer", undoable: false }),
      recentChange({ id: "b", at: `${TODAY}T10:03:00.000Z`, actor: "system", source: "run", runId: "run_7", undoable: false }),
      recentChange({ id: "c", at: `${TODAY}T10:02:00.000Z`, actor: "agent", source: "sync", undoable: false }),
      recentChange({ id: "d", at: `${TODAY}T10:01:00.000Z`, actor: "agent", source: "tool" }),
      recentChange({ id: "e", at: `${TODAY}T10:00:00.000Z`, actor: "operator", source: "web" }),
    ]
    await open()
    const all = await rows()
    expect(all.map((row) => row.querySelector("p")!.textContent)).toEqual(["10:04The planner", "10:03The scheduler", "10:02Google Calendar", "10:01Agent", "10:00Operator"])
    expect(all.map((row) => within(row).queryAllByRole("button", { name: "Undo" }).length)).toEqual([0, 0, 0, 1, 1])
    // A run is undone whole, so its row leads them to it.
    fireEvent.click(within(all[1]!).getByRole("button", { name: "Open the run" }))
    await screen.findByTestId("run-detail")
    expect(calls.getRun).toHaveBeenCalledWith("run_7")
  })

  it("says who a board member's employee was in the gateway's words, to the member and to anyone else who can read the row, and not as the generic actor", async () => {
    const label = "Pat (for Mia, a board member)"
    for (const principal of [{ kind: "member", user: { id: "usr_1", displayName: "Mia" }, boards: [] }, { kind: "operator" }] as const) {
      signedIn.principal = principal
      changes = [
        recentChange({ id: "a", at: `${TODAY}T10:04:00.000Z`, actor: "agent", actorLabel: label }),
        recentChange({ id: "b", at: `${TODAY}T10:01:00.000Z`, actor: "agent" }),
      ]
      await open()
      const [labelled, plain] = await rows()
      expect(labelled!.querySelector("p")!.textContent).toBe(`10:04${label}`)
      expect(within(labelled!).getByTestId("employee-for-member").textContent).toBe(label)
      expect(plain!.querySelector("p")!.textContent!.toLowerCase()).toBe("10:01agent")
      expect(within(plain!).queryByTestId("employee-for-member")).toBeNull()
      cleanup()
    }
  })

  it("wraps a long label of such an employee whole, and never cuts it", async () => {
    const label = `${"Pat the long-named planner ".repeat(6)}(for Mia, a board member)`
    changes = [recentChange({ actor: "agent", actorLabel: label })]
    await open(true)
    const [row] = await rows()
    const words = within(row!).getByTestId("employee-for-member")
    expect(words.textContent).toBe(label)
    expect(words.className).toContain("[overflow-wrap:anywhere]")
    expect(words.className).not.toMatch(/truncate|line-clamp|text-ellipsis/)
  })

  it("names the calendar for its own skip, to the operator and to a member, and says how to bring the Todo back", async () => {
    const skip = { source: "api" as const, entity: "series" as const, before: null, after: { skipped: "TSK-1", outcome: "skipped" }, undoable: false }
    for (const [actor, principal] of [["calendar", { kind: "operator" }], ["agent", { kind: "member", user: { id: "usr_1", displayName: "Mia" }, boards: [] }]] as const) {
      signedIn.principal = principal
      changes = [recentChange({ ...skip, actor })]
      await open()
      const [row] = await rows()
      expect(row!.querySelector("p")!.textContent).toBe("10:40The calendar")
      for (const words of ["Write the plan", "Skipped", "reopen the Todo"]) expect(row!.textContent).toContain(words)
      cleanup()
    }
  })

  it("folds the Todos repeating ones made into one row of the calendar's, which opens to name them", async () => {
    const made = (id: string, title: string) => recentChange({ id, title, todoId: `TSK-${id}`, entity: "todo_schedule", actor: "calendar", source: "api", before: null, after: { seriesId: "ser_1", autoSchedule: true }, reason: null, undoable: false })
    changes = [made("1", "Water the plants"), made("2", "Feed the cat")]
    await open()
    const all = await rows()
    expect(all.map((row) => row.textContent)).toEqual(["10:40The calendar2 Todos added by repeating Todos"])
    fireEvent.click(within(all[0]!).getByRole("button"))
    for (const words of ["TSK-1 Water the plants", "TSK-2 Feed the cat", "Added by its repeating Todo"]) expect(all[0]!.textContent).toContain(words)
  })

  it("takes Undo off the row that went back with another, as a block's done time does with its Todo's progress", async () => {
    changes = [
      recentChange({ id: "chg_2", entity: "todo_schedule", entityId: "TSK-1", before: { progressMin: 0 }, after: { progressMin: 30 } }),
      recentChange({ id: "chg_1", after: { ...recentChange().before, doneMin: 30 } }),
    ]
    calls.undoChange.mockImplementation(async () => {
      changes = changes.map((change) => ({ ...change, undoable: false }))
      return { undone: true }
    })
    await open()
    const [progress, block] = await rows()
    fireEvent.click(within(block!).getByRole("button", { name: "Undo" }))
    await waitFor(() => expect(block!.textContent).toContain("Undone."))
    // No frame told it: the list is read again after the undo itself.
    expect(within(progress!).queryByRole("button")).toBeNull()
    expect(progress!.textContent).toContain("Can't be undone: it has changed since or was undone already.")
    expect(calls.undoChange.mock.calls).toEqual([["chg_1"]])
  })

  it.each([
    [409, "calendar_schedule_in_use", "Open Todos use that schedule (2)"],
    [409, "calendar_schedule_default", "That is the calendar's default schedule: choose another default first"],
    [409, "calendar_schedule_name_taken", "That calendar already has a schedule of this name"],
    [400, "bad_request", "There is no schedule called evenings."],
    [403, "calendar_owner_forbidden", "That Todo is on a calendar you may not use"],
  ])("says why an undo was refused, whatever the reason, and lets it be tried again: %i %s", async (status, code, message) => {
    changes = [recentChange({ entity: "schedule", entityId: "evenings", todoId: undefined, title: undefined, before: null, after: { name: "Evenings", timeZone: null, weekly: {} } })]
    calls.undoChange.mockRejectedValueOnce(new ApiError(status, message, code))
    await open()
    const [row] = await rows()
    fireEvent.click(within(row!).getByRole("button", { name: "Undo" }))
    expect((await within(row!).findByRole("alert")).textContent).toBe(`Not undone. ${message.replace(/\.$/, "")}.`)
    calls.undoChange.mockResolvedValue({ undone: true })
    fireEvent.click(await within(row!).findByRole("button", { name: "Undo" }))
    await waitFor(() => expect(within(row!).getByRole("status").textContent).toBe("Undone."))
    expect(within(row!).queryByRole("alert")).toBeNull()
  })

  it("gives a run's changes as one row that opens the run, with a private reason told as that", async () => {
    const ran = { actor: "run:run_7", source: "run", runId: "run_7", undoable: false } as const
    changes = [recentChange({ id: "chg_1", ...ran, reason: null }), recentChange({ id: "chg_2", ...ran, todoId: "TSK-2", title: "Call the bank", before: null })]
    await open()
    const [row] = await rows()
    expect(row!.textContent).toContain("The scheduler1 block added, 1 moved")
    fireEvent.click(within(row!).getByRole("button", { expanded: false }))
    expect(row!.textContent).toContain("Why Private. The scheduler was shown a board you are not on.")
    expect(within(row!).queryByRole("button", { name: "Undo" })).toBeNull()
    fireEvent.click(within(row!).getByRole("button", { name: "Open the run" }))
    await screen.findByTestId("run-detail")
    expect(calls.getRun).toHaveBeenCalledWith("run_7")
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    expect((await screen.findByRole("tab", { name: "Recent changes" })).getAttribute("aria-selected")).toBe("true")
  })

  it("keeps an employee's change that a page of the planner's moves has pushed out", async () => {
    changes = []
    await open()
    const move = (index: number) => recentChange({ id: `chg_p${index}`, actor: "placer", source: "placer", undoable: false })
    const own = recentChange({ id: "chg_old", at: `${TODAY}T01:00:00.000Z` })
    calls.listChanges.mockImplementation(async (_owner: unknown, limit: number, source?: string) => ({ changes: source === "tool" ? [own] : source ? [] : Array.from({ length: limit }, (_, index) => move(index)) }))
    frame("block", {})
    await waitFor(async () => expect(await rows()).toHaveLength(2))
    expect(within((await rows())[1]!).getByRole("button", { name: "Undo" })).toBeTruthy()
  })
})

describe("the sidebar's row", () => {
  const EXPIRED = { connected: true, lastSyncAt: null, status: "auth_expired", lastError: "Google access has expired or was removed." } as const

  async function row(data: Partial<CalendarWire>, patch: Partial<CalendarSettingsWire> = {}) {
    held = { lastRun: lastRun(), ...data }
    settings = { ...SETTINGS, ...patch }
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><SidebarDay /></MemoryRouter></QueryClientProvider>)
    await screen.findByTestId("hours-scroll")
    await act(async () => { await Promise.resolve() })
    return screen.queryByRole("button", { name: /^Scheduler/ })
  }

  it("is not there when all is well", async () => {
    expect(await row({})).toBeNull()
  })

  it.each([
    ["Google access that has expired", { sync: EXPIRED }, {}, "SchedulerGoogle isn't syncing"],
    ["a config file with a problem", {}, { configProblems: ["engine x is not one the operator allows"] }, "SchedulerOn hold"],
    ["a price that is not known", {}, { runsHeld: "The price of the model x is not known." }, "SchedulerOn hold"],
  ])("is there, as a warning, for %s", async (_what, data, patch, words) => {
    const found = await row(data, patch)
    expect(found?.textContent).toBe(words)
    expect(found?.dataset.warn).toBe("")
  })
})
