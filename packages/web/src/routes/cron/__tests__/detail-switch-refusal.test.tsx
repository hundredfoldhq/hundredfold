import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import CronDetailPage from "../detail"

// A refused enable or disable puts the switch back, and the page says why until a later save goes through.

const job = { id: "chore", name: "Tidy", schedule: "0 7 * * *", enabled: true, employee: "alice", lastRun: null }
const REASON = 'cron job "chore": todo must be true or false'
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

async function refusedDisable() {
  getCronJobs.mockResolvedValue([job])
  updateCronJob.mockRejectedValueOnce(new ApiError(400, REASON))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/cron/chore"]}>
        <Routes><Route path="/cron/:id" element={<CronDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole("switch", { name: "Disable Tidy" }))
  expect((await screen.findByRole("alert")).textContent).toBe(REASON)
}

afterEach(() => {
  cleanup()
  getCronJobs.mockReset()
  updateCronJob.mockReset()
})

describe("a refused enable or disable on a job's page", () => {
  it("says the gateway's reason with the switch back, until the next press saves", async () => {
    await refusedDisable()
    const toggle = screen.getByRole("switch", { name: "Disable Tidy" }) as HTMLInputElement
    expect(toggle.checked).toBe(true)

    updateCronJob.mockResolvedValue({ ...job, enabled: false })
    getCronJobs.mockResolvedValue([{ ...job, enabled: false }])
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  })

  it("brings the reason into view, since the switch can be pressed from far down the page", async () => {
    const scrolled = vi.fn()
    HTMLElement.prototype.scrollIntoView = scrolled
    await refusedDisable()
    expect(scrolled.mock.contexts).toContain(screen.getByRole("alert"))
  })

  it("stops saying it once another setting of the job saves", async () => {
    await refusedDisable()

    updateCronJob.mockResolvedValue({ ...job, todo: false })
    fireEvent.click(screen.getByRole("switch", { name: "Keep a Todo for each run" }))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  })
})
