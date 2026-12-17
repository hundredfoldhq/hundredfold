import type { UsageBucket } from "@hundredfold/usage-analytics-wire"
import { BUCKET_COLUMN, periodOf, statusOf, type Frame } from "./chart-frame"
import { ChartCard, ChartTable, type Series } from "./chart-parts"
import { formatDuration, formatExact } from "./format"
import { TimeChart } from "./time-chart"

const SESSIONS: Series[] = [{ key: "sessions", label: "Sessions", color: "var(--viz-sessions)" }]
const ACTIVE: Series[] = [{ key: "active", label: "Active time", color: "var(--viz-active)" }]
/**
 * Bottom first. Any two that can touch are told apart by colour-blind and normal vision, also when the kinds between them
 * are zero (`palette.test.ts` checks it). The messages sent before kinds were recorded sit at the bottom, in the
 * neutral, under every kind.
 */
export const MESSAGES: Series[] = [
  { key: "unrecorded", label: "Kind not recorded", color: "var(--viz-other)" },
  { key: "operatorToAgent", label: "You to agents", color: "var(--viz-to-agents)" },
  { key: "agentToOperator", label: "Agents to you", color: "var(--viz-from-agents)" },
  { key: "agentToAgent", label: "Agent to agent", color: "var(--viz-series-5)" },
  { key: "systemToAgent", label: "System to agents", color: "var(--viz-series-4)" },
]
export const PROBLEMS: Series[] = [
  { key: "notDelivered", label: "Not delivered", color: "var(--viz-series-4)" },
  { key: "turnError", label: "Turn errors", color: "var(--viz-series-5)" },
  { key: "limitStop", label: "Limit stops", color: "var(--viz-series-7)" },
]
export const COMMENTS: Series[] = [
  { key: "byOperator", label: "By you", color: "var(--viz-to-agents)" },
  { key: "byAgents", label: "By agents", color: "var(--viz-from-agents)" },
]

/** What each message kind and problem is, for the reader who has to guess: the page shows them under their charts. */
const MESSAGE_MEANINGS: Array<[string, string]> = [
  ["You to agents", "What you type or say to an agent."],
  ["Agents to you", "An agent's reply in a session that no other session is waiting on."],
  ["Agent to agent", "A message one session sends another, the brief that starts a delegated session, and a reply in a session that reports to another, counted once."],
  ["System to agents", "What the gateway itself sends an agent: the prompt that starts a Todo's session or a scheduled run, a connector's inbound message, and the notices it relays."],
]
const PROBLEM_MEANINGS: Array<[string, string]> = [
  ["Not delivered", "A queued message withdrawn, cancelled or replaced before it ran, a scheduled message that failed, or a send a guard refused."],
  ["Turn errors", "A turn that ended in an error."],
  ["Limit stops", "A turn a rate or usage limit stopped."],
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

function Legend({ series }: { series: Series[] }) {
  return (
    <div className="mb-[var(--space-2)] flex flex-wrap gap-x-[var(--space-4)] gap-y-1 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      {series.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-2">
          <span aria-hidden className="inline-block size-3 rounded-[3px]" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  )
}

/** What the figures under a chart mean, one line each. */
function Meanings({ items, note, testId }: { items: Array<[string, string]>; note?: string; testId: string }) {
  return (
    <div data-testid={testId} className="mt-[var(--space-3)] flex flex-col gap-1 border-t border-[var(--separator)] pt-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      {items.length > 0 ? (
        <dl className="flex flex-col gap-1">
          {items.map(([name, text]) => (
            <div key={name} className="flex flex-col gap-0.5 @min-[680px]/usage:flex-row @min-[680px]/usage:gap-2">
              <dt className="shrink-0 font-[var(--weight-semibold)] text-[var(--text-primary)] @min-[680px]/usage:w-32">{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? <p>{note}</p> : null}
    </div>
  )
}

/** When a figure that is only written down from now on begins, in words for the card. */
function recordedFrom(since: string | null | undefined, what: string): string {
  if (!since) return `${what} are written down from when this version is installed, so nothing is counted yet.`
  return `${what} are written down as they happen, from ${new Date(since).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}. Earlier days show none.`
}

function MessagesCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  const since = frame.data?.messageKindsSince
  return (
    <ChartCard
      testId="chart-messages"
      title="Messages over time"
      subtitle={`Who sent each message to whom, per ${frame.bucket}`}
      status={statusOf(frame, (data) => MESSAGES.every((item) => data.totals.messageKinds[item.key as keyof typeof data.totals.messageKinds] === 0))}
      stale={frame.stale}
      emptyText="No messages in this range."
      table={
        <PeriodTable
          frame={frame}
          caption="Messages over time"
          head={MESSAGES.map((item) => item.label)}
          cells={(index) => MESSAGES.map((item) => formatExact(buckets[index]!.messageKinds[item.key as keyof UsageBucket["messageKinds"]]))}
        />
      }
    >
      <Legend series={MESSAGES} />
      <TimeChart
        label="Messages over time, by who sent them and to whom"
        buckets={buckets}
        bucket={frame.bucket}
        series={MESSAGES}
        valueOf={(index, key) => buckets[index]?.messageKinds[key as keyof UsageBucket["messageKinds"]] ?? 0}
        format={formatExact}
        unit="messages"
        withTotal
      />
      <Meanings
        testId="messages-meanings"
        items={MESSAGE_MEANINGS}
        note={`${recordedFrom(since, "Kinds")} Messages from before that are counted as "Kind not recorded". Todo comments are counted on their own, below.`}
      />
    </ChartCard>
  )
}

function CommentsCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  return (
    <ChartCard
      testId="chart-comments"
      title="Todo comments over time"
      subtitle={`Written on Todos, per ${frame.bucket}`}
      status={statusOf(frame, (data) => data.totals.comments.byOperator + data.totals.comments.byAgents === 0)}
      stale={frame.stale}
      emptyText="No Todo comments in this range."
      table={
        <PeriodTable
          frame={frame}
          caption="Todo comments over time"
          head={COMMENTS.map((item) => item.label)}
          cells={(index) => COMMENTS.map((item) => formatExact(buckets[index]!.comments[item.key as keyof UsageBucket["comments"]]))}
        />
      }
    >
      <Legend series={COMMENTS} />
      <TimeChart
        label="Todo comments over time, by you and by agents"
        buckets={buckets}
        bucket={frame.bucket}
        series={COMMENTS}
        valueOf={(index, key) => buckets[index]?.comments[key as keyof UsageBucket["comments"]] ?? 0}
        format={formatExact}
        unit="comments"
        withTotal
      />
      <Meanings testId="comments-meanings" items={[]} note="Comments on Todos, apart from the chat. Only the employee and department filters apply to them; system comments are left out." />
    </ChartCard>
  )
}

function ProblemsCard({ frame }: { frame: Frame }) {
  const buckets = frame.data?.buckets ?? []
  const since = frame.data?.messageKindsSince
  return (
    <ChartCard
      testId="chart-problems"
      title="Problems over time"
      subtitle={`What went wrong, per ${frame.bucket}`}
      status={statusOf(frame, (data) => PROBLEMS.every((item) => data.totals.problems[item.key as keyof typeof data.totals.problems] === 0))}
      stale={frame.stale}
      emptyText="Nothing went wrong in this range."
      table={
        <PeriodTable
          frame={frame}
          caption="Problems over time"
          head={PROBLEMS.map((item) => item.label)}
          cells={(index) => PROBLEMS.map((item) => formatExact(buckets[index]!.problems[item.key as keyof UsageBucket["problems"]]))}
        />
      }
    >
      <Legend series={PROBLEMS} />
      <TimeChart
        label="Problems over time, by kind"
        buckets={buckets}
        bucket={frame.bucket}
        series={PROBLEMS}
        valueOf={(index, key) => buckets[index]?.problems[key as keyof UsageBucket["problems"]] ?? 0}
        format={formatExact}
        unit="problems"
        withTotal
      />
      <Meanings testId="problems-meanings" items={PROBLEM_MEANINGS} note={`${recordedFrom(since, "Problems")} Only counts are kept, never the message or the error text.`} />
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
      <div className="grid grid-cols-1 gap-[var(--space-3)] @min-[680px]/usage:grid-cols-2">
        <CommentsCard frame={frame} />
        <ProblemsCard frame={frame} />
      </div>
    </div>
  )
}
