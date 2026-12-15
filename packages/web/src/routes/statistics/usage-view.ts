import {
  USAGE_BUCKETS,
  USAGE_FILTERS,
  USAGE_MAX_BUCKETS,
  USAGE_SOURCES,
  type UsageBucketSize,
  type UsageFilter,
} from "@hundredfold/usage-analytics-wire"

/**
 * What the Statistics screen is showing, and how that is written to the address and sent to the gateway.
 * The address is the only place the filters live (docs/design/usage-analytics.md "Screen"): `range=7d|30d|90d` or
 * `from=`/`to=`, `bucket=`, one repeated parameter per filter, `split=` for what the time chart is split by, `hide=` for token
 * kinds switched off. A value this
 * file does not know is ignored, and a default is left out.
 */

export const RANGE_PRESETS = ["7d", "30d", "90d"] as const
export type RangePreset = (typeof RANGE_PRESETS)[number]
export const DEFAULT_PRESET: RangePreset = "30d"
export const DEFAULT_BUCKET: UsageBucketSize = "day"

const PRESET_DAYS: Record<RangePreset, number> = { "7d": 7, "30d": 30, "90d": 90 }

/** The four kinds a token count is split into, in the order they stack and are listed. */
export const TOKEN_KINDS = ["input", "output", "cacheRead", "cacheWrite"] as const
export type TokenKind = (typeof TOKEN_KINDS)[number]

/** What Tokens over time is split by: the kind of token, or one of the three rankings the answer carries a series for. */
export const SPLITS = ["kind", "engine", "account", "model"] as const
export type UsageSplit = (typeof SPLITS)[number]
export const DEFAULT_SPLIT: UsageSplit = "kind"

export type UsageRange = { kind: "preset"; preset: RangePreset } | { kind: "custom"; from: string; to: string }

export interface UsageView {
  range: UsageRange
  bucket: UsageBucketSize
  filters: Record<UsageFilter, string[]>
  /** Token kinds switched off in the token charts. */
  hide: TokenKind[]
  /** What Tokens over time is split by. A choice of how to draw, like `hide`: Clear all leaves it. */
  split: UsageSplit
}

/** The most values one filter holds: a hand-written address cannot ask the gateway for an unbounded query string. */
const MAX_FILTER_VALUES = 50
/** The longest value the gateway takes. A longer one, or one with a control character, names nothing and is ignored. */
const MAX_VALUE_LENGTH = 200
const isNameable = (value: string) => value !== "" && value.length <= MAX_VALUE_LENGTH && ![...value].some((char) => char < " " || char === "\u007f")

export function emptyFilters(): Record<UsageFilter, string[]> {
  return { engine: [], account: [], model: [], employee: [], department: [], source: [] }
}

export function defaultView(): UsageView {
  return { range: { kind: "preset", preset: DEFAULT_PRESET }, bucket: DEFAULT_BUCKET, filters: emptyFilters(), hide: [], split: DEFAULT_SPLIT }
}

// -- local days -------------------------------------------------------------------------------------------------------

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

function dayMs(iso: string): number | null {
  const match = DAY.exec(iso)
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  // Date.UTC rolls 2026-02-31 over to March; a real day reads back as what was written.
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? ms : null
}

/** A real day the gateway takes, which is one from 1970 on. */
export function isLocalDay(value: string): boolean {
  return (dayMs(value) ?? -1) >= 0
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  return isoOf((dayMs(iso) ?? 0) + days * 86_400_000)
}

/** The browser's calendar day, which is the day the gateway is asked about (the time zone goes with it). */
export function localToday(now: Date = new Date()): string {
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

/** The Monday on or before a day. */
export function weekStart(iso: string): string {
  const ms = dayMs(iso) ?? 0
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7
  return isoOf(ms - sinceMonday * 86_400_000)
}

export function bucketCount(from: string, to: string, bucket: UsageBucketSize): number {
  const a = dayMs(from)
  const b = dayMs(to)
  if (a === null || b === null || b < a) return 0
  if (bucket === "day") return Math.round((b - a) / 86_400_000) + 1
  if (bucket === "week") return Math.round(((dayMs(weekStart(to)) ?? 0) - (dayMs(weekStart(from)) ?? 0)) / (7 * 86_400_000)) + 1
  const [fa, fb] = [new Date(a), new Date(b)]
  return (fb.getUTCFullYear() - fa.getUTCFullYear()) * 12 + fb.getUTCMonth() - fa.getUTCMonth() + 1
}

/**
 * The bucket a range is asked for: the one chosen, or the next wider one when the chosen would pass `USAGE_MAX_BUCKETS`
 * (the gateway refuses more). Null when even months pass it, which no range a person would choose does.
 */
export function effectiveBucket(from: string, to: string, chosen: UsageBucketSize): UsageBucketSize | null {
  for (const bucket of USAGE_BUCKETS.slice(USAGE_BUCKETS.indexOf(chosen))) {
    if (bucketCount(from, to, bucket) <= USAGE_MAX_BUCKETS) return bucket
  }
  return null
}

/** The days a view covers, both inclusive. */
export function resolveRange(range: UsageRange, today: string): { from: string; to: string } {
  return range.kind === "custom" ? { from: range.from, to: range.to } : { from: addDays(today, 1 - PRESET_DAYS[range.preset]), to: today }
}

// -- the address ------------------------------------------------------------------------------------------------------

const OWN_KEYS = ["range", "from", "to", "bucket", ...USAGE_FILTERS, "split", "hide"] as const

function isPreset(value: string | null): value is RangePreset {
  return (RANGE_PRESETS as readonly string[]).includes(value ?? "")
}
function isBucket(value: string | null): value is UsageBucketSize {
  return (USAGE_BUCKETS as readonly string[]).includes(value ?? "")
}

/** Repeated values, trimmed, empty ones and repeats dropped, in the order written. */
function valuesOf(params: URLSearchParams, key: string): string[] {
  const seen = new Set<string>()
  for (const raw of params.getAll(key)) {
    const value = raw.trim()
    if (isNameable(value)) seen.add(value)
    if (seen.size >= MAX_FILTER_VALUES) break
  }
  return [...seen]
}

function parseRange(params: URLSearchParams): UsageRange {
  const from = params.get("from")?.trim() ?? ""
  const to = params.get("to")?.trim() ?? ""
  if (isLocalDay(from) && isLocalDay(to) && from <= to && effectiveBucket(from, to, "month") !== null) return { kind: "custom", from, to }
  const raw = params.get("range")
  return { kind: "preset", preset: isPreset(raw) ? raw : DEFAULT_PRESET }
}

function parseFilters(params: URLSearchParams): Record<UsageFilter, string[]> {
  const filters = emptyFilters()
  for (const filter of USAGE_FILTERS) {
    const values = valuesOf(params, filter)
    filters[filter] = filter === "source" ? values.filter((value) => (USAGE_SOURCES as readonly string[]).includes(value)) : values
  }
  return filters
}

function parseSplit(params: URLSearchParams): UsageSplit {
  const raw = params.get("split")
  return (SPLITS as readonly string[]).includes(raw ?? "") ? (raw as UsageSplit) : DEFAULT_SPLIT
}

function parseHidden(params: URLSearchParams): TokenKind[] {
  const hidden = new Set(params.getAll("hide").flatMap((value) => value.split(",")).map((value) => value.trim()))
  return TOKEN_KINDS.filter((kind) => hidden.has(kind))
}

export function parseUsageView(params: URLSearchParams): UsageView {
  const bucket = params.get("bucket")
  return { range: parseRange(params), bucket: isBucket(bucket) ? bucket : DEFAULT_BUCKET, filters: parseFilters(params), hide: parseHidden(params), split: parseSplit(params) }
}

/** `existing` with this screen's parameters replaced by `view`'s, and any other parameter left as it was. */
export function applyUsageView(existing: URLSearchParams, view: UsageView): URLSearchParams {
  const next = new URLSearchParams(existing)
  for (const key of OWN_KEYS) next.delete(key)
  if (view.range.kind === "custom") {
    next.set("from", view.range.from)
    next.set("to", view.range.to)
  } else if (view.range.preset !== DEFAULT_PRESET) {
    next.set("range", view.range.preset)
  }
  if (view.bucket !== DEFAULT_BUCKET) next.set("bucket", view.bucket)
  for (const filter of USAGE_FILTERS) for (const value of view.filters[filter]) next.append(filter, value)
  if (view.split !== DEFAULT_SPLIT) next.set("split", view.split)
  for (const kind of view.hide) next.append("hide", kind)
  return next
}

/** Whether anything is set that Clear all would reset. Hidden token kinds are the legend's, not a filter. */
export function hasActiveFilters(view: UsageView): boolean {
  const base = defaultView()
  return (
    view.range.kind === "custom" ||
    (base.range.kind === "preset" && view.range.preset !== base.range.preset) ||
    view.bucket !== base.bucket ||
    USAGE_FILTERS.some((filter) => view.filters[filter].length > 0)
  )
}

/** Clear all: the date range, the bucket and every filter back to their defaults. Hidden kinds stay hidden and the split stays. */
export function clearFilters(view: UsageView): UsageView {
  return { ...defaultView(), hide: view.hide, split: view.split }
}

// -- the request ------------------------------------------------------------------------------------------------------

export interface UsageRequest {
  /** The query string `GET /api/usage/analytics` is sent, which is also what the cache is keyed on. */
  query: string
  range: { from: string; to: string }
  /** The bucket asked for, which is `chosen` unless it was widened. */
  bucket: UsageBucketSize
  widenedFrom: UsageBucketSize | null
}

export function usageRequest(view: UsageView, today: string, timeZone: string): UsageRequest | null {
  const range = resolveRange(view.range, today)
  const bucket = effectiveBucket(range.from, range.to, view.bucket)
  if (bucket === null) return null
  const params = new URLSearchParams({ from: range.from, to: range.to, tz: timeZone, bucket })
  for (const filter of USAGE_FILTERS) for (const value of view.filters[filter]) params.append(filter, value)
  return { query: params.toString(), range, bucket, widenedFrom: bucket === view.bucket ? null : view.bucket }
}

/** The browser's IANA time zone, which the gateway cuts days by. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}
