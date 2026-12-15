import type { UsageAnalytics, UsageBucketSize } from "@hundredfold/usage-analytics-wire"
import { KIND_SERIES, type ChartStatus, type Series } from "./chart-parts"
import { bucketLabel } from "./format"
import { TOKEN_KINDS, type TokenKind } from "./usage-view"

/** What every chart card of the screen is drawn from: the one answer (or none yet) and how the request stands. */
export interface Frame {
  data: UsageAnalytics | undefined
  failed: boolean
  loading: boolean
  /** The previous answer, held on screen while the next one loads. */
  stale: boolean
  bucket: UsageBucketSize
}

/** A card's state: its error, loading or empty state, else ready. `isEmpty` is asked of an answer that exists. */
export function statusOf(frame: Frame, isEmpty: (data: UsageAnalytics) => boolean): ChartStatus {
  if (frame.failed) return "error"
  if (!frame.data) return "loading"
  return isEmpty(frame.data) ? "empty" : "ready"
}

/** The token kinds the legend has left on, in stacking order. */
export function visibleKinds(hide: readonly TokenKind[]): Series[] {
  return KIND_SERIES.filter((series) => !hide.includes(series.key as TokenKind))
}

/** The kind figures of a spend, by key, for the stacked charts. */
export function kindValues(tokens: Record<TokenKind, number>): Record<string, number> {
  return Object.fromEntries(TOKEN_KINDS.map((kind) => [kind, tokens[kind]]))
}

export function periodOf(frame: Frame) {
  return (entry: { start: string; end: string }) => bucketLabel(entry.start, entry.end, frame.bucket)
}

/** The word a bucket size is counted in, for a subtitle. */
export const BUCKET_COLUMN: Record<UsageBucketSize, string> = { day: "Day", week: "Week", month: "Month" }
