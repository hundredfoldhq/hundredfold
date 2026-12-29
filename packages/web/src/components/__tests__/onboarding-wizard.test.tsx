import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { queryKeys } from "@/lib/query-keys"
import type { EnginesResponse, StarterTeam } from "@/lib/api"

const getEngines = vi.fn()
const completeOnboarding = vi.fn()
const createSession = vi.fn()
const getOnboarding = vi.fn()
const setCompanyName = vi.fn()
const setPortalName = vi.fn()
const setOperatorName = vi.fn()
const setAccentColor = vi.fn()
const setLanguage = vi.fn()
const setTheme = vi.fn()

vi.mock("@/lib/api", () => ({
  api: {
    getEngines: (...args: unknown[]) => getEngines(...args),
    completeOnboarding: (...args: unknown[]) => completeOnboarding(...args),
    createSession: (...args: unknown[]) => createSession(...args),
    getOnboarding: (...args: unknown[]) => getOnboarding(...args),
  },
}))

vi.mock("@/routes/settings-provider", () => ({
  useSettings: () => ({
    settings: {
      companyName: "Acme Labs",
      portalName: "Hundredfold",
      operatorName: "Operator",
      language: "English",
      accentColor: "#3B82F6",
    },
    setCompanyName,
    setPortalName,
    setOperatorName,
    setAccentColor,
    setLanguage,
  }),
}))

vi.mock("@/routes/providers", () => ({
  useTheme: () => ({ theme: "dark", setTheme }),
}))

import { OnboardingWizard } from "../onboarding-wizard"

const REGISTRY: EnginesResponse = {
  default: "codex",
  engines: {
    codex: {
      name: "codex",
      available: true,
      defaultModel: "gpt-5.5",
      effortMechanism: "codex-config",
      models: [
        { id: "gpt-5.5", label: "GPT-5.5", supportsEffort: true, effortLevels: ["low", "medium", "high"] },
      ],
    },
  },
}

const TEAMS: StarterTeam[] = [
  { id: "software-team", name: "Software team", summary: "Builds software.", agents: [{ name: "senior-qa", displayName: "Senior QA", does: "Reviews" }], tryFirst: [], installed: false, hookNote: "A board hook starts the Release Engineer." },
]

function renderWizard(registry: EnginesResponse = REGISTRY) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Infinity,
        refetchOnMount: false,
      },
    },
  })
  client.setQueryData(queryKeys.engines.all, registry)

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OnboardingWizard initialVisible />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

/** opencode with these models, `defaultModel` being the gateway's choice among them. */
function opencodeRegistry(defaultModel: string, ...ids: string[]): EnginesResponse {
  const models = ids.map((id) => ({ id, label: id, supportsEffort: false, effortLevels: [] }))
  return { default: "opencode", engines: { opencode: { name: "opencode", available: true, defaultModel, effortMechanism: "opencode-variant", models } } }
}

/** From the engine step to the end. */
async function savedChoice() {
  for (let step = 0; step < 2; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
  fireEvent.click(await screen.findByRole("button", { name: "Get Started" }))
  await waitFor(() => expect(completeOnboarding).toHaveBeenCalled())
  return completeOnboarding.mock.calls[0][0]
}

beforeEach(() => {
  getEngines.mockReset()
  getEngines.mockRejectedValue(new Error("raw engine fetch should not run"))
  completeOnboarding.mockReset()
  completeOnboarding.mockRejectedValue(new Error("stop after recording the choice"))
  createSession.mockReset()
  createSession.mockResolvedValue({ id: "first-chat" })
  getOnboarding.mockReset()
  getOnboarding.mockResolvedValue({ needed: true, onboarded: false, starterTeams: TEAMS })
  setCompanyName.mockReset()
  setPortalName.mockReset()
  setOperatorName.mockReset()
  setAccentColor.mockReset()
  setLanguage.mockReset()
  setTheme.mockReset()
})

describe("OnboardingWizard model registry", () => {
  it("captures a distinct company name and previews its Todo prefix", async () => {
    renderWizard()

    const companyName = await screen.findByRole("textbox", { name: "Company Name" })
    fireEvent.change(companyName, { target: { value: "AC-MEDIA" } })

    expect(screen.getByText(/"AC-MEDIA" produces ACM-1, ACM-2/)).toBeTruthy()
    expect(screen.getByText(/change it later in Settings/i)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(setCompanyName).toHaveBeenCalledWith("AC-MEDIA")
  })

  it("names every field on the first step by its label", async () => {
    renderWizard()

    expect(await screen.findByRole("textbox", { name: "Company Name" })).toBeTruthy()
    expect(screen.getByRole("textbox", { name: "Portal Name" })).toBeTruthy()
    expect(screen.getByRole("textbox", { name: "What should we call you?" })).toBeTruthy()
    expect(screen.getByRole("combobox", { name: "Preferred Language" })).toBeTruthy()
  })

  it("allows an explicit canonical prefix override before allocation", async () => {
    renderWizard()

    fireEvent.change(await screen.findByRole("textbox", { name: "Company Name" }), { target: { value: "Build Sprint Labs" } })
    expect(screen.getByText(/"Build Sprint Labs" produces BSL-1, BSL-2/)).toBeTruthy()

    const override = screen.getByRole("textbox", { name: "Todo Prefix Override" })
    fireEvent.change(override, { target: { value: "JNN" } })
    expect(screen.getByText(/"Build Sprint Labs" produces JNN-1, JNN-2/)).toBeTruthy()

    fireEvent.change(override, { target: { value: "jn" } })
    expect(screen.getByRole("alert").textContent).toMatch(/three uppercase Latin letters/i)
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("does not advance with a company name that cannot produce a prefix", async () => {
    renderWizard()
    fireEvent.change(await screen.findByRole("textbox", { name: "Company Name" }), { target: { value: "AI" } })
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement
    expect(next.disabled).toBe(true)
    expect(screen.getByRole("alert").textContent).toMatch(/three Latin letters/i)
  })

  it("uses the shared model registry query cache for engine choices", async () => {
    renderWizard()

    fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    fireEvent.click(screen.getByRole("button", { name: "Next" }))

    expect(await screen.findByText("Codex")).toBeTruthy()
    expect(screen.getByText("GPT-5.5")).toBeTruthy()
    expect(getEngines).not.toHaveBeenCalled()
  })

  it("preselects high effort for the default engine and model", async () => {
    renderWizard()

    fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    await savedChoice()

    await waitFor(() => expect(completeOnboarding).toHaveBeenCalled())
    expect(completeOnboarding.mock.calls[0][0]).toMatchObject({ engine: "codex", model: "gpt-5.5", effortLevel: "high" })
  })

  it("asks for no effort level on a model that has none, because the gateway refuses that chat", async () => {
    completeOnboarding.mockResolvedValue({ status: "ok" })
    renderWizard(opencodeRegistry("opencode/big-pickle", "opencode/big-pickle"))
    for (let step = 0; step < 3; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    expect((await savedChoice()).effortLevel).toBeUndefined()
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1))
    expect(createSession.mock.calls[0][0]).not.toHaveProperty("effortLevel")
  })

  it("opens the first chat by asking for the onboarding skill, which nothing else starts", async () => {
    completeOnboarding.mockResolvedValue({ status: "ok" })
    renderWizard()

    for (let step = 0; step < 5; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    fireEvent.click(await screen.findByRole("button", { name: "Get Started" }))

    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(createSession.mock.calls[0][0])).toContain("onboarding skill")
  })

  it("follows the registry's default until a model is picked, then keeps the pick", async () => {
    const landed = opencodeRegistry("opencode/big-pickle", "opencode/beam-free", "opencode/big-pickle")
    const client = renderWizard(opencodeRegistry("vendor/placeholder", "vendor/placeholder"))
    for (let step = 0; step < 3; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    expect(screen.getByRole("button", { name: /vendor\/placeholder/, pressed: true })).toBeTruthy()

    // Discovery lands: the default is not the first model listed.
    act(() => { client.setQueryData(queryKeys.engines.all, landed) })
    expect(await screen.findByRole("button", { name: /big-pickle/, pressed: true })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /beam-free/ }))
    act(() => { client.setQueryData(queryKeys.engines.all, { ...landed }) })
    expect(await savedChoice()).toMatchObject({ engine: "opencode", model: "opencode/beam-free" })
  })

  it("keeps a picked engine, but follows its default model until a model is picked", async () => {
    const codex = REGISTRY.engines.codex!
    const withCodex = (r: EnginesResponse): EnginesResponse => ({ default: "codex", engines: { codex, ...r.engines } })
    const client = renderWizard(withCodex(opencodeRegistry("vendor/placeholder", "vendor/placeholder")))
    for (let step = 0; step < 3; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    fireEvent.click(screen.getByRole("button", { name: "opencode" }))

    act(() => { client.setQueryData(queryKeys.engines.all, withCodex(opencodeRegistry("opencode/big-pickle", "opencode/beam-free", "opencode/big-pickle"))) })
    expect(await screen.findByRole("button", { name: /big-pickle/, pressed: true })).toBeTruthy()
    expect(await savedChoice()).toMatchObject({ engine: "opencode", model: "opencode/big-pickle" })
  })

  it("offers only installed engines, starting on one when the default is not installed", async () => {
    const codex = REGISTRY.engines.codex!
    renderWizard({ default: "grok", engines: { grok: { ...codex, name: "grok", available: false }, codex } })

    for (let step = 0; step < 3; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
    expect(screen.queryByText("Grok")).toBeNull()
    expect(await savedChoice()).toMatchObject({ engine: "codex" })
  })

  it("says which choice is selected in words, not by its colour alone", async () => {
    renderWizard()

    await screen.findByRole("textbox", { name: "Company Name" })
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByRole("button", { name: /Dark/, pressed: true })).toBeTruthy()
    expect(screen.getByRole("button", { name: /Light/, pressed: false })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    expect(screen.getByRole("button", { name: "Blue", pressed: true })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Red", pressed: false })).toBeTruthy()
  })
})

describe("OnboardingWizard starter team", () => {
  async function toTeamStep() {
    renderWizard()
    for (let step = 0; step < 4; step++) fireEvent.click(await screen.findByRole("button", { name: "Next" }))
  }
  async function finish() {
    fireEvent.click(screen.getByRole("button", { name: "Next" }))
    fireEvent.click(await screen.findByRole("button", { name: "Get Started" }))
    await waitFor(() => expect(completeOnboarding).toHaveBeenCalled())
    return completeOnboarding.mock.calls[0][0]
  }

  it("starts on just the assistant, and then adds no team", async () => {
    await toTeamStep()
    expect(await screen.findByRole("radio", { name: "Software team", checked: false })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "Just the assistant", checked: true })).toBeTruthy()
    expect((await finish()).team).toBeUndefined()
  })

  it("says who is in the team and what it starts by itself, sends it when chosen, and names it in the first chat", async () => {
    completeOnboarding.mockResolvedValue({ status: "ok" })
    await toTeamStep()
    expect((await screen.findByRole("list", { name: "Who is in the Software team" })).textContent).toContain("Senior QA")
    expect(screen.getByRole("radio", { name: "Just the assistant", description: "One general agent. Add others when you need them." })).toBeTruthy()
    fireEvent.click(screen.getByRole("radio", { name: "Software team", description: "Builds software. A board hook starts the Release Engineer." }))
    expect((await finish()).team).toBe("software-team")
    await waitFor(() => expect(createSession).toHaveBeenCalled())
    expect(JSON.stringify(createSession.mock.calls[0][0])).toContain("with the Software team")
  })

  it("shows a team the command line added instead of asking again", async () => {
    getOnboarding.mockResolvedValue({ needed: true, onboarded: false, starterTeams: [{ ...TEAMS[0], installed: true }] })
    await toTeamStep()
    expect(await screen.findByRole("heading", { name: "Your team is ready" })).toBeTruthy()
    expect(screen.queryByRole("radio")).toBeNull()
    expect(screen.getByText("A board hook starts the Release Engineer.")).toBeTruthy()
    expect((await finish()).team).toBeUndefined()
  })

  it("stays open and says why when the team could not be added", async () => {
    completeOnboarding.mockRejectedValue(Object.assign(new Error("The team could not be added: no space"), { code: "TEAM_NOT_ADDED" }))
    await toTeamStep()
    fireEvent.click(await screen.findByRole("radio", { name: "Software team" }))
    await finish()
    expect((await screen.findByRole("alert")).textContent).toContain("no space")
    expect(createSession).not.toHaveBeenCalled()
    expect(localStorage.getItem("hundredfold-onboarded")).toBeNull()
  })
})
