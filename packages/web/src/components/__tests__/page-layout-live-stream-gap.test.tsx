import { act, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getLogs: async () => ({ lines: [] }) } }
})
// The panel is the real one; only its read of the gateway's log is held open.
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), authFetch: () => new Promise(() => {}) }))
vi.mock("../pill-nav", () => ({ NavRibbon: () => null }))
vi.mock("../chat/mobile-tab-bar", () => ({ MobileTabBar: () => null }))
vi.mock("../status-bar", () => ({ StatusBar: () => null }))
vi.mock("../onboarding-wizard", () => ({ OnboardingWizard: () => null }))

// The panel's chunk while it is still in flight: the mounted panel suspends until a test lets it through.
const chunk = vi.hoisted(() => ({ held: null as Promise<void> | null }))
vi.mock("../live-stream-widget", async (importOriginal) => {
  const { LiveStreamWidget } = await importOriginal<typeof import("../live-stream-widget")>()
  return {
    LiveStreamWidget: (props: React.ComponentProps<typeof LiveStreamWidget>) => {
      if (chunk.held) throw chunk.held
      return <LiveStreamWidget {...props} />
    },
  }
})

import ActivityPage from "@/routes/logs/page"

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = () => fireEvent.click(screen.getByRole("button", { name: "Open live stream" }))
const panel = () => screen.queryByTestId("live-stream-log")

function renderActivity() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ActivityPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("Open Live Stream on a page that has only just loaded", () => {
  beforeAll(async () => { await import("../live-stream-widget") }, 60_000)
  beforeEach(() => {
    localStorage.setItem("hundredfold-onboarded", "true")
    vi.useFakeTimers()
  })
  afterEach(() => {
    chunk.held = null
    vi.useRealTimers()
  })

  it("opens the panel at the first press, without waiting for its deferred mount", async () => {
    renderActivity()
    expect(panel()).toBeNull()
    press()
    // Well short of the 2.5s the panel's mount is otherwise held back for.
    await pass(100)
    expect(panel()).toBeTruthy()
  })

  it("opens the panel when the press lands while its chunk is on the way", async () => {
    let arrive = () => {}
    chunk.held = new Promise<void>((resolve) => { arrive = () => { chunk.held = null; resolve() } })
    renderActivity()
    await pass(3000)
    press()
    await pass(0)
    expect(panel()).toBeNull()
    arrive()
    await pass(1000)
    expect(panel()).toBeTruthy()
  })

  it("leaves the panel closed when nothing was pressed, and opens it at a press after it has mounted", async () => {
    renderActivity()
    await pass(3000)
    expect(panel()).toBeNull()
    press()
    await pass(0)
    expect(panel()).toBeTruthy()
  })

  it("does not reopen a panel that was opened early and then closed", async () => {
    renderActivity()
    press()
    await pass(100)
    fireEvent.click(screen.getByTitle("Close"))
    await pass(3000)
    expect(panel()).toBeNull()
  })
})
