import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import CronDetailPage from "../detail"

// "Keep a Todo for each run" on a cron job: on unless the job says otherwise, off for `todo: false`, and said plainly when the file's
// value is neither. A job that runs a built-in action makes no Todo and has no such switch.

const base = { id: "chore", name: "Tidy", schedule: "0 7 * * *", enabled: true, employee: "alice", lastRun: null }
const getCronJobs = vi.fn()
const updateCronJob = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getCronJobs: (...args: unknown[]) => getCronJobs(...args),
      getCronRuns: async () => [],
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

afterEach(() => {
  cleanup()
  getCronJobs.mockReset()
  updateCronJob.mockReset()
})

describe("a cron job's Todo switch", () => {
  it("is on for a job that says nothing, and turning it off saves todo: false", async () => {
    getCronJobs.mockResolvedValue([base])
    updateCronJob.mockResolvedValue({ ...base, todo: false })
    renderDetail()
    const toggle = await screen.findByRole("switch", { name: "Keep a Todo for each run" })
    expect((toggle as HTMLInputElement).checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledWith("chore", { todo: false }))
  })

  it("is off for todo: false, and turning it on saves todo: true", async () => {
    getCronJobs.mockResolvedValue([{ ...base, todo: false }])
    updateCronJob.mockResolvedValue({ ...base, todo: true })
    renderDetail()
    const toggle = await screen.findByRole("switch", { name: "Keep a Todo for each run" })
    expect((toggle as HTMLInputElement).checked).toBe(false)
    fireEvent.click(toggle)
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledWith("chore", { todo: true }))
  })

  it("says why when the file's value is neither, with the switch off", async () => {
    getCronJobs.mockResolvedValue([{ ...base, problem: 'cron job "chore": todo must be true or false (false keeps no Todo for its runs), not "false"' }])
    renderDetail()
    const toggle = await screen.findByRole("switch", { name: "Keep a Todo for each run" })
    expect((toggle as HTMLInputElement).checked).toBe(false)
    expect((await screen.findByRole("alert")).textContent).toContain("todo must be true or false")
  })

  it("is not offered on a job that runs a built-in action", async () => {
    getCronJobs.mockResolvedValue([{ ...base, action: "board-walk", employee: null }])
    renderDetail()
    await screen.findByText("Overview")
    expect(screen.queryByRole("switch", { name: "Keep a Todo for each run" })).toBeNull()
  })
})
