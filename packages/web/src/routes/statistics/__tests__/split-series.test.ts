import { describe, expect, it } from "vitest"
import { USAGE_MAX_SERIES, type UsageAnalytics, type UsageTokens } from "@hundredfold/usage-analytics-wire"
import { OTHER_KEY, splitChart } from "../split-series"
import { tokens, usageFixture } from "./fixtures"

const ALL = ["input", "output", "cacheRead", "cacheWrite"] as const
const nameOf = (_kind: "engine" | "model", value: string) => value
const perBucket = (data: UsageAnalytics, share: number): UsageTokens[] =>
  data.buckets.map((bucket) => tokens(...(ALL.map((kind) => Math.round(bucket.tokens[kind] * share)) as [number, number, number, number])))
const login = (data: UsageAnalytics, engine: string, key: string, share: number) => ({ ...data.byAccount[0]!, engine, key, byModel: [], perBucket: perBucket(data, share) })
const day = () => usageFixture({ from: "2026-12-01", to: "2026-12-03" })

describe("splitting tokens over time by account", () => {
  it("keeps two engines' logins with no recorded login apart, one series each", () => {
    const data = day()
    const chart = splitChart({ ...data, byAccount: [login(data, "claude", "__none__", 0.2), login(data, "codex", "__none__", 0.1)] }, "account", ALL, nameOf)
    const keys = chart.series.map((entry) => entry.key)
    expect(keys.slice(0, 2)).toEqual(["claude|__none__", "codex|__none__"])
    expect(new Set(keys).size).toBe(keys.length)
    expect(chart.valueOf(0, "claude|__none__")).toBe(perBucket(data, 0.2)[0]!.total)
    expect(chart.valueOf(0, "codex|__none__")).toBe(perBucket(data, 0.1)[0]!.total)
  })

  it("draws no more than the first seven of a ranking and puts the rest in Other", () => {
    const data = day()
    const chart = splitChart({ ...data, byAccount: Array.from({ length: 9 }, (_, rank) => login(data, "claude", `claude:l${rank}`, 0.05)) }, "account", ALL, nameOf)
    expect(chart.series.map((entry) => entry.key)).toHaveLength(USAGE_MAX_SERIES + 1)
    expect(chart.series.at(-1)!.key).toBe(OTHER_KEY)
    const bucket = 0
    const drawn = chart.series.filter((entry) => entry.key !== OTHER_KEY).reduce((sum, entry) => sum + chart.valueOf(bucket, entry.key), 0)
    expect(drawn + chart.valueOf(bucket, OTHER_KEY)).toBe(chart.totalOf(bucket))
    expect(chart.valueOf(bucket, "claude:l8")).toBe(0) // not one of the seven
  })

  it("reads Other as nothing, never negative, when the series add up to more than the bucket", () => {
    const data = day()
    const chart = splitChart({ ...data, byAccount: [login(data, "claude", "claude", 0.7), login(data, "codex", "codex", 0.7)] }, "account", ALL, nameOf)
    expect(chart.valueOf(0, OTHER_KEY)).toBe(0)
    expect(chart.series.some((entry) => entry.key === OTHER_KEY)).toBe(false)
  })
})
