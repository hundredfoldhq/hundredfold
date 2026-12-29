import { fireEvent, render, screen, within } from "@testing-library/react"
import type React from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { BoardWalkStatus, StartedSession, TickRecord } from "@/lib/api-auto-dispatch"

/**
 * The Auto-Dispatch page after the board walk: read-only. It shows the walk's
 * settings and ticks, and every session started per engine whatever started
 * it — a board-walk start and a manual one alike — and has no controls left for
 * the deleted idle-capacity policy.
 */

const reads = vi.hoisted(() => ({
  getBoardWalkStatus: vi.fn(),
  getBoardWalkTicks: vi.fn(),
  getStartedSessions: vi.fn(),
  getUsageSamples: vi.fn(),
}))

vi.mock("@/lib/api-auto-dispatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-auto-dispatch")>()
  return { ...actual, ...reads }
})
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ connectionSeq: 1, connected: true }) }))

import AutoDispatchPage from "../page"

const status: BoardWalkStatus = {
  path: "/home/op/.hundredfold/board-walk.md",
  exists: true,
  settings: {
    employee: "assistant", model: "sonnet",
    actions: { release: true, park: true, flagStuck: true, dispatch: false, comment: true },
  },
  problems: [],
  retiredKeys: [],
  job: { id: "board-walk", name: "Board walk", enabled: true, schedule: "0 * * * *", timezone: "Europe/London" },
  scheduled: true,
  running: false,
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const tick: TickRecord = {
  at: new Date(Date.now() - 10 * 60_000).toISOString(),
  trigger: "schedule",
  outcome: "ok",
  summary: "1 released. One gate met. Dispatch: dispatch is switched off.",
  sessionId: "walk-1",
  entries: [
    { kind: "release", workItemId: "ABC-7", reason: "not before 30 September has passed", outcome: "moved to backlog" },
    { kind: "hold", reason: "dispatch is switched off", outcome: "dispatch is switched off" },
  ],
}

/** A busy tick: one of each verdict, plus a stuck one, so the groups and the filter have work. */
const busyTick: TickRecord = {
  at: ago(5),
  trigger: "manual",
  outcome: "ok",
  summary: "1 started, 1 refused, 1 flagged stuck",
  modelSummary: "Started ABC-11; ABC-12 waits on the operator.",
  sessionId: "walk-2",
  durationMs: 42_000,
  entries: [
    { kind: "ready", workItemId: "ABC-10", reason: "its gates are met", outcome: "left alone" },
    { kind: "dispatch", workItemId: "ABC-11", reason: "ready and the five-hour window has room", outcome: "started the Todo Dispatcher", sessionId: "d-11" },
    { kind: "refused", workItemId: "ABC-13", reason: "ready", outcome: "it refuses automatic starts (autoStart off)" },
    { kind: "stuck", workItemId: "ABC-12", reason: "blocked on the operator for three days", outcome: "flagged with a comment" },
    { kind: "gated", workItemId: "ABC-14", reason: "not before Monday", outcome: "left alone" },
    { kind: "unclear", workItemId: "ABC-15", reason: "the gate names a PR that is not linked", outcome: "left alone" },
  ],
}

const session = (over: Partial<StartedSession>): StartedSession => ({
  id: "s", engine: "claude", model: "sonnet", employee: "todo-dispatcher", title: "Dispatch ABC-1", source: "web",
  status: "idle", createdAt: new Date(Date.now() - 30 * 60_000).toISOString(), startedBy: "dispatch", ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  reads.getBoardWalkStatus.mockResolvedValue(status)
  reads.getBoardWalkTicks.mockResolvedValue([tick])
  reads.getStartedSessions.mockResolvedValue([
    session({ id: "walk-start", title: "Dispatch ABC-2", startedBy: "board-walk-dispatch" }),
    session({ id: "manual", title: "Dispatch ABC-3", startedBy: "dispatch" }),
    session({ id: "codex-chat", engine: "codex", employee: "writer", title: "Draft the post", startedBy: "chat" }),
  ])
  reads.getUsageSamples.mockResolvedValue({ samples: [] })
})

describe("the Auto-Dispatch page", () => {
  it("leads with the walk at a glance: state, schedule, cron link, actions and rules", async () => {
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const card = await screen.findByTestId("board-walk")
    expect(within(card).getByTestId("walk-state").textContent).toBe("Scheduled")
    expect(within(card).getByText("0 * * * *")).toBeTruthy()
    expect(within(card).getByText("Europe/London")).toBeTruthy()
    expect(within(card).getByText("Switched off: dispatch")).toBeTruthy()
    expect(within(card).getByText(status.path)).toBeTruthy()
    expect(within(card).getByText("on sonnet")).toBeTruthy()
    // When it runs is its cron job, linked for run-now, rescheduling and the switch.
    expect(within(card).getByRole("link", { name: "Board walk" }).getAttribute("href")).toBe("/cron/board-walk")
    // The next run comes from the cron expression, in the job's zone.
    expect(within(card).getByTestId("walk-next-run").textContent).toMatch(/in \d+m|in 1h/)
    // The last run links its turn.
    expect(within(within(card).getByTestId("walk-last-run")).getByRole("link", { name: /Turn/ }).getAttribute("href")).toBe("/chat/walk-1")
  })

  it("names what the last tick started and what it left for a person, as Todo links", async () => {
    reads.getBoardWalkTicks.mockResolvedValue([busyTick, tick])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const started = await screen.findByTestId("walk-started")
    expect(within(started).getByRole("link", { name: "ABC-11" }).getAttribute("href")).toBe("/todos/ABC-11")
    // One board-walk start in the week's sessions.
    expect(within(started).getByText("· 1 this week")).toBeTruthy()
    const person = screen.getByTestId("walk-needs-person")
    expect(within(person).getAllByRole("link").map((link) => link.textContent)).toEqual(["ABC-12", "ABC-15"])
  })

  it("takes Started and Needs a person from the newest tick that walked the board, not a failed one", async () => {
    // A turn that failed records "undecided" for every open Todo: the walk never looked at them.
    const failed: TickRecord = {
      at: ago(1), trigger: "schedule", outcome: "failed", summary: "the model turn failed: timed out", sessionId: "walk-3",
      entries: [
        ...["ABC-20", "ABC-21", "ABC-22"].map((id) => ({ kind: "undecided", workItemId: id, reason: "no decision was made on it this tick", outcome: "left as it was" })),
        { kind: "hold", reason: "nothing was started", outcome: "nothing was started" },
        { kind: "error", reason: "timed out" },
      ],
    }
    reads.getBoardWalkTicks.mockResolvedValue([failed, busyTick])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const person = await screen.findByTestId("walk-needs-person")
    expect(within(person).getAllByRole("link").map((link) => link.textContent)).toEqual(["ABC-12", "ABC-15"])
    expect(within(screen.getByTestId("walk-started")).getByRole("link", { name: "ABC-11" })).toBeTruthy()
    // Last run is still the newest tick, and its row says what it did not decide.
    expect(within(screen.getByTestId("walk-last-run")).getByRole("img", { name: "Failed" })).toBeTruthy()
    const row = screen.getAllByTestId("tick-row")[0]
    expect(within(row).getByTestId("tick-counts").textContent).toBe("3 not decided")
  })

  it("looks past a skipped tick for what the walk started and left for a person", async () => {
    const skipped: TickRecord = { at: ago(1), trigger: "schedule", outcome: "busy", summary: "the previous tick is still running; this one was skipped", entries: [] }
    reads.getBoardWalkTicks.mockResolvedValue([skipped, busyTick])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const person = await screen.findByTestId("walk-needs-person")
    expect(within(person).getAllByRole("link").map((link) => link.textContent)).toEqual(["ABC-12", "ABC-15"])
    expect(within(screen.getByTestId("walk-started")).getByRole("link", { name: "ABC-11" })).toBeTruthy()
  })

  it("shows one compact row per tick with counts, and the detail only when opened", async () => {
    reads.getBoardWalkTicks.mockResolvedValue([busyTick, tick])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const history = await screen.findByTestId("ticks")
    const rows = within(history).getAllByTestId("tick-row")
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByTestId("tick-counts").textContent).toBe("1 started1 stuck1 unclear1 refused1 gated1 ready")
    // Collapsed: no reasons, no model prose.
    expect(within(history).queryByText(busyTick.modelSummary!, { exact: false })).toBeNull()
    expect(within(history).queryByText("blocked on the operator for three days")).toBeNull()

    const toggle = within(rows[0]).getByRole("button", { expanded: false })
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const detail = within(rows[0]).getByTestId("tick-detail")
    expect(toggle.getAttribute("aria-controls")).toBe(detail.id)
    expect(within(detail).getByText(busyTick.summary)).toBeTruthy()
    expect(within(detail).getByTestId("model-account").textContent).toContain(busyTick.modelSummary!)
    expect(within(detail).getByRole("link", { name: /Open the turn/ }).getAttribute("href")).toBe("/chat/walk-2")
    expect(within(detail).getByText("blocked on the operator for three days")).toBeTruthy()
    expect(within(detail).getByText("flagged with a comment")).toBeTruthy()
    // "left alone" says nothing the group heading does not.
    expect(within(detail).queryByText("left alone")).toBeNull()
    expect(within(detail).getAllByTestId("decision-row")).toHaveLength(6)

    fireEvent.click(toggle)
    expect(within(rows[0]).queryByTestId("tick-detail")).toBeNull()
  })

  it("groups a tick's decisions by verdict and filters to one group", async () => {
    reads.getBoardWalkTicks.mockResolvedValue([busyTick])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const row = (await screen.findAllByTestId("tick-row"))[0]
    fireEvent.click(within(row).getByRole("button"))
    const detail = within(row).getByTestId("tick-detail")
    const groups = within(detail).getAllByRole("region").map((region) => region.getAttribute("aria-label"))
    expect(groups).toEqual(["Started", "Stuck", "Unclear", "Refused", "Gated", "Ready"])

    const filter = within(detail).getByRole("radiogroup", { name: "Show decisions" })
    expect(within(filter).getByRole("radio", { name: "All 6" }).getAttribute("aria-checked")).toBe("true")
    fireEvent.click(within(filter).getByRole("radio", { name: "Refused 1" }))
    expect(within(detail).getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["Refused"])
    const only = within(detail).getAllByTestId("decision-row")
    expect(only).toHaveLength(1)
    expect(within(only[0]).getByRole("link", { name: "ABC-13" }).getAttribute("href")).toBe("/todos/ABC-13")
    expect(within(only[0]).getByText("it refuses automatic starts (autoStart off)")).toBeTruthy()

    fireEvent.click(within(filter).getByRole("radio", { name: "All 6" }))
    expect(within(detail).getAllByTestId("decision-row")).toHaveLength(6)
  })

  it("opens a long model account on demand", async () => {
    const long = "The model read every open Todo and decided on each. ".repeat(10).trim()
    reads.getBoardWalkTicks.mockResolvedValue([{ ...busyTick, modelSummary: long }])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const row = (await screen.findAllByTestId("tick-row"))[0]
    fireEvent.click(within(row).getByRole("button", { expanded: false }))
    const account = within(row).getByTestId("model-account")
    expect(account.textContent).not.toContain(long)
    fireEvent.click(within(account).getByRole("button", { name: "Show all" }))
    expect(account.textContent).toContain(long)
    expect(within(account).getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true")
  })

  it("keeps a long history short: the newest ticks, the rest on demand", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...tick, at: ago(60 * i + 1) }))
    reads.getBoardWalkTicks.mockResolvedValue(many)
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const history = await screen.findByTestId("ticks")
    expect(within(history).getAllByTestId("tick-row")).toHaveLength(8)
    // Capacity and sessions are on the page without opening the history.
    expect(screen.getByTestId("usage")).toBeTruthy()
    expect(screen.getByTestId("sessions")).toBeTruthy()
    fireEvent.click(within(history).getByRole("button", { name: "Show 12 older ticks" }))
    expect(within(history).getAllByTestId("tick-row")).toHaveLength(20)
  })

  it("says a tick with no Todo decisions in its row, as its summary", async () => {
    reads.getBoardWalkTicks.mockResolvedValue([{ at: ago(2), trigger: "schedule", outcome: "busy", summary: "the previous tick is still running; this one was skipped", entries: [] }])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const row = (await screen.findAllByTestId("tick-row"))[0]
    expect(within(row).getByText("the previous tick is still running; this one was skipped")).toBeTruthy()
    expect(within(row).getByRole("img", { name: /Skipped/ })).toBeTruthy()
  })

  it("says when the cron job is switched off or gone, and names stale schedule keys in the file", async () => {
    reads.getBoardWalkStatus.mockResolvedValue({ ...status, scheduled: false, job: { ...status.job!, enabled: false }, retiredKeys: ["enabled", "schedule"] })
    const { unmount } = render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const card = await screen.findByTestId("board-walk")
    expect((await within(card).findByTestId("walk-state")).textContent).toBe("Switched off")
    expect(within(card).getByTestId("walk-next-run").textContent).toBe("Next runSwitched off")
    expect(within(card).getByText(/enabled, schedule in board-walk.md are no longer read/)).toBeTruthy()
    unmount()

    reads.getBoardWalkStatus.mockResolvedValue({ ...status, scheduled: false })
    const invalid = render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    expect(await within(await screen.findByTestId("board-walk")).findByText(/not scheduled — the cron job's schedule or zone is not valid/)).toBeTruthy()
    invalid.unmount()

    reads.getBoardWalkStatus.mockResolvedValue({ ...status, scheduled: false, job: null })
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    expect(await within(await screen.findByTestId("board-walk")).findByText(/no cron job — runs only when started by hand/)).toBeTruthy()
  })

  it("shows the rules file's problems as an alert", async () => {
    reads.getBoardWalkStatus.mockResolvedValue({ ...status, problems: ["model is not a known model"] })
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    expect((await screen.findByRole("alert")).textContent).toBe("model is not a known model")
  })

  it("lists every session started on an engine, a board-walk start and a manual one alike, one engine at a time", async () => {
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const list = await screen.findByTestId("sessions")
    expect(within(list).getAllByTestId("session-row")).toHaveLength(2)
    expect(within(list).getByText("Dispatch ABC-2")).toBeTruthy()
    expect(within(list).getByText("board walk")).toBeTruthy()
    expect(within(list).getByText("Dispatch ABC-3")).toBeTruthy()
    expect(within(list).getByText("dispatch button")).toBeTruthy()
    expect(within(list).getByRole("link", { name: /Dispatch ABC-2/ }).getAttribute("href")).toBe("/chat/walk-start")

    // The engine row is the app's in-page tabs (research R4), with the rows in the tab's panel.
    expect(within(list).getByRole("tablist", { name: "Engine" }).getAttribute("data-slot")).toBe("tabs-list")
    expect(within(within(list).getByRole("tabpanel")).getAllByTestId("session-row")).toHaveLength(2)

    fireEvent.click(within(list).getByRole("tab", { name: "Codex" }))
    expect(within(list).getAllByTestId("session-row")).toHaveLength(1)
    expect(within(list).getByText("Draft the post")).toBeTruthy()
  })

  it("names the list on screen as the panel of the selected engine tab, after a switch too", async () => {
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    const list = await screen.findByTestId("sessions")
    for (const name of ["Codex", "Claude", "Codex"]) {
      const tab = within(list).getByRole("tab", { name })
      fireEvent.click(tab)
      expect(tab.getAttribute("aria-controls")).toBe(within(list).getByRole("tabpanel").id)
    }
  })

  it("has no controls left for the deleted policy", async () => {
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    await screen.findByTestId("board-walk")
    expect(screen.queryAllByRole("spinbutton")).toEqual([])
    expect(screen.queryAllByRole("switch")).toEqual([])
    expect(screen.queryAllByRole("textbox")).toEqual([])
    expect(screen.queryByText(/tier/i)).toBeNull()
  })

  it("reports a gateway without a board walk as a state, not an error", async () => {
    reads.getBoardWalkStatus.mockRejectedValue(new ApiError(503, "API error: 503"))
    reads.getBoardWalkTicks.mockResolvedValue([])
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    expect(await screen.findByText("The board walk is not running in this gateway.")).toBeTruthy()
    expect(screen.getByText("No ticks yet.")).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("reports a failed read as an alert", async () => {
    reads.getBoardWalkStatus.mockRejectedValue(new Error("boom"))
    render(<MemoryRouter><AutoDispatchPage /></MemoryRouter>)
    expect((await screen.findByRole("alert")).textContent).toBe("boom")
    expect(screen.getByText("Its status could not be read.")).toBeTruthy()
    // Unread is not empty.
    expect(screen.getByText("The tick log could not be read.")).toBeTruthy()
    expect(screen.getByText("The sessions could not be read.")).toBeTruthy()
    expect(screen.queryByText("No ticks yet.")).toBeNull()
  })
})
