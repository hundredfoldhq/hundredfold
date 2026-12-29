import { useRef, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { RefreshCw } from "@/components/ui/icon"
import { Button, buttonVariants } from "@/components/ui/button"
import { OptionPills } from "@/components/ui/option-pills"
import { Skeleton } from "@/components/ui/skeleton"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import type { Grant, HistoryRange, WorkGrants, WorkHistory, WorkHost } from "@/lib/api-work-grants"
import { cn } from "@/lib/utils"
import { grantKey } from "./grant-lists"
import { GrantDetail } from "./grant-detail"
import { HostPanel, currentLoad } from "./host-panel"
import { PARTS, RANGES, STATE_LABEL, cpuFigure, momentOf } from "./model"
import { STATE_LOOK } from "./vocab"
import { useWorkHistory, useWorkOverview } from "./use-work"

/**
 * Work: each machine's CPU over time, and the heavy work running and waiting on it. One panel per machine; a grant
 * opens beside them, or in their place where the pane is narrow.
 */

const RANGE_OPTIONS = (Object.keys(RANGES) as HistoryRange[]).map((value) => ({ value, label: RANGES[value].label }))

/** A host with no backend is listed only while it still has something to show. */
function shownHosts(hosts: WorkHost[], history: WorkHistory | undefined): WorkHost[] {
  return hosts.filter((host) => {
    if (host.backend !== "off" || host.running.length || host.waiting.length) return true
    return Boolean(history?.hosts.find((entry) => entry.host === host.host)?.grants.length)
  })
}

function Summary({ hosts, now }: { hosts: WorkHost[]; now: number }) {
  const running = hosts.reduce((sum, host) => sum + host.running.length, 0)
  const waiting = hosts.reduce((sum, host) => sum + host.waiting.length, 0)
  let used = 0
  let limit = 0
  for (const host of hosts) {
    const load = currentLoad(host, now)
    const sessions = host.effective?.sessionsCpus
    if (!load || !sessions || host.backend !== "enforced") continue
    used += load.sessions
    limit += sessions
  }
  return (
    <p data-testid="work-summary" className="flex flex-wrap gap-x-4 gap-y-1">
      <span><b className="text-[var(--text-primary)]">{running}</b> running</span>
      <span><b className="text-[var(--text-primary)]">{waiting}</b> waiting</span>
      {limit ? <span>Agent sessions use <b className="text-[var(--text-primary)]">{cpuFigure(used)}</b> of {limit} CPUs</span> : null}
    </p>
  )
}

function Legend() {
  const states = ["queued", "running", "finished", "failed", "timed-out", "cancelled"] as const
  const item = "flex items-center gap-1.5"
  return (
    <div className="flex flex-col gap-1 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      <ul aria-label="What the bars mean" className="flex flex-wrap gap-x-3 gap-y-1">
        {states.map((state) => {
          const { icon: Icon, bar } = STATE_LOOK[state]
          return (
            <li key={state} className={item}>
              <span aria-hidden className={cn("h-2.5 w-4 rounded-[3px]", bar)} />
              <Icon aria-hidden size={12} />
              {STATE_LABEL[state]}
            </li>
          )
        })}
      </ul>
      <ul aria-label="What the CPU is split into, bottom first" className="flex flex-wrap gap-x-3 gap-y-1">
        {PARTS.map((part) => (
          <li key={part.key} className={item}>
            <span aria-hidden className="h-2.5 w-4 rounded-[3px]" style={{ background: part.color }} />
            {part.label}
          </li>
        ))}
        <li>A gap means no reading: asleep, or idle so long that measuring stopped. Never zero.</li>
      </ul>
    </div>
  )
}

/** Nothing to draw yet, or the feature is off: where to go to change that. */
function Empty({ enabled }: { enabled: boolean }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-4">
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {enabled ? "No machine is set up for work grants yet. Choose how heavy work runs on one." : "Work grants are off. Nothing about how agents run commands is changed."}
      </p>
      <Link to="/settings/work" className={cn(buttonVariants({ variant: "secondary" }), "min-h-11")}>Open Work settings</Link>
    </div>
  )
}

/** The grant that is open, found again in the newest answers; the one last seen once it has left them. */
function useOpenGrant(data: WorkGrants | undefined, history: WorkHistory | undefined) {
  const [seen, setSeen] = useState<Grant | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const key = seen ? grantKey(seen) : null
  const all = [...(data?.hosts.flatMap((host) => [...host.running, ...host.waiting]) ?? []), ...(history?.hosts.flatMap((host) => host.grants) ?? [])]
  const grant = key ? (all.find((entry) => grantKey(entry) === key) ?? seen) : null
  return {
    grant,
    key,
    open: (next: Grant) => {
      opener.current = document.activeElement as HTMLElement | null
      setSeen(next)
    },
    close: () => {
      setSeen(null)
      // After the panels are back on screen.
      requestAnimationFrame(() => opener.current?.focus())
    },
  }
}

function Failure({ children }: { children: string }) {
  return (
    <p role="alert" className="rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
      {children}
    </p>
  )
}

type Query<T> = { data: T | undefined; error: Error | null; isPending: boolean; isFetching: boolean; dataUpdatedAt: number; refetch: () => unknown }

function Failures({ overview, history }: { overview: Query<WorkGrants>; history: Query<WorkHistory> }) {
  return (
    <>
      {overview.error ? <Failure>{`Couldn\u2019t read work grants: ${overview.error.message}`}</Failure> : null}
      {history.error ? <Failure>{`Couldn\u2019t read the history: ${history.error.message}`}</Failure> : null}
    </>
  )
}

/** The range, then a panel for each machine. */
function Panels({ overview, history, hosts, range, onRange, now, open }: {
  overview: Query<WorkGrants>
  history: WorkHistory | undefined
  hosts: WorkHost[]
  range: HistoryRange
  onRange: (range: HistoryRange) => void
  now: number
  open: ReturnType<typeof useOpenGrant>
}) {
  const data = overview.data
  return (
    <div className={cn("min-w-0 flex-col gap-3", open.grant ? "hidden @min-[1000px]/work:flex" : "flex")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <OptionPills touch label="Time range" options={RANGE_OPTIONS} selected={range} onSelect={(value) => onRange(value as HistoryRange)} />
        {history ? <span className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{momentOf(history.to, Date.now())}</span> : null}
      </div>
      {overview.isPending ? <Skeleton height={320} className="rounded-[var(--radius-lg)]" /> : null}
      {data && (!data.enabled || hosts.length === 0) ? <Empty enabled={data.enabled} /> : null}
      {hosts.length ? <Legend /> : null}
      {hosts.map((host) => <HostPanel key={host.host} host={host} history={history} range={range} now={now} openKey={open.key} onOpen={open.open} />)}
    </div>
  )
}

function Header({ summary, busy, onRefresh }: { summary: ReactNode; busy: boolean; onRefresh: () => void }) {
  return (
    <LargeTitleHeader
      title="Work"
      subtitle={summary}
      trailing={
        <Button variant="ghost" size="icon" className="size-11" onClick={onRefresh} aria-label="Refresh" aria-busy={busy}>
          <RefreshCw size={17} className={busy ? "animate-spin" : ""} />
        </Button>
      }
    />
  )
}

export default function WorkPage() {
  const [range, setRange] = useState<HistoryRange>("1h")
  const overview = useWorkOverview()
  const history = useWorkHistory(range)
  const open = useOpenGrant(overview.data, history.data)
  // The gateway's own clock, as the history states it: a browser a minute out must not show a grant running for less.
  const now = history.data?.to ?? overview.dataUpdatedAt
  const hosts = shownHosts(overview.data?.hosts ?? [], history.data)
  const refresh = () => {
    void overview.refetch()
    void history.refetch()
  }
  const summary = overview.data ? <Summary hosts={hosts} now={now} /> : "Heavy work on each machine"
  return (
    <PageLayout>
      <PageScaffold contentWidth="1360px" scrollLabel="Work" header={<Header summary={summary} busy={overview.isFetching || history.isFetching} onRefresh={refresh} />}>
        <div className="@container/work flex flex-col gap-3">
          <Failures overview={overview} history={history} />
          <div className={cn("grid grid-cols-1 items-start gap-4", open.grant && "@min-[1000px]/work:grid-cols-[minmax(0,1fr)_22rem]")}>
            <Panels overview={overview} history={history.data} hosts={hosts} range={range} onRange={setRange} now={now} open={open} />
            {open.grant ? (
              <div className="min-w-0 @min-[1000px]/work:sticky @min-[1000px]/work:top-2">
                <GrantDetail grant={open.grant} host={overview.data?.hosts.find((host) => host.host === open.grant!.host)} now={now} onClose={open.close} />
              </div>
            ) : null}
          </div>
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
