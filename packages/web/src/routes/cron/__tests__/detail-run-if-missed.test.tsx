import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import CronDetailPage from "../detail"

// "Run late if a scheduled time is missed": off unless the job says `runIfMissed: true`, for prompt jobs and built-in
// actions alike, and the run history says which runs were catch-ups and for what time.

const base = { id: "chore", name: "Tidy", schedule: "0 9 * * *", enabled: true, employee: "alice", lastRun: null }
const SWITCH = "Run late if a scheduled time is missed"
const getCronJobs = vi.fn()
const getCronRuns = vi.fn()
const updateCronJob = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getCronJobs: (...args: unknown[]) => getCronJobs(...args),
      getCronRuns: (...args: unknown[]) => getCronRuns(...args),
      getOrg: async () => ({ employees: [] }),
      updateCronJob: (...args: unknown[]) => updateCronJob(...args),
    },
  }
})

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/cron/chore"]}>
        <Routes><Route path="/cron/:id" element={<CronDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const checked = (name: string) => (screen.getByRole("switch", { name }) as HTMLInputElement).checked

beforeEach(() => {
  // The browser is in UTC; a job's own zone must show through it.
  vi.stubEnv("TZ", "UTC")
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-06-17T12:00:00Z"))
  getCronRuns.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  getCronJobs.mockReset()
  getCronRuns.mockReset()
  updateCronJob.mockReset()
})

describe("a cron job's run-late switch", () => {
  it("is off for a job that says nothing, and turning it on saves runIfMissed: true", async () => {
    getCronJobs.mockResolvedValue([base])
    updateCronJob.mockReturnValue(new Promise(() => {}))
    renderDetail()
    const toggle = await screen.findByRole("switch", { name: SWITCH })
    expect(checked(SWITCH)).toBe(false)
    fireEvent.click(toggle)
    await waitFor(() => expect(checked(SWITCH)).toBe(true))
    expect(updateCronJob).toHaveBeenCalledWith("chore", { runIfMissed: true })
  })

  it("is on for runIfMissed: true, and turning it off saves false", async () => {
    getCronJobs.mockResolvedValue([{ ...base, runIfMissed: true }])
    updateCronJob.mockResolvedValue({})
    renderDetail()
    const toggle = await screen.findByRole("switch", { name: SWITCH })
    expect(checked(SWITCH)).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledWith("chore", { runIfMissed: false }))
  })

  it("goes back and says why when the save fails", async () => {
    getCronJobs.mockResolvedValue([base])
    updateCronJob.mockRejectedValue(new Error("the jobs file could not be written"))
    renderDetail()
    fireEvent.click(await screen.findByRole("switch", { name: SWITCH }))
    expect((await screen.findByRole("alert")).textContent).toContain("the jobs file could not be written")
    expect(checked(SWITCH)).toBe(false)
  })

  it("is offered on a built-in action job, where a problem still shows", async () => {
    const problem = 'cron job "chore": runIfMissed must be true or false, not "yes"'
    getCronJobs.mockResolvedValue([{ ...base, action: "board-walk", employee: null, problem }])
    renderDetail()
    await screen.findByRole("switch", { name: SWITCH })
    expect(screen.getAllByText(problem)).toHaveLength(1)
  })

  it("shows the problem once and leaves the Todo switch alone when it is not about todo", async () => {
    const problem = 'cron job "chore": runIfMissed must be true or false, not "yes"'
    getCronJobs.mockResolvedValue([{ ...base, problem }])
    renderDetail()
    await screen.findByRole("switch", { name: SWITCH })
    expect(screen.getAllByText(problem)).toHaveLength(1)
    expect(checked("Keep a Todo for each run")).toBe(true)
  })
})

describe("a job with both settings written wrong", () => {
  it("keeps saying what is wrong with the other one while a save is in flight", async () => {
    const todo = 'cron job "chore": todo must be true or false, not "no"'
    const late = 'cron job "chore": runIfMissed must be true or false, not "yes"'
    getCronJobs.mockResolvedValue([{ ...base, problem: `${todo}; ${late}` }])
    updateCronJob.mockReturnValue(new Promise(() => {}))
    renderDetail()
    fireEvent.click(await screen.findByRole("switch", { name: SWITCH }))
    expect(await screen.findByText(todo)).toBeDefined()
    expect(screen.queryByText(late, { exact: false })).toBeNull()
  })
})

describe("a catch-up in the run history", () => {
  const ordinary = { timestamp: "2026-06-16T09:00:02Z", status: "success", durationMs: 4000 }
  const late = {
    timestamp: "2026-06-17T11:30:00Z",
    status: "success",
    durationMs: 4000,
    catchUp: { scheduledFor: "2026-06-17T09:00:00Z", missed: 1 },
  }

  it("names the time it was for, and an ordinary run says nothing of the kind", async () => {
    getCronJobs.mockResolvedValue([base])
    getCronRuns.mockResolvedValue([late, ordinary])
    renderDetail()
    expect(await screen.findByText("Catch-up for Today, 9:00 AM")).toBeDefined()
    expect(screen.getByText("Today, 11:30 AM")).toBeDefined()
    expect(screen.getAllByText(/Catch-up/)).toHaveLength(1)
  })

  it("counts several missed times, on a failed run too", async () => {
    getCronJobs.mockResolvedValue([base])
    getCronRuns.mockResolvedValue([{ ...late, status: "error", sessionId: "s1", catchUp: { ...late.catchUp, missed: 3 } }])
    renderDetail()
    const row = await screen.findByRole("link", { name: /Catch-up for Today, 9:00 AM \(3 missed\)/ })
    expect(row.textContent).toContain("error")
  })

  it("shows the time in the job's zone, named, when that is not the browser's", async () => {
    getCronJobs.mockResolvedValue([{ ...base, timezone: "Asia/Tokyo" }])
    getCronRuns.mockResolvedValue([{ ...late, catchUp: { scheduledFor: "2026-06-17T00:00:00Z", missed: 1 } }])
    renderDetail()
    expect(await screen.findByText(/^Catch-up for Jun 17, 9:00 AM (GMT\+9|JST)$/)).toBeDefined()
    // The run's own time stays in the browser's zone.
    expect(screen.getByText("Today, 11:30 AM")).toBeDefined()
  })

  it("falls back to the browser's zone for one it does not know", async () => {
    getCronJobs.mockResolvedValue([{ ...base, timezone: "Nowhere/Nothing" }])
    getCronRuns.mockResolvedValue([late])
    renderDetail()
    expect(await screen.findByText("Catch-up for Today, 9:00 AM")).toBeDefined()
  })
})

describe("what a job does with missed times", () => {
  const EVERY = "Run every missed time, one at a time"
  const AGE = "Skip missed times older than this many days"
  const age = () => screen.getByRole("spinbutton", { name: AGE }) as HTMLInputElement

  it("is not asked of a job that does not run late", async () => {
    getCronJobs.mockResolvedValue([base])
    renderDetail()
    await screen.findByRole("switch", { name: SWITCH })
    expect(screen.queryByRole("switch", { name: EVERY })).toBeNull()
    expect(screen.queryByRole("spinbutton", { name: AGE })).toBeNull()
  })

  it("saves the every-time switch", async () => {
    getCronJobs.mockResolvedValue([{ ...base, runIfMissed: true }])
    updateCronJob.mockReturnValue(new Promise(() => {}))
    renderDetail()
    fireEvent.click(await screen.findByRole("switch", { name: EVERY }))
    await waitFor(() => expect(checked(EVERY)).toBe(true))
    expect(screen.getByText(/can queue 1,440 for each day missed/)).toBeDefined()
    expect(updateCronJob).toHaveBeenCalledWith("chore", { runEveryMissed: true })
  })

  it("saves the age limit on leaving the field, and null when it is emptied", async () => {
    getCronJobs.mockResolvedValue([{ ...base, runIfMissed: true, missedMaxAgeDays: 7 }])
    updateCronJob.mockReturnValue(new Promise(() => {}))
    renderDetail()
    await screen.findByRole("switch", { name: EVERY })
    expect(age().value).toBe("7")
    fireEvent.blur(age())
    fireEvent.change(age(), { target: { value: "90" } })
    expect(updateCronJob).not.toHaveBeenCalled()
    fireEvent.blur(age())
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledWith("chore", { missedMaxAgeDays: 90 }))
    await waitFor(() => expect(age().value).toBe("90"))
    fireEvent.change(age(), { target: { value: "" } })
    fireEvent.keyDown(age(), { key: "Enter" })
    await waitFor(() => expect(updateCronJob).toHaveBeenLastCalledWith("chore", { missedMaxAgeDays: null }))
  })

  it("goes back and says why when the limit is refused", async () => {
    getCronJobs.mockResolvedValue([{ ...base, runIfMissed: true }])
    updateCronJob.mockRejectedValue(new Error("missedMaxAgeDays must be a whole number of days from 1 to 366"))
    renderDetail()
    await screen.findByRole("switch", { name: EVERY })
    fireEvent.change(age(), { target: { value: "900" } })
    fireEvent.blur(age())
    expect((await screen.findByRole("alert")).textContent).toContain("from 1 to 366")
    expect(age().value).toBe("")
  })
})
