import type { UsageAccount, UsageAccountGroup, UsageAnalytics, UsageBucket, UsageBucketSize, UsageGroup, UsageSpend, UsageTokens } from "@hundredfold/usage-analytics-wire"
import { USAGE_MAX_SERIES } from "@hundredfold/usage-analytics-wire"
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

/** Every login of the fixture, largest first: engine, key, share of everything, and the models it ran (share of its own). Ten logins, so seven series and an Other. */
export const ACCOUNT_SHARES: [engine: string, key: string, share: number, models: [string, number][]][] = [
  ["claude", "claude", 0.3, [["claude-opus-5-5", 0.6], ["claude-sonnet-5-5", 0.4]]],
  ["claude", "claude:work", 0.18, [["claude-opus-5-5", 0.5], ["claude-sonnet-5-5", 0.5]]],
  ["codex", "codex", 0.14, [["gpt-5.5", 1]]],
  ["opencode", "opencode/alpha", 0.09, [["alpha/model-one", 0.7], ["alpha/model-two", 0.3]]],
  ["claude", "claude@ci@build-host.example", 0.08, [["claude-sonnet-5-5", 1]]],
  ["opencode", "opencode/beta", 0.07, [["beta/model-one", 1]]],
  ["opencode", "opencode/gamma", 0.05, [["gamma/model-one", 1]]],
  ["claude", "__none__", 0.04, [["claude-opus-5-5", 1]]],
  ["opencode", "__none__", 0.03, [["alpha/model-one", 1]]],
  ["codex", "codex@build-host.example", 0.02, [["gpt-5.5", 1]]],
]
const ENGINES = ["claude", "opencode", "codex"]

/** What the answer's `accounts` says of each login: a named one, the gateway's own, and one on another machine. */
export const ACCOUNTS: UsageAccount[] = [
  { key: "claude", engine: "claude", name: null, host: null },
  { key: "claude:work", engine: "claude", name: "Work", host: null },
  { key: "codex", engine: "codex", name: null, host: null },
  { key: "opencode/alpha", engine: "opencode", name: "alpha", host: null },
  { key: "claude@ci@build-host.example", engine: "claude", name: "CI runner", host: "build-host.example" },
  { key: "opencode/beta", engine: "opencode", name: "beta", host: null },
  { key: "opencode/gamma", engine: "opencode", name: "gamma", host: null },
  { key: "codex@build-host.example", engine: "codex", name: null, host: "ann@build-host.example" },
]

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
    return { ...spend, start, end: bucketEnd(start, bucket, to), sessions: wave, activeMs: wave * 11 * 60_000, messages: { toAgents: 4 * wave, fromAgents: 3 * wave },
      messageKinds: { operatorToAgent: 2 * wave, agentToOperator: 2 * wave, agentToAgent: wave, systemToAgent: wave, unrecorded: 0 },
      problems: { notDelivered: wave % 3, turnError: wave % 2, limitStop: wave % 4 === 0 ? 1 : 0 },
      comments: { byOperator: wave, byAgents: 2 * wave },
    }
  })
  const bucketTokens = buckets.map((entry) => entry.tokens)
  const all = sum(bucketTokens)
  const allCost = buckets.reduce((s, b) => s + (b.cost ?? 0), 0)
  const allTurns = buckets.reduce((s, b) => s + b.turns, 0)
  /** A share of everything in the range, as a spend. */
  const spendOf = (share: number): UsageSpend => {
    const part = (value: number) => Math.round(value * share)
    return { tokens: tokens(part(all.input), part(all.output), part(all.cacheRead), part(all.cacheWrite)), cost: Number(part(allCost).toFixed(2)), turns: part(allTurns), turnsWithoutTokens: 0 }
  }
  /** The same share of each bucket, for the first `USAGE_MAX_SERIES` of a ranking and null past them. */
  const perBucketOf = (share: number, rank: number): UsageTokens[] | null => {
    if (rank >= USAGE_MAX_SERIES) return null
    return bucketTokens.map((entry) => tokens(Math.round(entry.input * share), Math.round(entry.output * share), Math.round(entry.cacheRead * share), Math.round(entry.cacheWrite * share)))
  }
  const groups = (shares: [string, number][]): UsageGroup[] => shares.map(([key, share], rank) => ({ key, ...spendOf(share), perBucket: perBucketOf(share, rank) }))
  const accountGroups: UsageAccountGroup[] = ACCOUNT_SHARES.map(([engine, key, share, models], rank) => ({
    engine,
    key,
    ...spendOf(share),
    perBucket: perBucketOf(share, rank),
    byModel: models.map(([model, part]) => ({ key: model, ...spendOf(share * part) })),
  }))
  const engineShares = ENGINES.map((engine): [string, number] => [engine, ACCOUNT_SHARES.filter(([name]) => name === engine).reduce((total, [, , share]) => total + share, 0)])
  const totalTokens = sum(buckets.map((entry) => entry.tokens))
  const turns = buckets.reduce((s, b) => s + b.turns, 0)
  return {
    range: { from, to, timeZone: opts.timeZone ?? "UTC", bucket },
    tokensSince: opts.tokensSince === undefined ? "2026-11-02T09:00:00.000Z" : opts.tokensSince,
    messageKindsSince: "2026-12-16T09:00:00.000Z",
    totals: {
      tokens: totalTokens,
      cost: Number(buckets.reduce((s, b) => s + (b.cost ?? 0), 0).toFixed(2)),
      turns,
      turnsWithoutTokens: opts.turnsWithoutTokens ?? 0,
      sessions: buckets.reduce((s, b) => s + b.sessions, 0),
      activeMs: buckets.reduce((s, b) => s + b.activeMs, 0),
      messages: { toAgents: buckets.reduce((s, b) => s + b.messages.toAgents, 0), fromAgents: buckets.reduce((s, b) => s + b.messages.fromAgents, 0) },
      messageKinds: {
        operatorToAgent: buckets.reduce((s, b) => s + b.messageKinds.operatorToAgent, 0),
        agentToOperator: buckets.reduce((s, b) => s + b.messageKinds.agentToOperator, 0),
        agentToAgent: buckets.reduce((s, b) => s + b.messageKinds.agentToAgent, 0),
        systemToAgent: buckets.reduce((s, b) => s + b.messageKinds.systemToAgent, 0),
        unrecorded: buckets.reduce((s, b) => s + b.messageKinds.unrecorded, 0),
      },
      problems: {
        notDelivered: buckets.reduce((s, b) => s + b.problems.notDelivered, 0),
        turnError: buckets.reduce((s, b) => s + b.problems.turnError, 0),
        limitStop: buckets.reduce((s, b) => s + b.problems.limitStop, 0),
      },
      comments: { byOperator: buckets.reduce((s, b) => s + b.comments.byOperator, 0), byAgents: buckets.reduce((s, b) => s + b.comments.byAgents, 0) },
    },
    buckets,
    byEngine: groups(engineShares.sort((a, b) => b[1] - a[1])),
    byModel: groups([["claude-opus-5-5", 0.5], ["claude-sonnet-5-5", 0.3], ["__none__", 0.2]]),
    byAccount: accountGroups,
    accounts: ACCOUNTS,
    options: {
      engine: ["claude", "codex", "opencode"],
      account: [...ACCOUNTS.map((account) => account.key).sort(), "__none__"],
      model: ["claude-opus-5-5", "claude-sonnet-5-5", "__none__"],
      employee: ["dev-one", "dev-two", "__none__"],
      department: ["platform", "__none__"],
      source: ["agent", "cron", "web"],
      ...opts.options,
    },
  }
}

const NO_EVENTS = {
  messageKinds: { operatorToAgent: 0, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: 0 },
  problems: { notDelivered: 0, turnError: 0, limitStop: 0 },
  comments: { byOperator: 0, byAgents: 0 },
}

/** An answer for a range with nothing in it. */
export function emptyUsage(opts: Pick<FixtureOptions, "from" | "to" | "bucket"> = {}): UsageAnalytics {
  const base = usageFixture(opts)
  const zero = tokens(0, 0, 0, 0)
  return {
    ...base,
    tokensSince: null,
    messageKindsSince: null,
    totals: { tokens: zero, cost: null, turns: 0, turnsWithoutTokens: 0, sessions: 0, activeMs: 0, messages: { toAgents: 0, fromAgents: 0 }, ...NO_EVENTS },
    buckets: base.buckets.map((entry) => ({ ...entry, tokens: zero, cost: null, turns: 0, turnsWithoutTokens: 0, sessions: 0, activeMs: 0, messages: { toAgents: 0, fromAgents: 0 }, ...NO_EVENTS })),
    byEngine: [],
    byModel: [],
    byAccount: [],
    accounts: [],
    options: { engine: [], account: [], model: [], employee: [], department: [], source: [] },
  }
}

export { bucketCount }
