/** `cardsOf`: which cards the Limits grid lays out, in particular whether opencode's own card sits beside its accounts' cards. */
import { describe, it, expect } from "vitest"
import type { EngineLimitAccountSnapshot, EngineLimitEngineSnapshot, EngineLimitsResponse } from "@/lib/api"
import { cardsOf } from "../account-cards"

const NOW = "2026-11-12T12:00:00.000Z"
const win = (name: string, pct: number) => ({ name, windowDurationMins: 43200, usedPercent: pct })
const engine = (name: string, over: Partial<EngineLimitEngineSnapshot> = {}): EngineLimitEngineSnapshot => ({
  name, available: true, status: "snapshot", source: "ledger", refreshedAt: NOW, models: [], ...over,
})
const account = (key: string, provider: string): EngineLimitAccountSnapshot => ({
  ...engine("opencode"), account: key, label: key, location: { kind: "local" }, employees: [], provider, buckets: [],
})
const data = (opencode: EngineLimitEngineSnapshot, accounts: EngineLimitAccountSnapshot[] | undefined): EngineLimitsResponse => ({
  generatedAt: NOW, default: "claude",
  engines: { opencode },
  ...(accounts ? { accounts: { opencode: accounts } } : {}),
})
const keys = (d: EngineLimitsResponse) => cardsOf(d).map((c) => c.key)

const GO_A = account("go-a", "opencode-go")

describe("cardsOf — opencode's own card beside its accounts", () => {
  it("drops it when it has no buckets, windows or reading of its own", () => {
    expect(keys(data(engine("opencode"), [GO_A]))).toEqual(["go-a"])
    expect(keys(data(engine("opencode", { buckets: [], outOfDate: "Still reading: the engine is slow to answer." }), [GO_A]))).toEqual(["go-a"])
  })

  it("drops it when every metered bucket belongs to an account", () => {
    const covered = engine("opencode", {
      accountPlan: "opencode-go/kimi-k2 · $5/month",
      windows: [win("30d", 12)],
      buckets: [{ id: "opencode-go/kimi-k2", windows: [win("30d", 12)] }, { id: "opencode-go/*", windows: [win("30d", 1)] }],
    })
    expect(keys(data(covered, [GO_A]))).toEqual(["go-a"])
  })

  it("keeps it, without the accounts' buckets, while a non-account provider is metered", () => {
    const mixed = engine("opencode", {
      accountPlan: "opencode-go/kimi-k2 · $5/month",
      windows: [win("30d", 12)],
      buckets: [{ id: "opencode-go/kimi-k2", windows: [win("30d", 12)] }, { id: "openrouter/*", windows: [win("30d", 77)] }],
    })
    const cards = cardsOf(data(mixed, [GO_A]))
    expect(cards.map((c) => c.key)).toEqual(["opencode", "go-a"])
    expect(cards[0].engine.buckets?.map((b) => b.id)).toEqual(["openrouter/*"])
    expect(cards[0].engine.windows).toEqual([])
  })

  it("keeps it for a window of its own with no buckets", () => {
    expect(keys(data(engine("opencode", { windows: [win("30d", 40)] }), [GO_A]))).toEqual(["opencode", "go-a"])
  })

  it("keeps it for a provider reading no account covers, and drops it for one an account covers", () => {
    const reading = (provider: string | undefined) => engine("opencode", {
      providerUsage: { provider, source: "provider", status: "ok", fetchedAt: NOW, windows: [win("30d", 5)] },
    })
    expect(keys(data(reading("openrouter"), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(reading(undefined), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(reading("opencode-go"), [GO_A]))).toEqual(["go-a"])
  })

  it("keeps it while the engine's own read is failing or stale, as the accounts' cards do not say so", () => {
    expect(keys(data(engine("opencode", { status: "error", error: "boom" }), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(engine("opencode", { error: "refresh failed" }), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(engine("opencode", { stale: true }), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(engine("opencode", { outOfDate: "The latest read failed." }), [GO_A]))).toEqual(["opencode", "go-a"])
    expect(keys(data(engine("opencode", { outOfDate: "Still reading: the engine is slow to answer." }), [GO_A]))).toEqual(["go-a"])
    expect(keys(data(engine("opencode", { status: "error", buckets: [{ id: "opencode-go/*", windows: [win("30d", 1)] }] }), [GO_A]))).toEqual(["opencode", "go-a"])
  })

  it("drops it when an uncovered bucket has no window to draw and nothing else is said", () => {
    expect(keys(data(engine("opencode", { buckets: [{ id: "openrouter/*", windows: [] }] }), [GO_A]))).toEqual(["go-a"])
    expect(keys(data(engine("opencode", { buckets: [{ id: "openrouter/*", windows: [] }], error: "boom" }), [GO_A]))).toEqual(["opencode", "go-a"])
  })

  it("keeps it while its first reading is still being taken", () => {
    expect(keys(data(engine("opencode", { pending: true }), [GO_A]))).toEqual(["opencode", "go-a"])
  })

  it("keeps it when it carries credits", () => {
    expect(keys(data(engine("opencode", { credits: { balance: "$4.20" } }), [GO_A]))).toEqual(["opencode", "go-a"])
  })

  it("leaves an engine with no accounts alone, however empty", () => {
    expect(keys(data(engine("opencode"), undefined))).toEqual(["opencode"])
    expect(keys(data(engine("opencode"), []))).toEqual(["opencode"])
  })

  it("does not drop another engine's own card", () => {
    const d: EngineLimitsResponse = { generatedAt: NOW, default: "claude", engines: { claude: engine("claude") }, accounts: { claude: [{ ...account("claude", "x"), name: "claude" }] } }
    expect(cardsOf(d).map((c) => c.key)).toEqual(["claude"])
  })

  it("names its card for OpenRouter when that is all it holds, and for the engine otherwise", () => {
    const reading = { provider: "openrouter", source: "OpenRouter usage API", status: "ok" as const, fetchedAt: NOW, windows: [], credit: { keyUsedUsd: 1 } }
    const own = (buckets: EngineLimitEngineSnapshot["buckets"]) => cardsOf(data(engine("opencode", { providerUsage: reading, buckets }), [GO_A]))[0]!
    expect(own([{ id: "openrouter/x", windows: [win("30d", 5)] }]).title).toBe("OpenRouter")
    expect(own(undefined).title).toBe("OpenRouter")
    expect(own([{ id: "openrouter/x", windows: [win("30d", 5)] }, { id: "deepseek/y", windows: [win("30d", 5)] }]).title).toBeUndefined()
    expect(cardsOf(data(engine("opencode", { providerUsage: reading }), undefined))[0]!.title).toBe("OpenRouter")
  })
})
