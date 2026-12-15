import type { UsageAnalytics, UsageBucket, UsageBucketSize, UsageGroup, UsageSpend, UsageTokens } from "@hundredfold/usage-analytics-wire"
import { addDays, bucketCount, weekStart } from "../usage-view"

/** Fixtures of the endpoint's contract (usage-analytics-wire.ts): what `GET /api/usage/analytics` answers, with neutral names. */

export function tokens(input: number, output: number, cacheRead: number, cacheWrite: number): UsageTokens {
  return { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite }
}

const sum = (parts: UsageTokens[]): UsageTokens => tokens(...(["input", "output", "cacheRead", "cacheWrite"] as const).map((kind) => parts.reduce((total, part) => total + part[kind], 0)) as [number, number, number, number])

function bucketEnd(start: string, bucket: UsageBucketSize, to: string): string {
  const next = bucket === "day" ? start : bucket === "week" ? addDays(start, 6) : (() => {
    const [year, month] = start.split("-").map(Number)
    const last = new Date(Date.UTC(year!, month!, 0)).getUTCDate()
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`
  })()
  return next > to ? to : next
}

/** The starts of every bucket in a range, the first at `from` itself. */
function starts(from: string, to: string, bucket: UsageBucketSize): string[] {
  const out: string[] = []
  let at = from
  while (at <= to) {
    out.push(at)
    if (bucket === "day") at = addDays(at, 1)
    else if (bucket === "week") at = addDays(weekStart(at), 7)
    else {
      const [year, month] = at.split("-").map(Number)
      at = `${month === 12 ? year! + 1 : year}-${String(month === 12 ? 1 : month! + 1).padStart(2, "0")}-01`
    }
  }
  return out
}

export interface FixtureOptions {
  from?: string
  to?: string
  bucket?: UsageBucketSize
  timeZone?: string
  /** Share of each bucket's tokens that are cache reads: Claude's real days are over 0.95. */
  cacheShare?: number
  tokensSince?: string | null
  turnsWithoutTokens?: number
  options?: Partial<UsageAnalytics["options"]>
  /** Scales every figure, to tell two answers apart on screen. */
  scale?: number
}

export function usageFixture(opts: FixtureOptions = {}): UsageAnalytics {
  const from = opts.from ?? "2026-11-16"
  const to = opts.to ?? "2026-12-15"
  const bucket = opts.bucket ?? "day"
  const cacheShare = opts.cacheShare ?? 0.96
  const scale = opts.scale ?? 1
  const buckets: UsageBucket[] = starts(from, to, bucket).map((start, index) => {
    const wave = 1 + ((index * 7) % 5)
    const total = 400_000 * wave * scale
    const cacheRead = Math.round(total * cacheShare)
    const rest = total - cacheRead
    const spend: UsageSpend = {
      tokens: tokens(Math.round(rest * 0.25), Math.round(rest * 0.6), cacheRead, Math.round(rest * 0.15)),
      cost: Number((wave * 1.37 * scale).toFixed(2)),
      turns: 3 * wave,
      turnsWithoutTokens: 0,
    }
    return { ...spend, start, end: bucketEnd(start, bucket, to), sessions: wave, activeMs: wave * 11 * 60_000, messages: { toAgents: 4 * wave, fromAgents: 3 * wave } }
  })
  const groups = (keys: string[]): UsageGroup[] =>
    keys.map((key, rank) => {
      const share = 1 / (rank + 2)
      const part = (value: number) => Math.round(value * share)
      const all = sum(buckets.map((entry) => entry.tokens))
      return { key, tokens: tokens(part(all.input), part(all.output), part(all.cacheRead), part(all.cacheWrite)), cost: Number((part(buckets.reduce((s, b) => s + (b.cost ?? 0), 0))).toFixed(2)), turns: part(buckets.reduce((s, b) => s + b.turns, 0)), turnsWithoutTokens: 0 }
    })
  const totalTokens = sum(buckets.map((entry) => entry.tokens))
  const turns = buckets.reduce((s, b) => s + b.turns, 0)
  return {
    range: { from, to, timeZone: opts.timeZone ?? "UTC", bucket },
    tokensSince: opts.tokensSince === undefined ? "2026-11-02T09:00:00.000Z" : opts.tokensSince,
    totals: {
      tokens: totalTokens,
      cost: Number(buckets.reduce((s, b) => s + (b.cost ?? 0), 0).toFixed(2)),
      turns,
      turnsWithoutTokens: opts.turnsWithoutTokens ?? 0,
      sessions: buckets.reduce((s, b) => s + b.sessions, 0),
      activeMs: buckets.reduce((s, b) => s + b.activeMs, 0),
      messages: { toAgents: buckets.reduce((s, b) => s + b.messages.toAgents, 0), fromAgents: buckets.reduce((s, b) => s + b.messages.fromAgents, 0) },
    },
    buckets,
    byEngine: groups(["claude", "codex"]),
    byModel: groups(["claude-opus-5-5", "claude-sonnet-5-5", "__none__"]),
    options: {
      engine: ["claude", "codex"],
      model: ["claude-opus-5-5", "claude-sonnet-5-5", "__none__"],
      employee: ["dev-one", "dev-two", "__none__"],
      department: ["platform", "__none__"],
      source: ["agent", "cron", "web"],
      ...opts.options,
    },
  }
}

/** An answer for a range with nothing in it. */
export function emptyUsage(opts: Pick<FixtureOptions, "from" | "to" | "bucket"> = {}): UsageAnalytics {
  const base = usageFixture(opts)
  const zero = tokens(0, 0, 0, 0)
  return {
    ...base,
    tokensSince: null,
    totals: { tokens: zero, cost: null, turns: 0, turnsWithoutTokens: 0, sessions: 0, activeMs: 0, messages: { toAgents: 0, fromAgents: 0 } },
    buckets: base.buckets.map((entry) => ({ ...entry, tokens: zero, cost: null, turns: 0, turnsWithoutTokens: 0, sessions: 0, activeMs: 0, messages: { toAgents: 0, fromAgents: 0 } })),
    byEngine: [],
    byModel: [],
    options: { engine: [], model: [], employee: [], department: [], source: [] },
  }
}

export { bucketCount }
