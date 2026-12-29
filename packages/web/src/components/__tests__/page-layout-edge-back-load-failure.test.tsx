import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"

/* The coarse-pointer back gesture is its own chunk. If that chunk cannot be fetched (a stale tab after a deploy,
 * or offline), the shell reports it and keeps rendering the page: the gesture is an enhancement. */

vi.mock("../edge-back/edge-back-layer", () => {
  throw new Error("Failed to fetch dynamically imported module")
})

vi.mock("@/lib/api", () => ({
  api: {
    getOnboarding: vi.fn().mockResolvedValue({ onboarded: true, needed: false }),
  },
}))

import { PageLayout } from "../page-layout"

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem("hundredfold-onboarded", "true")
  window.history.replaceState(null, "", "/")
})

afterEach(() => {
  clearNoticeSink()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, "matchMedia")
})

describe("PageLayout edge-back load failure", () => {
  it("reports the failed gesture chunk and keeps the page rendered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const notice = vi.fn()
    registerNoticeSink(notice)
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("pointer: coarse"),
        addEventListener() {},
        removeEventListener() {},
      }),
    })

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <PageLayout chromeless>
            <p>the page</p>
          </PageLayout>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(screen.getByText("the page")).toBeTruthy()
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    expect(notice).toHaveBeenCalledWith({
      title: "The back gesture couldn't load. Reload the page and try again.",
      level: "error",
    })
    expect(screen.getByText("the page")).toBeTruthy()
  })
})
