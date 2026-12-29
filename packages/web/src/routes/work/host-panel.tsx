import type { Grant, HistoryRange, HostHistory, WorkHost, WorkHistory } from "@/lib/api-work-grants"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { CountsChart, CpuChart, GrantBars, TimeAxis, Unmeasured } from "./charts"
import { HeaviestList, RunningList, WaitingList } from "./grant-lists"
import { RANGES, averageLoad, clockOf, cpuFigure, heaviest, momentOf, splitText, ticks, totalOf, waitReason, type Span, type Tick } from "./model"
import { HostChip } from "./vocab"

/** A reading older than this is no longer "now": the host went quiet and measuring stopped. */
export const STALE_MS = 3 * 60_000

/** The host's latest sample, if it is still current. */
export function currentLoad(host: WorkHost, now: number) {
  if (host.state === "unreachable" || !host.now || now - host.now.at > STALE_MS) return null
  return host.now
}

interface Reading {
  label: string
  value: string
  warn?: boolean
  quiet?: boolean
}

function commandReadings(host: WorkHost): Reading[] {
  const atOnce = host.effective?.atOnce
  return [
    { label: "CPU", value: "Not measured", quiet: true },
    { label: "Grants now", value: atOnce ? `${host.running.length} of ${atOnce}` : String(host.running.length) },
    { label: "Sessions and containers", value: "Not visible", quiet: true },
  ]
}

function containerReading(host: WorkHost, used: number | null): Reading {
  const value = used === null ? "Not known" : `${cpuFigure(used)} CPUs in use`
  if (host.containersLimited === false) return { label: "Containers", value: `Not limited \u00b7 ${value}`, warn: true }
  const share = host.containersLimited ? host.effective?.containerCpus : null
  return { label: share ? `Containers share ${share} CPUs` : "Containers", value }
}

/** How much work was held up for want of a CPU, as a word and the figure. From 15% it is marked. */
function waitingReading(waiting: number): Reading {
  const level = waiting >= 15 ? "High" : waiting >= 5 ? "Some" : "Low"
  return { label: "Waiting for CPU", value: `${level} \u00b7 ${Math.round(waiting)}%`, warn: waiting >= 15 }
}

function enforcedReadings(host: WorkHost, now: number): Reading[] {
  const load = currentLoad(host, now)
  if (!load) {
    const last = host.sampledAt ? momentOf(host.sampledAt, now) : "Never"
    return [{ label: "CPU", value: "No reading", quiet: true }, { label: "Last reading", value: last, quiet: true }]
  }
  const sessions = host.effective?.sessionsCpus
  return [
    { label: "CPU now", value: host.cpus ? `${Math.round((totalOf(load) / host.cpus) * 100)}%` : `${cpuFigure(totalOf(load))} CPUs` },
    ...(load.waiting === null ? [] : [waitingReading(load.waiting)]),
    { label: "Agent sessions", value: sessions ? `${cpuFigure(load.sessions)} of ${sessions} CPUs` : `${cpuFigure(load.sessions)} CPUs` },
    containerReading(host, load.containers),
  ]
}

function Readings({ host, history, range, now }: { host: WorkHost; history: HostHistory | undefined; range: HistoryRange; now: number }) {
  const average = averageLoad(history?.load ?? [])
  const readings = host.backend === "command" ? commandReadings(host) : enforcedReadings(host, now)
  if (host.backend !== "command" && average !== null && host.cpus) {
    readings.push({ label: `Average, ${RANGES[range].words}`, value: `${Math.round((average / host.cpus) * 100)}%` })
  }
  return (
    <dl className="flex w-full flex-col gap-1 @min-[640px]/host:w-auto @min-[640px]/host:flex-row @min-[640px]/host:flex-wrap @min-[640px]/host:gap-x-5">
      {readings.map((reading) => (
        <div key={reading.label} className="flex items-baseline justify-between gap-3 @min-[640px]/host:flex-col @min-[640px]/host:items-start @min-[640px]/host:gap-0">
          <dt className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{reading.label}</dt>
          <dd
            className={cn(
              "text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)] [font-variant-numeric:tabular-nums]",
              reading.warn && "text-[var(--warning-soft-foreground)]",
              reading.quiet && "font-normal italic text-[var(--text-secondary)]",
            )}
          >
            {reading.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The most grants that run at once, where that is a number. */
function mostAtOnce(host: WorkHost): number | null {
  const policy = host.effective
  if (host.backend !== "enforced") return policy?.atOnce ?? null
  return policy?.grantCpus && policy.grantSize ? Math.max(1, Math.floor(policy.grantCpus / policy.grantSize)) : null
}

interface ChartsProps {
  host: WorkHost
  history: WorkHistory | undefined
  series: HostHistory | undefined
  range: HistoryRange
  openKey: string | null
  onOpen: (grant: Grant) => void
}

/** The CPU line, or what stands for it where nothing is measured. */
function CpuOf({ host, series, span, stepMs, marks, words }: { host: WorkHost; series: HostHistory | undefined; span: Span; stepMs: number; marks: Tick[]; words: string }) {
  if (host.backend === "command") return <Unmeasured />
  if (host.backend !== "enforced" || !host.cpus) return null
  return <CpuChart label={`${host.label} CPU over the ${words}, split into grants, agent sessions, containers and everything else`} load={series?.load ?? []} span={span} stepMs={stepMs} cpus={host.cpus} setAside={host.effective?.grantCpus ?? null} ticks={marks} />
}

function Charts({ host, history, series, range, openKey, onOpen }: ChartsProps) {
  if (!history) return <Skeleton height={208} className="rounded-[var(--radius-md)]" />
  const span = { from: history.from, to: history.to }
  const marks = ticks(range, span)
  const words = RANGES[range].words
  const prefix = `${host.host}/`
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <CpuOf host={host} series={series} span={span} stepMs={history.stepMs} marks={marks} words={words} />
      <CountsChart label={`${host.label}: grants running and waiting over the ${words}`} counts={series?.counts ?? []} span={span} stepMs={history.stepMs} limit={mostAtOnce(host)} ticks={marks} />
      <GrantBars grants={series?.grants ?? []} span={span} openId={openKey?.startsWith(prefix) ? openKey.slice(prefix.length) : null} onOpen={onOpen} />
      <TimeAxis ticks={marks} span={span} />
    </div>
  )
}

/** Why a host is not doing what its settings ask, above its figures. */
function Trouble({ host, now }: { host: WorkHost; now: number }) {
  if (host.state === "ready" || host.backend === "off") return null
  const since = host.state === "unreachable" && host.sampledAt ? ` Last reading ${clockOf(host.sampledAt) === momentOf(host.sampledAt, now) ? "at" : "on"} ${momentOf(host.sampledAt, now)}; the gap is no reading, not zero.` : ""
  return (
    <p className="rounded-[var(--radius-md)] bg-warning-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]">
      {host.reason ?? (host.state === "unreachable" ? "This machine cannot be reached." : "Limits are not being enforced here.")}{since}
    </p>
  )
}

/** Over an hour the lists above already name what runs, so only what has ended is added. Over longer, everything that
 *  held CPUs is ranked: that is what made a busy stretch busy. */
function heaviestOf(range: HistoryRange, grants: Grant[], span: Span) {
  const words = RANGES[range].words
  if (range !== "1h") return { title: `Most CPU time, ${words}`, rows: heaviest(grants, span, 6) }
  return { title: `Ended in the ${words}`, rows: heaviest(grants.filter((grant) => grant.endedAt !== null), span, 6) }
}

export function HostPanel({ host, history, range, now, openKey, onOpen }: {
  host: WorkHost
  history: WorkHistory | undefined
  range: HistoryRange
  now: number
  openKey: string | null
  onOpen: (grant: Grant) => void
}) {
  const series = history?.hosts.find((entry) => entry.host === host.host)
  const why = host.waiting[0] ? waitReason(host, host.waiting[0]) : null
  const past = history ? heaviestOf(range, series?.grants ?? [], { from: history.from, to: history.to }) : null
  return (
    <section aria-label={host.label} data-host={host.host} className="@container/host flex flex-col gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-all text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
              <span className="font-[family-name:var(--font-code)]">{host.label}</span>
            </h2>
            <HostChip host={host} />
          </div>
          {host.backend === "off" ? null : <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{splitText(host)}</p>}
        </div>
        {host.backend === "off" ? null : <Readings host={host} history={series} range={range} now={now} />}
      </header>
      <Trouble host={host} now={now} />
      <div className="grid grid-cols-1 items-start gap-4 @min-[820px]/host:grid-cols-[minmax(0,1fr)_20rem]">
        <Charts host={host} history={history} series={series} range={range} openKey={openKey} onOpen={onOpen} />
        <div className="flex min-w-0 flex-col gap-2">
          <RunningList grants={host.running} now={now} openKey={openKey} onOpen={onOpen} />
          <WaitingList grants={host.waiting} now={now} why={why} openKey={openKey} onOpen={onOpen} />
        </div>
      </div>
      {past ? <HeaviestList title={past.title} rows={past.rows} now={now} openKey={openKey} onOpen={onOpen} /> : null}
    </section>
  )
}
