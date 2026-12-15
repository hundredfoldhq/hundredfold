import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { CalendarSettingsWire, CalendarWire, UndoWire } from "@/lib/calendar-api"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import { resetCalendarUi } from "../calendar-store"
import { DesktopCalendar } from "../desktop-calendar"
import { PhoneCalendar } from "../phone/phone-calendar"
import { calendarFixture, lastRun, run, SETTINGS } from "./fixtures"

/** T046b and T063: the scheduler's line, its history, Run now and Undo, each as the API says it is. */

const calls = vi.hoisted(() => ({
  getCalendar: vi.fn(), getCalendarSettings: vi.fn(), markChangesSeen: vi.fn(), startRun: vi.fn(), listRuns: vi.fn(), getRun: vi.fn(),
  previewUndoRun: vi.fn(), undoRun: vi.fn(),
}))
const gateway = vi.hoisted(() => ({ hear: undefined as ((event: unknown) => void) | undefined }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))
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
  settings = SETTINGS
  calls.getCalendar.mockImplementation(async () => calendarFixture(held))
  calls.getCalendarSettings.mockImplementation(async () => settings)
  calls.listRuns.mockResolvedValue({ runs: [] })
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
    await waitFor(() => expect(bar.textContent).toContain("On holdIts model has no known price"))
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
    expect(screen.getByText(/Google Calendar · Synced 11:45/)).toBeTruthy()
    frame("sync", sync({ status: "error", lastError: "Google is unavailable" }))
    const alert = await screen.findByText(/isn't syncing/)
    expect(alert.parentElement!.textContent).toBe("Google Calendar isn't syncing: Google is unavailable. It is tried again by itself. If it goes on failing, see Settings → Calendar. Last synced 11:45.")
    frame("sync", sync({ status: "auth_expired", lastError: "Google access has expired." }))
    await waitFor(() => expect(screen.getByText(/isn't syncing/).parentElement!.textContent).toContain("Google access has expired. Reconnect it in Settings → Calendar."))
    frame("sync", sync({ lastSyncAt: `${TODAY}T11:58:00.000Z` }))
    await screen.findByText(/Synced 11:58/)
    expect(screen.queryByText(/isn't syncing/)).toBeNull()
  })

  it("is not there when nothing is connected", async () => {
    await show()
    expect(screen.queryByText(/Google Calendar/)).toBeNull()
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
    [{ skipped: "unpriced_model" }, "price of the model it runs on is not known"],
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
  it("is listed with its reasons and the run, and marked reviewed", async () => {
    calls.markChangesSeen.mockResolvedValue({})
    const bar = await show({ lastRun: lastRun({ changeCount: 1 }), changedSinceSeen: [CHANGE, { ...CHANGE, blockId: "wb_3", todoId: "TSK-3", title: "Plan the trip", reason: null, reasonWithheld: true }] })
    expect(bar.textContent).toContain("Scheduler moved 2 blocks")
    fireEvent.click(within(bar).getByRole("button", { name: "Review" }))
    const review = await screen.findByTestId("changes-review")
    expect(review.textContent).toContain("A meeting landed")
    expect(review.textContent).toContain("Why Private. The scheduler was shown a board you are not on.")
    await waitFor(() => expect(review.textContent).toContain("Triggered byThe hourly check"))
    expect(review.textContent).toContain("11:02 – 11:03 · claude · model-x · $0.04")
    fireEvent.click(within(review).getByRole("button", { name: "Mark reviewed" }))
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
    fireEvent.click(within(bar).getByRole("button", { name: "Undo the last run" }))
    expect((await screen.findByText(/can't be undone/)).textContent).toContain("A run is in progress")
  })
})

describe("the scheduler's history", () => {
  const open = async (data: Partial<CalendarWire> = {}) => fireEvent.click(within(await show(data)).getByRole("button", { name: "Scheduler runs" }))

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
    calls.listRuns.mockResolvedValue({ runs: [run({ id: "a", status: "failed", failReason: "session_error" }), run({ id: "b", status: "skipped", skipReason: "engine_unavailable" }), run({ id: "c", status: "skipped", skipReason: "unpriced_model" })] })
    await open()
    const rows = within(await screen.findByTestId("runs-list")).getAllByRole("listitem")
    expect(rows.map((row) => row.textContent)).toEqual([
      "11:02FailedIts session failed · The hourly check", "Skipped 11:02 · Its engine could not be used", "Skipped 11:02 · Its model had no known price",
    ])
  })
})
