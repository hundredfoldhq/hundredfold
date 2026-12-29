import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { USAGE_MAX_SERIES } from "@hundredfold/usage-analytics-wire"
import type { Series } from "./chart-parts"
import { accountIndex, accountWithEngine } from "./names"
import type { TokenKind, UsageSplit } from "./usage-view"

/** The key of the series that is the rest of each bucket: everything the ranking carries no series for. */
export const OTHER_KEY = "__other__"

type Splittable = Exclude<UsageSplit, "kind">

/** What a series of each ranking is called: an engine's or model's display name, a login with its engine. */
export type SplitNamer = (kind: "engine" | "model", value: string) => string

export interface SplitChart {
  /** Bottom first: the ranking's first series, largest first, then "Other" on top. A series with nothing to draw is left out. */
  series: Series[]
  /** One bucket's tokens in a series, counting the token kinds the legend has left on. */
  valueOf: (bucketIndex: number, key: string) => number
  /** A bucket's total of those kinds, which is the same whatever the split. */
  totalOf: (bucketIndex: number) => number
}

const sumOf = (tokens: Record<TokenKind, number>, kinds: readonly TokenKind[]) => kinds.reduce((total, kind) => total + tokens[kind], 0)

/** The colour of the series at a rank: slots 1 to 7 of the chart palette, in order, so no series takes another's. */
export const seriesColor = (rank: number) => `var(--viz-series-${rank + 1})`
export const OTHER_COLOR = "var(--viz-other)"

function rankingOf(data: UsageAnalytics, split: Splittable, nameOf: SplitNamer) {
  if (split === "engine") return data.byEngine.map((group) => ({ key: group.key, label: nameOf("engine", group.key), perBucket: group.perBucket }))
  if (split === "model") return data.byModel.map((group) => ({ key: group.key, label: nameOf("model", group.key), perBucket: group.perBucket }))
  const index = accountIndex(data.accounts)
  // An engine and a key together are unique: each engine can have a login `__none__` of its own.
  return data.byAccount.map((group) => ({ key: `${group.engine}|${group.key}`, label: accountWithEngine(index.get(group.key), group.key, group.engine), perBucket: group.perBucket }))
}

/**
 * Tokens over time split by engine, account or model: the first `USAGE_MAX_SERIES` of the ranking the answer carries a
 * series for, and "Other" for the rest of each bucket, which is its total less theirs. The bars' totals are the buckets',
 * so they do not change with the split. A series keeps the colour of its rank, so a filter that reorders the ranking
 * recolours it; the legend beside the chart says which is which.
 */
export function splitChart(data: UsageAnalytics, split: Splittable, kinds: readonly TokenKind[], nameOf: SplitNamer): SplitChart {
  const totalOf = (index: number) => sumOf(data.buckets[index]!.tokens, kinds)
  const ranking = rankingOf(data, split, nameOf)
    .slice(0, USAGE_MAX_SERIES)
    .map((group, rank) => ({ ...group, rank }))
    .filter((group): group is typeof group & { perBucket: NonNullable<typeof group.perBucket> } => group.perBucket !== null)
  const valueAt = (group: (typeof ranking)[number], index: number) => {
    const tokens = group.perBucket[index]
    return tokens ? sumOf(tokens, kinds) : 0
  }
  const drawn = ranking.filter((group) => data.buckets.some((_, index) => valueAt(group, index) > 0))
  const restOf = (index: number) => Math.max(0, totalOf(index) - ranking.reduce((sum, group) => sum + valueAt(group, index), 0))
  const hasRest = data.buckets.some((_, index) => restOf(index) > 0)
  const series: Series[] = [
    ...drawn.map((group) => ({ key: group.key, label: group.label, color: seriesColor(group.rank) })),
    ...(hasRest ? [{ key: OTHER_KEY, label: "Other", color: OTHER_COLOR }] : []),
  ]
  const byKey = new Map(drawn.map((group) => [group.key, group]))
  return {
    series,
    totalOf,
    valueOf: (index, key) => (key === OTHER_KEY ? restOf(index) : (byKey.has(key) ? valueAt(byKey.get(key)!, index) : 0)),
  }
}
