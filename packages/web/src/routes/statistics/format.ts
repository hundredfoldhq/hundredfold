import type { UsageBucketSize } from "@hundredfold/usage-analytics-wire"

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })
const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 })

/** 1,284 under ten thousand, 12.9K, 4.2M, 1.3B above: the stat tile's auto-compact form. */
export function formatCount(value: number): string {
  return Math.abs(value) < 10_000 ? whole.format(value) : compact.format(value)
}

/** A figure in full, for the table views and the tooltip. */
export function formatExact(value: number): string {
  return whole.format(value)
}

/** The text for a cache-write figure that was never reported, which is not the same as none written. */
export const NOT_REPORTED = "n/a"

/** Whether these cache counts are a provider's that reports what its cache served and never what it wrote. */
export const cacheWriteNotReported = (cacheRead: number, cacheWrite: number): boolean => cacheWrite === 0 && cacheRead > 0

/**
 * A series' figure in a tooltip or a spoken label: `format`ed, but "n/a" for a cache write that was never reported.
 * `valueOf` reads any kind's value of the row or bucket the figure belongs to. A series that is not a token kind (an
 * engine, an account) is never "cacheWrite", so it is `format`ed as it is.
 */
export function formatFigure(format: (value: number) => string, key: string, valueOf: (key: string) => number): string {
  return key === "cacheWrite" && cacheWriteNotReported(valueOf("cacheRead"), valueOf("cacheWrite")) ? NOT_REPORTED : format(valueOf(key))
}

/**
 * One kind's figure for a table cell. A provider with an automatic cache, such as DeepSeek's, reports what it served from
 * the cache and never what it wrote, so a count with cache reads and no cache writes is "n/a" rather than a 0 that says
 * nothing was written.
 */
export function formatKind(tokens: { cacheRead: number; cacheWrite: number }, kind: "input" | "output" | "cacheRead" | "cacheWrite" | "total"): string {
  return formatFigure(formatExact, kind, (key) => (tokens as unknown as Record<string, number>)[key] ?? 0)
}

/** The tick on an axis: whole numbers under ten thousand, compact above. */
export function formatTick(value: number): string {
  return formatCount(value)
}

export function formatCost(value: number | null): string {
  if (value === null) return "Not recorded"
  if (value !== 0 && Math.abs(value) < 0.01) return "<$0.01"
  return new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value)
}

/** Milliseconds as the two largest units that are not zero: 3h 12m, 4m 20s, 38s. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 1) return ms > 0 ? "<1s" : "0s"
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return rest > 0 && minutes < 10 ? `${minutes}m ${rest}s` : `${minutes}m`
  return `${rest}s`
}

export function formatPercent(share: number): string {
  if (share > 0 && share < 0.01) return "<1%"
  return `${Math.round(share * 100)}%`
}

function utcNoon(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`)
}

const dayMonth = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" })
const dayMonthYear = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
const weekdayDay = new Intl.DateTimeFormat("en", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
const monthYear = new Intl.DateTimeFormat("en", { month: "short", year: "numeric", timeZone: "UTC" })
const dayMonthShortYear = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "2-digit", timeZone: "UTC" })
const monthShortYear = new Intl.DateTimeFormat("en", { month: "short", year: "2-digit", timeZone: "UTC" })
const monthOnly = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" })

/** A local day on its own: "12 Dec 2026". */
export function formatDay(iso: string): string {
  return dayMonthYear.format(utcNoon(iso))
}

/** A bucket in full, for a tooltip, a table row and an accessible name. */
export function bucketLabel(start: string, end: string, bucket: UsageBucketSize): string {
  if (bucket === "month") return monthYear.format(utcNoon(start))
  if (bucket === "week") return start === end ? weekdayDay.format(utcNoon(start)) : `${dayMonth.format(utcNoon(start))} to ${dayMonthYear.format(utcNoon(end))}`
  return weekdayDay.format(utcNoon(start))
}

/** A bucket as an axis tick: short, with the year only where the axis crosses one. */
export function bucketTick(start: string, bucket: UsageBucketSize, withYear: boolean): string {
  const date = utcNoon(start)
  if (bucket === "month") return withYear ? monthShortYear.format(date) : monthOnly.format(date)
  return withYear ? dayMonthShortYear.format(date) : dayMonth.format(date)
}

/** "2026-11-02T10:00:00Z" as a day in the given zone, for the line saying when token counts began. */
export function formatInstantDay(iso: string, timeZone: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  try {
    return new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone }).format(at)
  } catch {
    return new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(at)
  }
}

/** The local day (YYYY-MM-DD) an instant falls on in a zone, to compare with a range's days. */
export function instantLocalDay(iso: string, timeZone: string): string | null {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).formatToParts(at)
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ""
    return `${get("year")}-${get("month")}-${get("day")}`
  } catch {
    return at.toISOString().slice(0, 10)
  }
}

/** Nice axis: steps of 1, 2, 2.5, 5 or 10 times a power of ten, at most four of them. `whole` is for a count, whose ticks are
 *  whole numbers: a step of 2.5 sessions would be labelled 3. */
export function niceScale(max: number, whole = false): { ceiling: number; ticks: number[] } {
  if (!(max > 0)) return { ceiling: 1, ticks: [0, 1] }
  const power = 10 ** Math.floor(Math.log10(max))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate * 4 >= max && (!whole || Number.isInteger(candidate))) ?? 10 * power
  const ceiling = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let value = 0; value <= ceiling + step / 2; value += step) ticks.push(Math.round(value * 1e6) / 1e6)
  return { ceiling, ticks }
}
