import { BUCKET_COLUMN, periodOf, statusOf, type Frame } from "./chart-frame"
import { ChartCard, ChartTable, type Series } from "./chart-parts"
import { formatDuration, formatExact } from "./format"
import { TimeChart } from "./time-chart"

const SESSIONS: Series[] = [{ key: "sessions", label: "Sessions", color: "var(--viz-sessions)" }]
const ACTIVE: Series[] = [{ key: "active", label: "Active time", color: "var(--viz-active)" }]
const MESSAGES: Series[] = [
  { key: "toAgents", label: "To agents", color: "var(--viz-to-agents)" },
  { key: "fromAgents", label: "From agents", color: "var(--viz-from-agents)" },
]

const SECOND = 1000
const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

/** What an axis of milliseconds counts in: seconds up to two minutes, minutes up to two hours, hours up to three days, then days. */
function timeAxis(maxMs: number) {
  if (maxMs < 2 * MINUTE) return { divisor: SECOND, format: (value: number) => `${value}s` }
  if (maxMs < 2 * HOUR) return { divisor: MINUTE, format: (value: number) => `${value}m` }
  if (maxMs < 3 * DAY) return { divisor: HOUR, format: (value: number) => `${value}h` }
  return { divisor: DAY, format: (value: number) => `${value}d` }
}

/** A table of one figure (or two) per bucket. */
function PeriodTable({ frame, caption, head, cells }: { frame: Frame; caption: string; head: string[]; cells: (index: number) => string[] }) {
  const period = periodOf(frame)
  const buckets = frame.data?.buckets ?? []
  return <ChartTable caption={caption} head={[BUCKET_COLUMN[frame.bucket], ...head]} rows={buckets.map((entry, index) => [period(entry), ...cells(index)])} />
}

function SessionsCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  return (
    <ChartCard
      testId="chart-sessions"
      title="Sessions over time"
      subtitle={`Started, per ${frame.bucket}`}
      status={statusOf(frame, (data) => data.totals.sessions === 0)}
      stale={frame.stale}
      emptyText="No sessions started in this range."
      table={<PeriodTable frame={frame} caption="Sessions over time" head={["Sessions"]} cells={(index) => [formatExact(buckets[index]!.sessions)]} />}
    >
      <TimeChart label="Sessions started over time" buckets={buckets} bucket={frame.bucket} series={SESSIONS} valueOf={(index) => buckets[index]?.sessions ?? 0} format={formatExact} unit="sessions" />
    </ChartCard>
  )
}

function ActiveCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  const maxMs = Math.max(0, ...buckets.map((entry) => entry.activeMs))
  return (
    <ChartCard
      testId="chart-active"
      title="Active time over time"
      subtitle={`Engines working on a turn, per ${frame.bucket}`}
      status={statusOf(frame, (data) => data.totals.activeMs === 0)}
      stale={frame.stale}
      emptyText="No engine time recorded in this range."
      table={<PeriodTable frame={frame} caption="Active time over time" head={["Active time"]} cells={(index) => [formatDuration(buckets[index]!.activeMs)]} />}
    >
      <TimeChart
        label="Active time over time"
        buckets={buckets}
        bucket={frame.bucket}
        series={ACTIVE}
        valueOf={(index) => buckets[index]?.activeMs ?? 0}
        format={formatDuration}
        unit=""
        axis={timeAxis(maxMs)}
      />
    </ChartCard>
  )
}

function MessagesLegend() {
  return (
    <div className="mb-[var(--space-2)] flex flex-wrap gap-x-[var(--space-4)] gap-y-1 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      {MESSAGES.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-2">
          <span aria-hidden className="inline-block size-3 rounded-[3px]" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  )
}

function MessagesCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  return (
    <ChartCard
      testId="chart-messages"
      title="Messages over time"
      subtitle={`To and from agents, per ${frame.bucket}`}
      status={statusOf(frame, (data) => data.totals.messages.toAgents + data.totals.messages.fromAgents === 0)}
      stale={frame.stale}
      emptyText="No messages in this range."
      table={
        <PeriodTable
          frame={frame}
          caption="Messages over time"
          head={["To agents", "From agents"]}
          cells={(index) => [formatExact(buckets[index]!.messages.toAgents), formatExact(buckets[index]!.messages.fromAgents)]}
        />
      }
    >
      <MessagesLegend />
      <TimeChart
        label="Messages over time, to and from agents"
        buckets={buckets}
        bucket={frame.bucket}
        series={MESSAGES}
        valueOf={(index, key) => buckets[index]?.messages[key as "toAgents" | "fromAgents"] ?? 0}
        format={formatExact}
        unit="messages"
        withTotal
      />
    </ChartCard>
  )
}

export function ActivityGroup({ frame }: { frame: Frame }) {
  return (
    <div className="flex flex-col gap-[var(--space-3)]">
      <h3 className="text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Activity</h3>
      <div className="grid grid-cols-1 gap-[var(--space-3)] @min-[680px]/usage:grid-cols-2">
        <SessionsCard frame={frame} />
        <ActiveCard frame={frame} />
      </div>
      <MessagesCard frame={frame} />
    </div>
  )
}
