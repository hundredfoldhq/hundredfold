import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearNoticeSink, registerNoticeSink } from "@/lib/notices"

/* The command palette is its own chunk, warmed after load and imported again when it is opened. If it cannot be
 * fetched (a stale tab after a deploy, or offline), the warm-up stays quiet and opening it says why. */

const imports = vi.hoisted(() => ({ palette: 0 }))
const newChat = vi.fn()

vi.mock("../global-search", () => {
  imports.palette += 1
  throw new Error("Failed to fetch dynamically imported module")
})
vi.mock("../live-stream-widget", () => ({ LiveStreamWidget: () => null }))
vi.mock("@/lib/api", () => ({
  api: { getOnboarding: vi.fn().mockResolvedValue({ onboarded: true, needed: false }) },
}))

import { resetCommandPressMemory } from "@/lib/commands/dispatcher"
import { resetCommandRegistry, useRegisterCommands } from "@/lib/commands/registry"
import { PageLayout } from "../page-layout"

function Page() {
  useRegisterCommands({ "new-chat": { run: newChat } })
  return <p>the page</p>
}

function renderLayout() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PageLayout chromeless><Page /></PageLayout>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const unhandled = vi.fn()

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem("hundredfold-onboarded", "true")
  window.history.replaceState(null, "", "/")
  resetCommandRegistry()
  resetCommandPressMemory()
  newChat.mockReset()
  unhandled.mockReset()
  process.on("unhandledRejection", unhandled)
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel")
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  process.off("unhandledRejection", unhandled)
  clearNoticeSink()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("PageLayout palette load failure", () => {
  it("keeps a failed warm-up quiet", async () => {
    vi.useFakeTimers()
    const notice = vi.fn()
    registerNoticeSink(notice)
    renderLayout()

    await act(async () => {
      window.dispatchEvent(new Event("load"))
      await vi.advanceTimersByTimeAsync(2600)
    })
    vi.useRealTimers()
    // The warm-up did import, and a rejection nobody handles is raised a turn later.
    await vi.waitFor(() => expect(imports.palette).toBeGreaterThan(0))
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(unhandled).not.toHaveBeenCalled()
    expect(notice).not.toHaveBeenCalled()
    expect(screen.getByText("the page")).toBeTruthy()
  })

  it("says it could not load, keeps the page and gives it its keys back", async () => {
    const notice = vi.fn()
    registerNoticeSink(notice)
    renderLayout()

    fireEvent.keyDown(window, { key: "k", metaKey: true })

    await waitFor(() => expect(notice).toHaveBeenCalledTimes(1))
    expect(notice).toHaveBeenCalledWith({
      title: "The command palette couldn't load. Reload the page and try again.",
      level: "error",
    })
    expect(screen.getByText("the page")).toBeTruthy()

    // The palette is not left counted as open: the same key asks for it again rather than closing nothing.
    fireEvent.keyDown(window, { key: "k", metaKey: true })
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2))
    // Mod+K also arms a chord prefix, which a blur ends.
    fireEvent.blur(window)
    fireEvent.keyDown(window, { key: "n" })
    expect(newChat).toHaveBeenCalledOnce()
  })
})
