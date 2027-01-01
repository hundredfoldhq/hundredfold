import "@/test/preload-menus"
import "@/test/preload-dialogs"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import CronPage from "../page"

// In the list, a refused enable or disable puts that row's switch back and says why in that row, until it saves.

const tidy = { id: "tidy", name: "Tidy", schedule: "0 7 * * *", enabled: true, employee: "alice", lastRun: null }
const sweep = { ...tidy, id: "sweep", name: "Sweep" }
const REASON = 'cron job "tidy": todo must be true or false'
const updateCronJob = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getCronJobs: async () => [tidy, sweep],
      getCronSeries: async () => ({ series: [] }),
      getOrg: async () => ({ employees: [] }),
      updateCronJob: (...args: unknown[]) => updateCronJob(...args),
    },
  }
})
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: ReactNode }) => <>{children}</> }))

function renderPage(url = "/cron") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <CronPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const row = (id: string) => within(screen.getByTestId(`cron-row-${id}`))

afterEach(() => {
  cleanup()
  updateCronJob.mockReset()
})

describe("a refused enable or disable in the cron list", () => {
  it("says the gateway's reason in that row with the switch back, until that job saves", async () => {
    updateCronJob.mockRejectedValueOnce(new ApiError(400, REASON)).mockResolvedValue({})
    renderPage()
    fireEvent.click(await screen.findByRole("switch", { name: "Disable Tidy" }))
    expect((await row("tidy").findByRole("alert")).textContent).toBe(REASON)
    expect((row("tidy").getByRole("switch", { name: "Disable Tidy" }) as HTMLInputElement).checked).toBe(true)
    expect(row("sweep").queryByRole("alert")).toBeNull()

    // Another job saving does not make this one's refusal untrue.
    fireEvent.click(row("sweep").getByRole("switch", { name: "Disable Sweep" }))
    await waitFor(() => expect(updateCronJob).toHaveBeenCalledTimes(2))
    expect(row("tidy").getByRole("alert").textContent).toBe(REASON)

    fireEvent.click(row("tidy").getByRole("switch", { name: "Disable Tidy" }))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  })

  // The switch moves at once, which takes the row out of a filtered list until the refusal brings it back.
  it("still says why for a row a filter took out while it was saving", async () => {
    updateCronJob.mockRejectedValueOnce(new ApiError(400, REASON))
    renderPage("/cron?filter=enabled")
    fireEvent.click(await screen.findByRole("switch", { name: "Disable Tidy" }))
    expect((await screen.findByRole("alert")).textContent).toBe(REASON)
    expect(screen.getByTestId("cron-row-tidy")).toBeTruthy()
  })
})
