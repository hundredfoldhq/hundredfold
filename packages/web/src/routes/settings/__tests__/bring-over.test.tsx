import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { BringOverWire, OperatorAccountWire } from "@/lib/calendar-api"
import { useCalendar } from "@/routes/calendar/use-calendar"
import { OperatorAccountSection } from "../calendar/operator-account"

const api = vi.hoisted(() => ({ get: vi.fn(), preview: vi.fn(), bring: vi.fn(), calendar: vi.fn() }))
const auth = vi.hoisted(() => ({ value: null as unknown }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getOperatorAccount: api.get,
  getCalendar: api.calendar,
  previewBringOver: api.preview,
  bringOver: api.bring,
}))

const choices = [{ id: "ada", displayName: "Ada" }, { id: "bo", displayName: "Bo" }]
const view = (patch: Partial<OperatorAccountWire> = {}): OperatorAccountWire => ({
  accountId: "ada", lapsed: false, state: "kept", keptFor: ["busy time", "changed days"], ownCalendarOn: false, choices,
  choice: "chosen", chosenBy: "user:ada", chosenAt: "2027-01-04T08:00:00.000Z", confirmed: true, confirmedAt: "2027-01-04T08:00:00.000Z",
  events: [], secondOwnerBlocked: false, ...patch,
})

const plan = (patch: Partial<BringOverWire> = {}): BringOverWire => ({
  fingerprint: "fp1", from: "user:ada",
  moves: { calendar_busy_blocks: 2, calendar_day_overrides: 1, calendar_schedules: 0, calendar_work_blocks: 0, calendar_series: 0, calendar_connections: 1, calendar_external_events: 3 },
  deleted: {}, left: [{ what: "Past scheduler runs", why: "They are never moved" }],
  named: { schedules: ["Mornings"], file: { text: "Be brief.", replaces: true } }, privateWords: 3,
  zones: { from: "Asia/Tokyo", to: "Europe/London", differ: true },
  keepsClockTime: { workHours: ["Mornings"], changedDays: 1, repeats: 0 }, turnsOnOperator: false,
  closesOnly: false, replacedReasons: 0, takesZone: true, ...patch,
})

function show(extra?: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><OperatorAccountSection asked />{extra}</QueryClientProvider>)
  return client
}

function Behind() {
  useCalendar(undefined, "2026-03-06")
  return null
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.value = { principal: { kind: "operator", user: { id: "ada", displayName: "Ada" } } }
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
})

describe("the Bring over row", () => {
  it("is offered to the chosen account while its own calendar is kept for what is typed, and says what is on it", async () => {
    api.get.mockResolvedValue(view())
    show()
    expect(await screen.findByTestId("bring-over-row")).toBeTruthy()
    expect(screen.getByText(/It holds busy time, changed days/)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Bring over…" })).toBeTruthy()
  })

  it("is not shown to another account, nor once nothing is kept", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "bo", displayName: "Bo" } } }
    api.get.mockResolvedValue(view())
    show()
    await screen.findByText("Which account is the operator?")
    expect(screen.queryByTestId("bring-over-row")).toBeNull()
  })

  it("is not shown when the calendar was folded in", async () => {
    api.get.mockResolvedValue(view({ state: "merged", keptFor: [] }))
    show()
    await screen.findByText("Which account is the operator?")
    expect(screen.queryByTestId("bring-over-row")).toBeNull()
  })

  it("waits for the choice to be confirmed where several owners share the instance, and has no button until then", async () => {
    api.get.mockResolvedValue(view({ confirmed: false, confirmedAt: null }))
    show()
    expect(await screen.findByText(/Confirm that this is your account first/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Bring over…" })).toBeNull()
  })
})

describe("the dialog", () => {
  async function open() {
    api.get.mockResolvedValue(view())
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Bring over…" }))
  }

  it("shows exactly what it will do before anything moves, and moves nothing until the button", async () => {
    api.preview.mockResolvedValue({ kind: "ready", preview: plan() })
    await open()
    const shown = await screen.findByTestId("bring-over-plan")
    expect(shown.textContent).toContain("2 busy times and days off")
    expect(shown.textContent).toContain("1 changed day")
    expect(shown.textContent).toContain("1 Google account")
    expect(shown.textContent).toContain("3 titles and notes you typed, and the reasons of changed days, become private words")
    expect(shown.textContent).toContain('everyone else, employees included, reads "Busy"')
    expect(shown.textContent).toContain("Mornings")
    expect(screen.getByTestId("bring-over-file").textContent).toBe("Be brief.")
    expect(shown.textContent).toContain("Asia/Tokyo")
    expect(shown.textContent).toContain("Past scheduler runs: They are never moved")
    expect(api.bring).not.toHaveBeenCalled()
  })

  it("says that the reasons of blocks are replaced and not kept, and that a calendar with only what stays is only turned off", async () => {
    api.preview.mockResolvedValue({ kind: "ready", preview: plan({ replacedReasons: 2, privateWords: 0, moves: {}, closesOnly: true, turnsOnOperator: true, takesZone: false }) })
    await open()
    const shown = await screen.findByTestId("bring-over-plan")
    expect(shown.textContent).toContain("The reasons you wrote on 2 blocks are not kept: each block says it was brought over.")
    expect(shown.textContent).not.toContain("stay on this calendar")
    expect(shown.textContent).toContain("Nothing is carried. This calendar is only turned off")
    expect(shown.textContent).toContain("in its own zone (Europe/London)")
  })

  it("says the same of one block's reason", async () => {
    api.preview.mockResolvedValue({ kind: "ready", preview: plan({ replacedReasons: 1 }) })
    await open()
    expect((await screen.findByTestId("bring-over-plan")).textContent).toContain("The reason you wrote on 1 block is not kept: the block says it was brought over.")
  })

  it("sends the fingerprint of what was shown, and closes when it is done", async () => {
    api.preview.mockResolvedValue({ kind: "ready", preview: plan() })
    api.bring.mockResolvedValue({ kind: "moved", preview: plan(), unfinished: [] })
    await open()
    await screen.findByTestId("bring-over-plan")
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    await waitFor(() => expect(api.bring).toHaveBeenCalledWith("fp1"))
    await waitFor(() => expect(screen.queryByTestId("bring-over-plan")).toBeNull())
  })

  it("says so when the calendar file could not be moved, and finishes with what is left to do", async () => {
    // The text was copied, and the old file could not be put aside.
    const rest = plan({ fingerprint: "fp2", moves: {}, privateWords: 0, named: { schedules: [], file: { text: "Be brief.", replaces: false } } })
    api.preview.mockResolvedValueOnce({ kind: "ready", preview: plan() }).mockResolvedValue({ kind: "ready", preview: rest })
    api.bring
      .mockResolvedValueOnce({ kind: "moved", preview: plan(), unfinished: ["calendar file"] })
      .mockResolvedValueOnce({ kind: "moved", preview: rest, unfinished: [] })
    await open()
    await screen.findByTestId("bring-over-plan")
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    expect((await screen.findByRole("alert")).textContent).toContain("Everything else has moved, but the calendar file could not be moved")
    await waitFor(() => expect(screen.getByTestId("bring-over-plan").textContent).toContain("Only the calendar file"))
    expect(screen.getByRole("button", { name: "Finish later" })).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    await waitFor(() => expect(api.bring).toHaveBeenLastCalledWith("fp2"))
    await waitFor(() => expect(screen.queryByTestId("bring-over-plan")).toBeNull())
  })

  it("shows the new plan, moving nothing, when what would be done changed since it was read, and sends the new fingerprint next", async () => {
    api.preview.mockResolvedValue({ kind: "ready", preview: plan() })
    api.bring
      .mockResolvedValueOnce({ kind: "changed", preview: plan({ fingerprint: "fp2", moves: { calendar_busy_blocks: 5 } }) })
      .mockResolvedValueOnce({ kind: "moved", preview: plan({ fingerprint: "fp2" }), unfinished: [] })
    await open()
    await screen.findByTestId("bring-over-plan")
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    expect(await screen.findByText(/changed while you read it/)).toBeTruthy()
    expect(screen.getByTestId("bring-over-plan").textContent).toContain("5 busy times and days off")
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    await waitFor(() => expect(api.bring).toHaveBeenLastCalledWith("fp2"))
  })

  it("says there is nothing to bring, and keeps the button off", async () => {
    api.preview.mockResolvedValue({ kind: "nothing", preview: plan({ moves: {}, privateWords: 0, named: { schedules: [] } }) })
    await open()
    expect(await screen.findByText(/Nothing is left to carry, and that calendar is already turned off/)).toBeTruthy()
    expect((screen.getByRole("button", { name: "Bring over" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("says why it was refused", async () => {
    api.preview.mockRejectedValue(new Error("What you typed has words, which would go under your personal board, and you have none yet. Nothing was moved"))
    await open()
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toContain("you have none yet")
  })

  it("refreshes the calendar behind it once things have moved", async () => {
    api.get.mockResolvedValue(view())
    api.preview.mockResolvedValue({ kind: "ready", preview: plan() })
    api.bring.mockResolvedValue({ kind: "moved", preview: plan(), unfinished: [] })
    api.calendar.mockResolvedValue({})
    show(<Behind />)
    await userEvent.click(await screen.findByRole("button", { name: "Bring over…" }))
    await screen.findByTestId("bring-over-plan")
    await waitFor(() => expect(api.calendar).toHaveBeenCalledTimes(1))
    await userEvent.click(screen.getByRole("button", { name: "Bring over" }))
    await waitFor(() => expect(screen.queryByTestId("bring-over-plan")).toBeNull())
    await waitFor(() => expect(api.calendar).toHaveBeenCalledTimes(2))
  })

  it("keeps the button disabled while Bring over is in flight", async () => {
    let finish!: (value: unknown) => void
    api.get.mockResolvedValue(view())
    api.preview.mockResolvedValue({ kind: "ready", preview: plan() })
    api.bring.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Bring over…" }))
    await screen.findByTestId("bring-over-plan")
    const button = () => screen.getByRole("button", { name: "Bring over" }) as HTMLButtonElement
    expect(button().disabled).toBe(false)
    await userEvent.click(button())
    await waitFor(() => expect(api.bring).toHaveBeenCalled())
    expect(button().disabled).toBe(true)
    finish({ kind: "moved", preview: plan(), unfinished: [] })
    await waitFor(() => expect(screen.queryByTestId("bring-over-plan")).toBeNull())
  })

  it("keeps the button disabled while the preview is being re-read", async () => {
    let finish!: (value: unknown) => void
    api.get.mockResolvedValue(view())
    api.preview
      .mockResolvedValueOnce({ kind: "ready", preview: plan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const client = show()
    await userEvent.click(await screen.findByRole("button", { name: "Bring over…" }))
    await screen.findByTestId("bring-over-plan")
    const button = () => screen.getByRole("button", { name: "Bring over" }) as HTMLButtonElement
    expect(button().disabled).toBe(false)
    const refetch = client.refetchQueries({ queryKey: ["bring-over-preview"] })
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(button().disabled).toBe(true))
    finish({ kind: "ready", preview: plan({ fingerprint: "fp2" }) })
    await refetch
    await waitFor(() => expect(button().disabled).toBe(false))
  })

  it("waits for the re-read after a partly moved result before offering Bring over again", async () => {
    let finish!: (value: unknown) => void
    const rest = plan({ fingerprint: "fp2", moves: {}, privateWords: 0, named: { schedules: [], file: { text: "Be brief.", replaces: false } } })
    api.get.mockResolvedValue(view())
    api.preview
      .mockResolvedValueOnce({ kind: "ready", preview: plan() })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    api.bring.mockResolvedValue({ kind: "moved", preview: plan(), unfinished: ["calendar file"] })
    show()
    await userEvent.click(await screen.findByRole("button", { name: "Bring over…" }))
    await screen.findByTestId("bring-over-plan")
    const button = () => screen.getByRole("button", { name: "Bring over" }) as HTMLButtonElement
    await userEvent.click(button())
    expect((await screen.findByRole("alert")).textContent).toContain("the calendar file could not be moved")
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2))
    expect(button().disabled).toBe(true)
    finish({ kind: "ready", preview: rest })
    await waitFor(() => expect(button().disabled).toBe(false))
    await waitFor(() => expect(screen.getByTestId("bring-over-plan").textContent).toContain("Only the calendar file"))
  })
})
