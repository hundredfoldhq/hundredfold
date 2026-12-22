import { useSyncExternalStore } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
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

function renderSection(registry = REGISTRY) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
  client.setQueryData(queryKeys.engines.all, registry)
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

async function open(registry?: EnginesResponse) {
  renderSection(registry)
  fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))
  const dialog = await screen.findByRole("dialog", { name: "Setup" })
  await screen.findByLabelText("Company Name")
  return dialog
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
    ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })],
  ])("changes nothing when closed with %s after edits on several steps", async (_name, close) => {
    await open()
    fireEvent.change(screen.getByLabelText("Portal Name"), { target: { value: "Changed" } })
    next()
    fireEvent.click(screen.getByRole("button", { name: /Light/ }))
    next()
    fireEvent.click(screen.getByRole("button", { name: "Blue" }))
    expect(look).toEqual({ theme: "light", accentColor: "#3B82F6" })

    close()

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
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
    })
    expect(createSession.mock.calls[0][0]).toMatchObject({ engine: "codex", model: "model-b" })
    // The wizard never shows effort, so choosing a model must not reset the configured level.
    expect(createSession.mock.calls[0][0]).not.toHaveProperty("effortLevel")
    expect(setPortalName).toHaveBeenCalledWith("Meridian")
    expect(look.theme).toBe("light")
  })

  it("does not hold a set-up instance with no company name at the first step", async () => {
    getOnboarding.mockResolvedValue({ ...SAVED, companyName: null, companyPrefix: null })
    await open()

    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", false)
  })

  it("is modal: the page behind is out of reach, and closing gives focus back to the button", async () => {
    const view = renderSection()
    const button = screen.getByRole("button", { name: "Re-run Onboarding" })
    button.focus()
    fireEvent.click(button)
    const dialog = await screen.findByRole("dialog", { name: "Setup" })
    await screen.findByLabelText("Company Name")

    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(view.container.closest("[inert]") ?? view.container.closest("[aria-hidden='true']")).not.toBeNull()
    act(() => button.focus())
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it.each([
    ["ends an input method's composition", { isComposing: true }],
    ["something else already handled", { handled: true }],
  ])("stays open on an Escape that %s", async (_name, { isComposing, handled }: { isComposing?: boolean; handled?: boolean }) => {
    await open()
    const target = screen.getByLabelText("Company Name")
    const swallow = (event: Event) => event.preventDefault()
    if (handled) target.addEventListener("keydown", swallow)

    fireEvent.keyDown(target, { key: "Escape", isComposing })

    expect(screen.getByRole("dialog", { name: "Setup" })).toBeTruthy()
    target.removeEventListener("keydown", swallow)
  })

  it.each([
    ["with a saved prefix", "ACM"],
    ["without one", null],
  ])("does not let a saved company name be emptied, %s", async (_name, companyPrefix) => {
    getOnboarding.mockResolvedValue({ ...SAVED, companyPrefix })
    await open()

    fireEvent.change(screen.getByLabelText("Company Name"), { target: { value: " " } })

    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", true)
    expect(screen.getByRole("alert").textContent).toBe("Enter a company name with at least three Latin letters.")
  })

  it("does not hold a saved name that makes no Todo prefix, while it is left alone", async () => {
    getOnboarding.mockResolvedValue({ ...SAVED, companyName: "42", companyPrefix: null, todoPrefix: null })
    await open()

    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty("disabled", false)
  })

  it("shows the configured engine as it is when that engine is not installed", async () => {
    getOnboarding.mockResolvedValue(SAVED)
    const uninstalled: EnginesResponse = {
      default: "codex",
      engines: {
        codex: { ...REGISTRY.engines.codex, available: false },
        claude: { ...REGISTRY.engines.codex, name: "claude" },
      },
    }
    await open(uninstalled)
    next()
    next()
    next()

    expect(screen.getByRole("button", { name: /Claude/ }).getAttribute("aria-pressed")).toBe("false")
  })

  it("says so when the saved setup cannot be read", async () => {
    getOnboarding.mockRejectedValue(new Error("offline"))
    renderSection()
    fireEvent.click(screen.getByRole("button", { name: "Re-run Onboarding" }))

    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load your setup")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
