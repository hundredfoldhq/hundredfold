import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openLiveStream } from "@/lib/live-stream-event"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"

/* Parts of the shell are chunks of their own. If one cannot be fetched (a stale tab after a deploy, or offline),
 * the page stays, and the person is told when the missing part is one they asked for or would have seen. */

const shell = vi.hoisted(() => ({
  imports: { liveStream: 0 },
  member: null as null | { user: { id: string }; boards: [] },
  onboardingNeeded: false,
}))

vi.mock("../live-stream-widget", () => {
  shell.imports.liveStream += 1
  throw new Error("Failed to fetch dynamically imported module")
})
vi.mock("../onboarding-wizard", () => {
  throw new Error("Failed to fetch dynamically imported module")
})
vi.mock("../member/member-frame", () => {
  throw new Error("Failed to fetch dynamically imported module")
})
vi.mock("@/hooks/use-principal", () => ({ useMember: () => shell.member }))
vi.mock("@/lib/api", () => ({
  api: {
    getOnboarding: vi.fn(async () => ({ onboarded: !shell.onboardingNeeded, needed: shell.onboardingNeeded })),
  },
}))

import { PageLayout } from "../page-layout"

const notice = vi.fn()
const couldNotLoad = (what: string) => ({ title: `${what} couldn't load. Reload the page and try again.`, level: "error" })

function renderLayout() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PageLayout chromeless>
          <p>the page</p>
        </PageLayout>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Lets the shell's after-load parts mount, then gives their imports time to settle. */
async function renderPastLoad() {
  vi.useFakeTimers()
  renderLayout()
  await act(async () => {
    window.dispatchEvent(new Event("load"))
    await vi.advanceTimersByTimeAsync(2600)
  })
  vi.useRealTimers()
  await vi.waitFor(() => expect(shell.imports.liveStream).toBeGreaterThan(0))
  await act(() => new Promise<void>(resolve => setTimeout(resolve, 20)))
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem("hundredfold-onboarded", "true")
  window.history.replaceState(null, "", "/")
  shell.member = null
  shell.onboardingNeeded = false
  notice.mockReset()
  registerNoticeSink(notice)
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  clearNoticeSink()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("PageLayout shell chunk load failure", () => {
  it("says the live log panel could not load when it is asked for before it has mounted", async () => {
    renderLayout()
    act(() => openLiveStream())

    await waitFor(() => expect(notice).toHaveBeenCalledWith(couldNotLoad("The live log panel")))
    expect(notice).toHaveBeenCalledTimes(1)
    expect(screen.getByText("the page")).toBeTruthy()
  })

  it("leaves the live log panel out quietly until someone asks for it", async () => {
    await renderPastLoad()

    expect(screen.getByText("the page")).toBeTruthy()
    expect(notice).not.toHaveBeenCalled()

    act(() => openLiveStream())
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    act(() => openLiveStream())
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2))
    expect(notice).toHaveBeenLastCalledWith(couldNotLoad("The live log panel"))
    expect(screen.getByText("the page")).toBeTruthy()
  })

  it("keeps the page and says the setup wizard could not load", async () => {
    localStorage.clear()
    shell.onboardingNeeded = true
    renderLayout()

    await waitFor(() => expect(notice).toHaveBeenCalledWith(couldNotLoad("The setup wizard")))
    expect(screen.getByText("the page")).toBeTruthy()
  })

  it("gives a board member their page without the frame around it", async () => {
    shell.member = { user: { id: "member-1" }, boards: [] }
    renderLayout()

    await waitFor(() => expect(notice).toHaveBeenCalledWith(couldNotLoad("The navigation bar")))
    expect(screen.getByRole("main").textContent).toBe("the page")
  })
})
