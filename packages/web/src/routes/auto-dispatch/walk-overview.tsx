import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { ArrowUpRight, CircleAlert, Pause, Play } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import { StateLine } from "@/components/ui/state-line"
import { describeCron, formatNextRun, formatRunTime, nextCronDate } from "@/lib/cron-utils"
import type { BoardWalkStatus, StartedSession, TickRecord } from "@/lib/api-auto-dispatch"
import { RunGlyph } from "../cron/shared"
import { agoLabel, shortClock } from "./format"
import { LINK_CLASS, SURFACE, SectionHeading, TodoLink } from "./parts"
import { OUTCOME_LABEL, lastWalkedTick, tickGlyph, tickHeadline } from "./tick-model"
import type { WindowGlance } from "./usage-projection"

/**
 * The board walk at a glance: is it on, when it last ran
 * and runs next, what its last tick started, what it left for a person and how
 * much Claude capacity is left, then how it is set up. One grouped-inset list
 * of label/value rows, two columns wide on a desktop and one on a phone.
 * Read-only: the rules are prose in `board-walk.md` and when it runs is its
 * cron job, linked here for run-now, rescheduling and the switch.
 */

type WalkState = { tone: "on" | "running" | "off" | "warn"; label: string; detail?: string }

export function walkState(status: BoardWalkStatus): WalkState {
  if (status.running) return { tone: "running", label: "Ticking now" }
  if (!status.exists) return { tone: "warn", label: "No rules file" }
  if (!status.job) return { tone: "off", label: "By hand only", detail: "no cron job — runs only when started by hand" }
  if (status.scheduled) return { tone: "on", label: "Scheduled" }
  // Enabled but not armed: the scheduler refused its schedule or zone.
  return status.job.enabled
    ? { tone: "warn", label: "Not scheduled", detail: "not scheduled — the cron job's schedule or zone is not valid" }
    : { tone: "off", label: "Switched off", detail: "switched off — its cron job is disabled" }
}

function StateBadge({ state }: { state: WalkState }) {
  if (state.tone === "running") return <StateLine state="working" label={state.label} />
  const variant = state.tone === "on" ? "success" : state.tone === "warn" ? "warning" : "secondary"
  const Glyph = state.tone === "on" ? Play : state.tone === "warn" ? CircleAlert : Pause
  return (
    <Badge variant={variant} data-testid="walk-state">
      <Glyph aria-hidden />
      <span className="chip__label">{state.label}</span>
    </Badge>
  )
}

function Row({ label, children, wide = false, testId }: { label: string; children: ReactNode; wide?: boolean; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className={`flex min-h-[48px] items-baseline gap-3 border-t border-[var(--separator)] px-4 py-[13px] ${wide ? "md:col-span-2" : ""}`}
    >
      <dt className="w-[6.5rem] flex-none text-[length:var(--text-caption1)] text-[var(--text-secondary)] sm:w-28">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--text-footnote)] text-[var(--text-primary)] [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

const Quiet = ({ children }: { children: ReactNode }) => <span className="text-[var(--text-secondary)]">{children}</span>

function TodoIds({ ids, empty }: { ids: string[]; empty: string }) {
  if (ids.length === 0) return <Quiet>{empty}</Quiet>
  const shown = ids.slice(0, 6)
  return (
    <>
      {shown.map((id) => <TodoLink key={id} id={id} />)}
      {ids.length > shown.length && <Quiet>and {ids.length - shown.length} more</Quiet>}
    </>
  )
}

function LastRun({ tick, now }: { tick: TickRecord | undefined; now: number }) {
  if (!tick) return <Quiet>Not yet</Quiet>
  const at = Date.parse(tick.at)
  return (
    <>
      <RunGlyph outcome={tickGlyph(tick.outcome)} size={20} label={OUTCOME_LABEL[tick.outcome]} />
      <span title={new Date(at).toLocaleString()}>{agoLabel(at, now)}</span>
      <Quiet>· {tick.trigger === "manual" ? "by hand" : "on schedule"}{tick.outcome === "ok" ? "" : ` · ${OUTCOME_LABEL[tick.outcome].toLowerCase()}`}</Quiet>
      {tick.sessionId && (
        <Link to={`/chat/${tick.sessionId}`} className={`${LINK_CLASS} inline-flex items-center gap-0.5`}>
          Turn<ArrowUpRight size={12} aria-hidden />
        </Link>
      )}
    </>
  )
}

function NextRun({ status, now }: { status: BoardWalkStatus; now: number }) {
  const job = status.job
  if (!job) return <Quiet>Only when started by hand</Quiet>
  if (!status.scheduled) return <Quiet>{job.enabled ? "Not scheduled" : "Switched off"}</Quiet>
  const next = nextCronDate(job.schedule, job.timezone, new Date(now))
  if (!next) return <Quiet>Not known</Quiet>
  return (
    <>
      <span>{formatNextRun(next, new Date(now))}</span>
      <Quiet>· {formatRunTime(next.getTime(), new Date(now))}</Quiet>
    </>
  )
}

function Capacity({ glance, account, onShow }: { glance: WindowGlance[]; account?: string; onShow: () => void }) {
  const known = glance.filter((window) => window.usedPercent !== null)
  return (
    <>
      {account && <span className="text-[var(--text-secondary)]">{account}:</span>}
      {known.length === 0 ? <Quiet>No reading yet</Quiet> : known.map((window) => (
        <span key={window.name} className="tabular-nums">
          {window.name} <span className="font-[var(--weight-semibold)]">{Math.round(window.usedPercent!)}%</span> used
          {window.exhaustsAt !== undefined && (
            <span className="text-[var(--danger-soft-foreground)]"> · runs out {shortClock(window.exhaustsAt)}</span>
          )}
        </span>
      ))}
      <button type="button" onClick={onShow} className={`${LINK_CLASS} min-h-6`}>Graph</button>
    </>
  )
}

function Schedule({ status, state }: { status: BoardWalkStatus; state: WalkState }) {
  const job = status.job
  if (!job) return <Quiet>{state.detail}</Quiet>
  return (
    <>
      <span>{describeCron(job.schedule)}</span>
      <code className="font-mono text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{job.schedule}</code>
      <Quiet>{job.timezone}</Quiet>
      <Link to={`/cron/${encodeURIComponent(job.id)}`} className={LINK_CLASS}>{job.name}</Link>
      {state.detail && <span className="basis-full text-[var(--text-secondary)]">{state.detail}</span>}
    </>
  )
}

function Rules({ status }: { status: BoardWalkStatus }) {
  const retired = status.retiredKeys
  return (
    <>
      <code className="min-w-0 break-all font-mono text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{status.path}</code>
      {retired.length > 0 && (
        <span className="basis-full text-[var(--text-secondary)]">
          {retired.join(", ")} in board-walk.md {retired.length === 1 ? "is" : "are"} no longer read: the cron job schedules the walk.
        </span>
      )}
    </>
  )
}

interface OverviewProps {
  status: BoardWalkStatus | null
  absent: boolean
  ticks: TickRecord[]
  sessions: StartedSession[]
  glance: WindowGlance[]
  /** With several Claude accounts, the one the capacity line is for (the usage card's pick). */
  capacityAccount?: string
  now: number
  onShowCapacity: () => void
}

/** The rows, for a walk whose status was read. */
function WalkRows({ status, ticks, sessions, glance, capacityAccount, now, onShowCapacity }: OverviewProps & { status: BoardWalkStatus }) {
  const last = ticks[0] ?? status.lastTick
  // What the walk started and left for a person comes from the newest tick that
  // walked the board; a skipped or failed tick on top of it says nothing of either.
  const walked = lastWalkedTick(ticks.length > 0 ? ticks : status.lastTick ? [status.lastTick] : [])
  const { started, needsPerson } = tickHeadline(walked)
  const startedEmpty = walked ? (walked === last ? "Nothing last tick" : "Nothing at the last full tick") : "Nothing yet"
  const weekStarts = sessions.filter((session) => session.startedBy === "board-walk-dispatch").length
  const off = Object.entries(status.settings.actions).filter(([, on]) => !on).map(([name]) => name)
  return (
    <>
      <Row label="Last run" testId="walk-last-run"><LastRun tick={last} now={now} /></Row>
      <Row label="Next run" testId="walk-next-run"><NextRun status={status} now={now} /></Row>
      <Row label="Started" testId="walk-started">
        <TodoIds ids={started.map((decision) => decision.workItemId)} empty={startedEmpty} />
        <Quiet>· {weekStarts} this week</Quiet>
      </Row>
      <Row label="Needs a person" testId="walk-needs-person">
        <TodoIds ids={needsPerson.map((decision) => decision.workItemId)} empty="Nothing" />
      </Row>
      <Row label="Capacity" testId="walk-capacity"><Capacity glance={glance} account={capacityAccount} onShow={onShowCapacity} /></Row>
      <Row label="Schedule" testId="walk-schedule"><Schedule status={status} state={walkState(status)} /></Row>
      <Row label="Runs as">
        <span>{status.settings.employee}</span>
        {status.settings.model && <Quiet>on {status.settings.model}</Quiet>}
      </Row>
      <Row label="Actions" testId="walk-actions">
        <span>{off.length === 0 ? "Every action is on" : `Switched off: ${off.join(", ")}`}</span>
      </Row>
      <Row label="Rules" wide testId="walk-rules"><Rules status={status} /></Row>
    </>
  )
}

export function WalkOverview(props: OverviewProps) {
  const { status, absent } = props
  const state = status ? walkState(status) : null
  return (
    <section aria-labelledby="walk-heading" data-testid="board-walk">
      <SectionHeading id="walk-heading" title="Board walk" trailing={state && <StateBadge state={state} />} />
      {status && status.problems.length > 0 && (
        <div role="alert" className="mb-[var(--space-3)] rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
          {status.problems.join("; ")}
        </div>
      )}
      <dl className={`${SURFACE} grid grid-cols-1 md:grid-cols-2 [&>div:first-child]:border-t-0 md:[&>div:nth-child(2)]:border-t-0`}>
        {status && !absent ? <WalkRows {...props} status={status} /> : (
          <Row label="Status" wide>
            <Quiet>{absent ? "The board walk is not running in this gateway." : "Its status could not be read."}</Quiet>
          </Row>
        )}
      </dl>
    </section>
  )
}
