import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { CronRow } from "../page"
import { RunRow } from "../run-row"
import type { CronJobWire } from "../shared"

// The last-run glyph says in words what its colour says: a screen reader hears the outcome, not a bare circle.

const NOW = new Date("2026-08-01T04:00:00.000Z")

function renderIn(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const job = (lastRun: CronJobWire["lastRun"]): CronJobWire => ({ id: "digest", name: "Daily digest", schedule: "0 7 * * *", enabled: true, lastRun })

describe("the cron last-run glyph", () => {
  it.each([
    [{ timestamp: "2026-08-01T03:00:00.000Z", status: "success" }, "Last run succeeded"],
    [{ timestamp: "2026-08-01T03:00:00.000Z", status: "error" }, "Last run failed"],
    [null, "Never run"],
  ])("names a job row's outcome (%#)", (lastRun, name) => {
    renderIn(<CronRow job={job(lastRun)} now={NOW} onToggle={() => {}} onOpen={() => {}} />)
    expect(screen.getByRole("img", { name })).toBeTruthy()
  })

  it.each([
    ["success", "Run succeeded"],
    ["error", "Run failed"],
  ])("names a history row's outcome (%s)", (status, name) => {
    renderIn(<RunRow run={{ timestamp: "2026-08-01T03:00:00.000Z", status }} now={NOW} />)
    expect(screen.getByRole("img", { name })).toBeTruthy()
  })
})
