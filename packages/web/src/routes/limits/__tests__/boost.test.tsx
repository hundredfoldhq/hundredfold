/**
 * The account boost on the Engines page: each Claude card carries the control that starts it, the card of the boosted
 * account says so and stops it, the page says what is on, and no other engine's card offers one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { queryClient } from "@/lib/query-client"
import type { EngineLimitAccountSnapshot, EngineLimitEngineSnapshot, EngineLimitsResponse } from "@/lib/api"
import type { AccountBoostResponse, ActiveBoost, BoostAccount } from "@/lib/api-account-boost"

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const api = vi.hoisted(() => ({ fetchAccountBoost: vi.fn(), startAccountBoost: vi.fn(), stopAccountBoost: vi.fn() }))
vi.mock("@/lib/api-account-boost", () => api)

const now = Date.parse("2026-10-06T12:00:00.000Z")
let state: {
  data: EngineLimitsResponse | null
  phase: "loading" | "ready"
  refreshing: boolean
  error: string | null
  now: number
  refresh: () => void
}
vi.mock("../use-engine-limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../use-engine-limits")>()
  return { ...actual, useEngineLimits: () => state }
})

import LimitsPage from "../page"

const HOUR = 3_600_000
const SPARE = "claude:aaaaaaaa"
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString()

const engine = (name: string, over: Partial<EngineLimitEngineSnapshot> = {}): EngineLimitEngineSnapshot => ({
  name, available: true, status: "live", source: "x", refreshedAt: iso(0), models: [],
  windows: [{ name: "5h", usedPercent: 40, windowDurationMins: 300, resetsAtIso: iso(2 * HOUR) }],
  ...over,
})
const account = (key: string, label: string, over: Partial<EngineLimitAccountSnapshot> = {}): EngineLimitAccountSnapshot => ({
  ...engine("claude"), account: key, label, location: { kind: "local" }, employees: [], ...over,
})

const boostable = (over: Partial<BoostAccount> & Pick<BoostAccount, "account" | "label">): BoostAccount =>
  ({ state: "fresh", headroomPercent: 65, window: "7d", usedPercent: 35, resetsAt: new Date(Date.now() + 5 * HOUR).toISOString(), ...over })
const accounts = [boostable({ account: "claude", label: "claude" }), boostable({ account: SPARE, label: "spare" })]
const boosted = (over: Partial<ActiveBoost> = {}): ActiveBoost => ({
  account: SPARE, label: "spare", startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 5 * HOUR).toISOString(), endsAtSource: "reset", window: "7d", status: "on", ...over,
})

function show(accountsByEngine: EngineLimitsResponse["accounts"], boost: AccountBoostResponse | null, engines: EngineLimitsResponse["engines"] = { claude: engine("claude"), codex: engine("codex") }) {
  if (boost) api.fetchAccountBoost.mockResolvedValue(boost)
  else api.fetchAccountBoost.mockRejectedValue(new Error("not found"))
  state = {
    phase: "ready", refreshing: false, error: null, now, refresh: () => {},
    data: { generatedAt: iso(0), default: "claude", engines, accounts: accountsByEngine },
  }
  return render(<QueryClientProvider client={queryClient}><LimitsPage /></QueryClientProvider>)
}

const card = (title: string) => screen.getByRole("heading", { level: 2, name: title }).closest("article") as HTMLElement
const twoAccounts = { claude: [account("claude", "claude"), account(SPARE, "spare")] }

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
})

describe("LimitsPage — account boost", () => {
  it("offers a Boost button on each Claude card, and on no other engine's", async () => {
    show(twoAccounts, { boost: null, accounts })
    expect(await within(card("spare")).findByRole("button", { name: "Boost spare" })).toBeTruthy()
    expect(within(card("Claude")).getByRole("button", { name: "Boost claude" })).toBeTruthy()
    expect(within(card("Codex")).queryByRole("button", { name: /Boost/ })).toBeNull()
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("offers the default login's button on a Claude card that reports no accounts", async () => {
    show(undefined, { boost: null, accounts })
    expect(await within(card("Claude")).findByRole("button", { name: "Boost claude" })).toBeTruthy()
  })

  it("boosts the account of the card that was clicked, until its reset, and says so on the page", async () => {
    show(twoAccounts, { boost: null, accounts })
    api.startAccountBoost.mockResolvedValue({ boost: boosted(), accounts })
    fireEvent.click(await within(card("spare")).findByRole("button", { name: "Boost spare" }))
    expect(screen.getByRole("radio", { name: /its 7d window resets/ })).toHaveProperty("checked", true)
    fireEvent.click(screen.getByRole("button", { name: "Start boost" }))

    await waitFor(() => expect(api.startAccountBoost).toHaveBeenCalledWith(SPARE, undefined))
    expect((await screen.findByRole("status")).textContent).toMatch(/Boost on: new sessions start on spare\. Ends in 5h/)
    expect(within(card("spare")).getByText("Boosted")).toBeTruthy()
    expect(within(card("spare")).getByRole("button", { name: "Stop boosting spare" })).toBeTruthy()
    expect(within(card("Claude")).getByRole("button", { name: "Boost claude" })).toBeTruthy()
    expect(within(card("Claude")).getByText("Boost this one instead")).toBeTruthy()
  })

  it("stops the boost from the boosted card", async () => {
    show(twoAccounts, { boost: boosted(), accounts })
    api.stopAccountBoost.mockResolvedValue({ boost: null, accounts })
    fireEvent.click(await within(card("spare")).findByRole("button", { name: "Stop boosting spare" }))
    await waitFor(() => expect(api.stopAccountBoost).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull())
    expect(within(card("spare")).getByRole("button", { name: "Boost spare" })).toBeTruthy()
  })

  it("gives an opencode account no control, even when it is named like the default login", async () => {
    const opencodeAccount = account("claude", "oc-claude", { name: "opencode", provider: "openrouter" })
    show({ claude: [account("claude", "claude")], opencode: [opencodeAccount] }, { boost: null, accounts }, { claude: engine("claude"), opencode: engine("opencode") })
    expect(await within(card("Claude")).findByRole("button", { name: "Boost claude" })).toBeTruthy()
    expect(within(card("oc-claude")).queryByRole("button")).toBeNull()
    expect(document.querySelectorAll("[data-account-boost]")).toHaveLength(1)
  })

  it("leaves the cards as they were when the gateway has no boost route", async () => {
    show(twoAccounts, null)
    await waitFor(() => expect(api.fetchAccountBoost).toHaveBeenCalled())
    expect(screen.queryByRole("button", { name: /Boost/ })).toBeNull()
    expect(screen.queryByRole("status")).toBeNull()
  })
})
