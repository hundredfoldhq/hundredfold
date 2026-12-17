import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { CronSeriesSection, seriesLine } from "../series-section"
import { resetCalendarUi, useCalendarUi } from "@/routes/calendar/calendar-store"

// The repeating Todos that start an employee, beside the cron jobs: what each says, what is not shown at all, and that one opens
// its own editor the way a Todo's own repeat line does.

const NOW = new Date("2027-01-04T08:00:00.000Z")
const ROW = {
  id: "ser_1", title: "Standup", owner: "@operator", employee: "alice", board: "ops",
  rule: { freq: "daily" as const, interval: 1 }, fixedTime: "09:30", paused: false, nextAt: "2027-01-04T09:30:00.000Z",
}

const getCronSeries = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getCronSeries: (...args: unknown[]) => getCronSeries(...args) } }
})

/** What the calendar will open when it is there: the calendar's UI state, as the calendar page itself reads it. */
let seen: ReturnType<typeof useCalendarUi> | undefined
function Calendar() {
  seen = useCalendarUi()
  return <p>the calendar</p>
}

function renderSection(node: ReactNode = <CronSeriesSection now={NOW} />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/cron"]}>
        <Routes>
          <Route path="/cron" element={node} />
          <Route path="/calendar" element={<Calendar />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  getCronSeries.mockReset()
  resetCalendarUi()
})

describe("the repeating Todos on the Cron page", () => {
  it("says what each is, whom it starts and when next, and a paused one that it is paused", () => {
    expect(seriesLine(ROW, NOW)).toBe("Every day at 09:30 · next in 2h")
    expect(seriesLine({ ...ROW, fixedTime: null, rule: { freq: "weekly", interval: 1, days: ["mon"] }, paused: true, nextAt: null }, NOW)).toBe("Every Mon · Paused")
  })

  it("lists them under a heading with a count, each a link named for it", async () => {
    getCronSeries.mockResolvedValue({ series: [ROW, { ...ROW, id: "ser_2", title: "Review", paused: true, nextAt: null }] })
    renderSection()
    const link = await screen.findByRole("link", { name: /^Standup, repeating, starts alice\. Every day at 09:30 · next in 2h\. Open the repeating Todo$/ })
    expect(link).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Repeating Todos that start an employee" })).toBeTruthy()
    expect(screen.getByTestId("cron-series").textContent).toContain("Paused")
  })

  it("is not on the page at all when there is none to list, or the list cannot be read", async () => {
    getCronSeries.mockResolvedValue({ series: [] })
    const { container } = renderSection()
    await waitFor(() => expect(getCronSeries).toHaveBeenCalled())
    expect(container.textContent).toBe("")
    cleanup()
    getCronSeries.mockRejectedValue(new Error("no"))
    const failed = renderSection()
    await waitFor(() => expect(getCronSeries).toHaveBeenCalled())
    expect(failed.container.textContent).toBe("")
  })

  it("opens the repeat in the calendar's own editor, on its own calendar", async () => {
    getCronSeries.mockResolvedValue({ series: [ROW, { ...ROW, id: "ser_3", owner: "user:usr_1" }] })
    renderSection()
    fireEvent.click(await screen.findByTestId("cron-series-ser_3"))
    expect(await screen.findByText("the calendar")).toBeTruthy()
    expect(seen).toMatchObject({ owner: "user:usr_1", focusSeries: "ser_3" })
  })

  it("opens the operator's own on the default calendar", async () => {
    getCronSeries.mockResolvedValue({ series: [ROW] })
    renderSection()
    fireEvent.click(await screen.findByTestId("cron-series-ser_1"))
    await screen.findByText("the calendar")
    expect(seen).toMatchObject({ owner: undefined, focusSeries: "ser_1" })
  })
})
