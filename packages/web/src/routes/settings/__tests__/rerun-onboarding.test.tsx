import { useSyncExternalStore } from "react"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { queryKeys } from "@/lib/query-keys"
import type { EnginesResponse, OnboardingStatus } from "@/lib/api"

const getOnboarding = vi.fn()
const completeOnboarding = vi.fn()
const createSession = vi.fn()
const setCompanyName = vi.fn()
const setPortalName = vi.fn()
const setOperatorName = vi.fn()
const setLanguage = vi.fn()
const setAccentColor = vi.fn()
const setTheme = vi.fn()
/** What the two providers report. A write re-renders its readers, as the real ones do. */
const look = { theme: "dark", accentColor: null as string | null }
const lookListeners = new Set<() => void>()
function writeLook(change: Partial<typeof look>) {
  Object.assign(look, change)
  lookListeners.forEach((listener) => listener())
}
function useLook<K extends keyof typeof look>(key: K) {
  return useSyncExternalStore((listener) => {
    lookListeners.add(listener)
    return () => lookListeners.delete(listener)
  }, () => look[key])
}

vi.mock("@/lib/api", () => ({
  api: {
    getEngines: () => Promise.reject(new Error("the registry is seeded")),
    getOnboarding: (...args: unknown[]) => getOnboarding(...args),
    completeOnboarding: (...args: unknown[]) => completeOnboarding(...args),
    createSession: (...args: unknown[]) => createSession(...args),
  },
}))

vi.mock("@/routes/settings-provider", () => ({
  useSettings: () => ({
    // A stale copy in this browser: the saved setup is what the wizard must show.
    settings: { companyName: "Stale Co", portalName: "Stale", operatorName: "Stale", language: "English", accentColor: useLook("accentColor") },
    setCompanyName,
    setPortalName,
    setOperatorName,
    setLanguage,
    setAccentColor,
  }),
}))

vi.mock("@/routes/providers", () => ({
  useTheme: () => ({ theme: useLook("theme"), setTheme }),
}))

import { ResetSection } from "../reset-section"

const SAVED: OnboardingStatus = {
  needed: false,
  onboarded: true,
  sessionsCount: 3,
  hasEmployees: true,
  companyName: "Acme Labs",
  companyPrefix: "ACM",
  todoPrefix: "ACM",
  todoPrefixFrozen: false,
  portalName: "Borealis",
  operatorName: "Operator",
  operatorEmoji: null,
  language: "French",
  starterTeams: [],
}

const REGISTRY: EnginesResponse = {
  default: "codex",
  engines: {
    codex: {
      name: "codex",
      available: true,
      defaultModel: "model-a",
      effortMechanism: "codex-config",
      models: ["model-a", "model-b"].map((id) => ({ id, label: id, supportsEffort: true, effortLevels: ["low", "medium", "high"] })),
    },
  },
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
  client.setQueryData(queryKeys.engines.all, REGISTRY)
  // What the app cached when it loaded: the rerun must read afresh.
  client.setQueryData(queryKeys.onboarding, { ...SAVED, portalName: "Old name" })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {/* As in a tab of the chat workspace: the page keeps its own location whatever the app navigates to. */}
        <Routes location="/settings/reset">
          <Route path="*" element={<ResetSection resetAll={vi.fn()} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function open() {
  renderSection()
  fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))
  return screen.findByRole("dialog", { name: "Setup" })
}

const next = () => fireEvent.click(screen.getByRole("button", { name: "Next" }))

async function finish() {
  while (screen.queryByRole("button", { name: "Next" })) next()
  fireEvent.click(screen.getByRole("button", { name: "Get Started" }))
  await waitFor(() => expect(createSession).toHaveBeenCalled())
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem("hundredfold-onboarded", "true")
  look.theme = "dark"
  look.accentColor = null
  setTheme.mockImplementation((theme: string) => writeLook({ theme }))
  setAccentColor.mockImplementation((accentColor: string | null) => writeLook({ accentColor }))
  getOnboarding.mockResolvedValue(SAVED)
  completeOnboarding.mockResolvedValue({ status: "ok", portal: {} })
  createSession.mockResolvedValue({ id: "chat-again" })
})

describe("Settings > Reset > Re-run Onboarding", () => {
  it("opens the wizard on a set-up instance, filled in with what is saved", async () => {
    await open()

    expect(screen.getByLabelText("Company Name")).toHaveProperty("value", "Acme Labs")
    expect(screen.getByLabelText("Todo Prefix Override")).toHaveProperty("value", "ACM")
    expect(screen.getByLabelText("Portal Name")).toHaveProperty("value", "Borealis")
    expect(screen.getByLabelText("What should we call you?")).toHaveProperty("value", "Operator")
    expect(screen.getByLabelText("Preferred Language")).toHaveProperty("value", "French")
    expect(localStorage.getItem("hundredfold-onboarded")).toBe("true")
  })

  it.each([
    ["the Close button", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
  ])("changes nothing when closed with %s after edits on several steps", async (_name, close) => {
    await open()
    fireEvent.change(screen.getByLabelText("Portal Name"), { target: { value: "Changed" } })
    next()
    fireEvent.click(screen.getByRole("button", { name: /Light/ }))
    next()
    fireEvent.click(screen.getByRole("button", { name: "Blue" }))
    expect(look).toEqual({ theme: "light", accentColor: "#3B82F6" })

    close()

    expect(screen.queryByRole("dialog")).toBeNull()
    expect(look).toEqual({ theme: "dark", accentColor: null })
    for (const write of [completeOnboarding, createSession, setCompanyName, setPortalName, setOperatorName, setLanguage]) {
      expect(write).not.toHaveBeenCalled()
    }
    expect(localStorage.getItem("hundredfold-onboarded")).toBe("true")
  })

  it("puts the look back when the page is left with the wizard open", async () => {
    const view = renderSection()
    fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))
    await screen.findByRole("dialog")
    next()
    fireEvent.click(screen.getByRole("button", { name: /Light/ }))

    view.unmount()

    expect(look.theme).toBe("dark")
  })

  it("saves nothing when finished unchanged, and starts the chat on the gateway's defaults", async () => {
    await open()
    await finish()

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.queryByText(/Summoning/)).toBeNull()

    expect(completeOnboarding).not.toHaveBeenCalled()
    const params = createSession.mock.calls[0][0]
    expect(params).not.toHaveProperty("engine")
    expect(params).not.toHaveProperty("model")
    expect(params).not.toHaveProperty("effortLevel")
  })

  it("saves only what was changed, and keeps the look that was chosen", async () => {
    await open()
    fireEvent.change(screen.getByLabelText("Portal Name"), { target: { value: "Meridian" } })
    fireEvent.change(screen.getByLabelText("Todo Prefix Override"), { target: { value: "" } })
    next()
    fireEvent.click(screen.getByRole("button", { name: /Light/ }))
    next()
    next()
    fireEvent.click(screen.getByRole("button", { name: /model-b/ }))
    await finish()

    expect(JSON.parse(JSON.stringify(completeOnboarding.mock.calls[0][0]))).toEqual({
      portalName: "Meridian",
      companyPrefix: null,
      engine: "codex",
      model: "model-b",
      effortLevel: expect.any(String),
    })
    expect(createSession.mock.calls[0][0]).toMatchObject({ engine: "codex", model: "model-b" })
    expect(setPortalName).toHaveBeenCalledWith("Meridian")
    expect(look.theme).toBe("light")
  })

  it("does not hold a set-up instance with no company name at the first step", async () => {
    getOnboarding.mockResolvedValue({ ...SAVED, companyName: null, companyPrefix: null })
    await open()

    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", false)
  })

  it("says so when the saved setup cannot be read", async () => {
    getOnboarding.mockRejectedValue(new Error("offline"))
    renderSection()
    fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))

    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load your setup")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
