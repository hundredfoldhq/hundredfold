import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

const reportLoadFailure = vi.fn()

vi.mock("@/lib/report-load-failure", () => ({ reportLoadFailure: (what: string) => reportLoadFailure(what) }))
vi.mock("@/lib/api", () => ({ api: { getOnboarding: () => Promise.resolve({ onboarded: true }) } }))
// What a stale tab after a deploy, or a dropped connection, makes of the wizard's chunk.
vi.mock("@/components/onboarding-wizard", () => {
  throw new Error("Failed to fetch dynamically imported module")
})

import { ResetSection } from "../reset-section"

describe("Re-run Onboarding when the wizard cannot be fetched", () => {
  it("says so and leaves the page standing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ResetSection resetAll={vi.fn()} />
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))

    await waitFor(() => expect(reportLoadFailure).toHaveBeenCalledWith("The setup wizard"))
    expect(screen.getByRole("button", { name: "Re-run Onboarding" })).toBeTruthy()
  })
})
