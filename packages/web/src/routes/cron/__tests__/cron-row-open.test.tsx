import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { CronRow } from "../page"
import type { CronJobWire } from "../shared"

// A job row opens its job from one control named for the job. The switch and the actions menu sit beside that
// control, never inside it, so a screen reader meets three separate controls rather than a button holding two more.

const NOW = new Date("2026-08-01T04:00:00.000Z")
const JOB: CronJobWire = { id: "digest", name: "Daily digest", schedule: "0 7 * * *", enabled: true, lastRun: null }

function renderIn(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("a cron job row", () => {
  it("opens the job from a button named for it", () => {
    const onOpen = vi.fn()
    renderIn(<CronRow job={JOB} now={NOW} onToggle={() => {}} onOpen={onOpen} />)

    fireEvent.click(screen.getByRole("button", { name: /^Daily digest/ }))

    expect(onOpen).toHaveBeenCalledExactlyOnceWith("digest")
  })

  // The row fills an overflow-hidden list well, which clips an outset focus ring on its sides.
  it("draws its focus ring inside the row", () => {
    renderIn(<CronRow job={JOB} now={NOW} onToggle={() => {}} onOpen={() => {}} />)

    expect(screen.getByRole("button", { name: /^Daily digest/ }).className).toContain("focus-visible:outline-offset-[-2px]")
  })

  it("keeps the switch out of that button, and toggling it does not open the job", () => {
    const onOpen = vi.fn()
    const onToggle = vi.fn()
    renderIn(<CronRow job={JOB} now={NOW} onToggle={onToggle} onOpen={onOpen} />)

    const open = screen.getByRole("button", { name: /^Daily digest/ })
    expect(within(open).queryByRole("switch")).toBeNull()
    fireEvent.click(screen.getByRole("switch", { name: "Disable Daily digest" }))

    expect(onToggle).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()
  })
})
