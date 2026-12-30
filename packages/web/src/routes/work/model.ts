import type { Grant, GrantState, HistoryRange, LoadPoint, WorkHost } from "@/lib/api-work-grants"
import { localDay, localTime } from "@/lib/local-time"

/** The arithmetic of the Work page: where a moment sits on the shared time axis, where a line has a gap, how grant
 *  bars stack, and what the numbers say. No markup, so it is tested as figures. */

export const RANGES: Record<HistoryRange, { label: string; words: string }> = {
  "1h": { label: "1 h", words: "last hour" },
  "24h": { label: "24 h", words: "last 24 hours" },
  "7d": { label: "7 d", words: "last 7 days" },
}

export const STATE_LABEL: Record<GrantState, string> = {
  queued: "Waiting",
  running: "Running",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
  "timed-out": "Timed out",
  "gave-up": "Gave up waiting",
  lost: "Lost",
}

export interface Span {
  from: number
  to: number
}

/** Where `at` sits along the span, 0 to 1. */
export function fraction({ from, to }: Span, at: number): number {
  if (to <= from) return 0
  return Math.min(1, Math.max(0, (at - from) / (to - from)))
}

/** A sample may be a little late. A missing one leaves two steps between neighbours, which is past this. */
const GAP_STEPS = 1.75
/** The newest sample may not have arrived yet, so the right edge waits longer before it is called a gap. */
const TRAILING_STEPS = 2.5

export interface Coverage<T> {
  /** Runs of neighbouring samples. A line is drawn inside a run, never across two. */
  runs: T[][]
  /** The stretches with no sample. Never drawn as zero. */
  gaps: Span[]
}

export function coverage<T extends { at: number }>(points: readonly T[], span: Span, stepMs: number): Coverage<T> {
  const inside = points.filter((point) => point.at >= span.from && point.at <= span.to).sort((a, b) => a.at - b.at)
  if (inside.length === 0) return { runs: [], gaps: [{ ...span }] }
  const runs: T[][] = [[inside[0]!]]
  const gaps: Span[] = []
  const first = inside[0]!.at
  if (first - span.from > stepMs * GAP_STEPS) gaps.push({ from: span.from, to: first - stepMs })
  for (let i = 1; i < inside.length; i++) {
    const before = inside[i - 1]!.at
    const at = inside[i]!.at
    if (at - before > stepMs * GAP_STEPS) {
      gaps.push({ from: before, to: at - stepMs })
      runs.push([inside[i]!])
    } else runs[runs.length - 1]!.push(inside[i]!)
  }
  const last = inside[inside.length - 1]!.at
  if (span.to - last > stepMs * TRAILING_STEPS) gaps.push({ from: last, to: span.to })
  return { runs, gaps }
}

/** The four parts of a sample, bottom of the stack first. */
export const PARTS = [
  { key: "grants", label: "Grants", color: "var(--viz-series-1)" },
  { key: "sessions", label: "Agent sessions", color: "var(--viz-series-3)" },
  { key: "containers", label: "Containers", color: "var(--viz-series-4)" },
  { key: "other", label: "Everything else", color: "var(--viz-other)" },
] as const

export function totalOf(point: LoadPoint): number {
  return point.grants + point.sessions + (point.containers ?? 0) + point.other
}

/** The mean total over the samples there are; null with none, which is not the same as idle. */
export function averageLoad(points: readonly LoadPoint[]): number | null {
  if (points.length === 0) return null
  return points.reduce((sum, point) => sum + totalOf(point), 0) / points.length
}

export interface Bar {
  grant: Grant
  lane: number
  /** Null when the grant never waited inside the span. */
  wait: Span | null
  run: Span | null
}

const endOf = (grant: Grant, now: number) => grant.endedAt ?? now

/** Grants as bars in as few lanes as they fit without overlapping, oldest request first. */
export function packBars(grants: readonly Grant[], span: Span): { bars: Bar[]; lanes: number } {
  const seen = grants
    .filter((grant) => endOf(grant, span.to) >= span.from && grant.askedAt <= span.to)
    .sort((a, b) => a.askedAt - b.askedAt)
  const clearance = (span.to - span.from) / 200
  const ends: number[] = []
  const bars = seen.map((grant): Bar => {
    const from = Math.max(span.from, grant.askedAt)
    const to = Math.min(span.to, endOf(grant, span.to))
    let lane = ends.findIndex((end) => end + clearance <= from)
    if (lane < 0) lane = ends.length
    ends[lane] = to
    const started = grant.startedAt
    const waitEnd = Math.min(to, started ?? to)
    return {
      grant,
      lane,
      wait: waitEnd > from ? { from, to: waitEnd } : null,
      run: started !== null && to > span.from ? { from: Math.max(span.from, started), to: Math.max(to, started) } : null,
    }
  })
  return { bars, lanes: ends.length }
}

export function cpusOf(grant: Grant): number | null {
  return grant.cpus ?? grant.cpusAsked
}

export interface Heavy {
  grant: Grant
  ranMs: number
  /** CPUs held times the time they were held inside the span. */
  heldCpuMs: number
}

/** The grants that held the most CPU time inside the span: what made a busy stretch busy. */
export function heaviest(grants: readonly Grant[], span: Span, count: number): Heavy[] {
  return grants
    .flatMap((grant): Heavy[] => {
      if (grant.startedAt === null) return []
      const ranMs = Math.min(span.to, endOf(grant, span.to)) - Math.max(span.from, grant.startedAt)
      return ranMs > 0 ? [{ grant, ranMs, heldCpuMs: ranMs * (cpusOf(grant) ?? 1) }] : []
    })
    .sort((a, b) => b.heldCpuMs - a.heldCpuMs)
    .slice(0, count)
}

export function duration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return "under a minute"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** A CPU figure to one decimal, with no trailing zero. */
export function cpuFigure(cpus: number): string {
  return String(Math.round(cpus * 10) / 10)
}

export function clockOf(at: number): string {
  return localTime(new Date(at))
}

export function momentOf(at: number, now: number): string {
  const day = localDay(new Date(at))
  return day === localDay(new Date(now)) ? clockOf(at) : `${day}, ${clockOf(at)}`
}

export interface Tick {
  at: number
  label: string
}

/** Labels for the time axis, on the reader's own round times: ten minutes, three hours or midnight. */
export function ticks(range: HistoryRange, span: Span): Tick[] {
  const found: Tick[] = []
  const cursor = new Date(span.from)
  if (range === "1h") cursor.setMinutes(Math.ceil(cursor.getMinutes() / 10) * 10, 0, 0)
  else if (range === "24h") cursor.setHours(Math.ceil((cursor.getHours() + 1) / 3) * 3, 0, 0, 0)
  else cursor.setHours(24, 0, 0, 0)
  while (cursor.getTime() <= span.to) {
    const at = cursor.getTime()
    if (at >= span.from) found.push({ at, label: range === "7d" ? cursor.toLocaleDateString(undefined, { weekday: "short" }) : clockOf(at) })
    if (range === "1h") cursor.setMinutes(cursor.getMinutes() + 10)
    else if (range === "24h") cursor.setHours(cursor.getHours() + 3)
    else cursor.setDate(cursor.getDate() + 1)
  }
  return found
}

export const HOST_STATE_LABEL: Record<WorkHost["state"], string> = {
  off: "Off",
  ready: "Ready",
  "not-working": "Not working",
  unreachable: "Unreachable",
  unchecked: "Not checked yet",
}

function commandWait(host: WorkHost): string {
  const atOnce = host.effective?.atOnce
  return atOnce && host.running.length >= atOnce ? `All ${atOnce} places are in use` : "Waiting for its turn"
}

function enforcedWait(host: WorkHost, first: Grant): string {
  const budget = host.effective?.grantCpus
  const held = host.running.reduce((sum, grant) => sum + (cpusOf(grant) ?? 0), 0)
  const asked = first.cpusAsked ?? first.cpus ?? 1
  return budget && budget - held < Math.ceil(asked / 2) ? `${held} of ${budget} grant CPUs are held` : "Waiting for its turn"
}

/** Why a waiting grant has not started, from what the host's running grants hold. */
export function waitReason(host: WorkHost, first: Grant): string {
  if (host.state !== "ready") return host.reason ?? `This machine is ${HOST_STATE_LABEL[host.state].toLowerCase()}.`
  return host.backend === "command" ? commandWait(host) : enforcedWait(host, first)
}

function containersText(host: WorkHost): string | null {
  if (host.containersLimited === false) return "containers not limited"
  const share = host.containersLimited ? host.effective?.containerCpus : null
  return share ? `${share} for containers` : null
}

function commandText(host: WorkHost): string {
  const atOnce = host.effective?.atOnce
  const limit = atOnce ? `asked to run up to ${atOnce} grants at once` : "no limit on grants at once"
  return `Runs on another machine \u00b7 ${limit}, not enforced`
}

/** What a host's CPUs are set aside for, in words. */
export function splitText(host: WorkHost): string {
  if (host.backend === "command") return commandText(host)
  const policy = host.effective
  if (!policy || !host.cpus) return host.reason ?? "Nothing has been read from this machine yet."
  const each = policy.grantSize ? ` (${policy.grantSize} each)` : ""
  const parts = [
    policy.grantCpus ? `${policy.grantCpus} for grants${each}` : null,
    policy.sessionsCpus ? `${policy.sessionsCpus} for agent sessions` : "agent sessions not limited",
    containersText(host),
  ]
  return `${host.cpus} CPUs: ${parts.filter(Boolean).join(", ")}`
}
