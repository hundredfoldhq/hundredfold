import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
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

function renderDetail() {
  getCronJobs.mockResolvedValue([job])
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/cron/chore"]}>
        <Routes><Route path="/cron/:id" element={<CronDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const pressDisable = async () => fireEvent.click(await screen.findByRole("switch", { name: "Disable Tidy" }))
const pressKeepTodo = () => fireEvent.click(screen.getByRole("switch", { name: "Keep a Todo for each run" }))
const said = () => screen.queryAllByRole("alert").map((alert) => alert.textContent)
/** A save the test answers when it chooses. */
function held() {
  let answer!: { resolve: (value: unknown) => void; reject: (error: Error) => void }
  const promise = new Promise((resolve, reject) => { answer = { resolve, reject } })
  return { promise, ...answer }
}

async function refusedDisable() {
  updateCronJob.mockRejectedValueOnce(new ApiError(400, REASON))
  renderDetail()
  await pressDisable()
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

  it("says a refusal that lands after the other setting was pressed and saved", async () => {
    const disable = held()
    updateCronJob.mockReturnValueOnce(disable.promise).mockResolvedValue(job)
    renderDetail()
    await pressDisable()
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledTimes(1))
    pressKeepTodo()
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledTimes(2))

    await act(async () => disable.reject(new ApiError(400, REASON)))
    await waitFor(() => expect(said()).toEqual([REASON]))
  })

  it("keeps a newer refusal that arrived while the other setting was saving", async () => {
    await refusedDisable()
    const keep = held()
    updateCronJob.mockReturnValueOnce(keep.promise).mockRejectedValueOnce(new ApiError(400, REASON))
    pressKeepTodo()
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledTimes(2))
    await pressDisable()
    await waitFor(() => expect(said()).toEqual([REASON]))

    await act(async () => keep.resolve(job))
    expect(said()).toEqual([REASON])
  })

  it("does not bring a cleared refusal back while the other setting saves again, or when that is refused", async () => {
    await refusedDisable()
    updateCronJob.mockResolvedValueOnce(job)
    pressKeepTodo()
    await waitFor(() => expect(said()).toEqual([]))

    const again = held()
    updateCronJob.mockReturnValueOnce(again.promise)
    pressKeepTodo()
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledTimes(3))
    expect(said()).toEqual([])
    await act(async () => again.reject(new ApiError(500, "disk full")))
    await waitFor(() => expect(said()).toEqual(["disk full"]))
  })
})
