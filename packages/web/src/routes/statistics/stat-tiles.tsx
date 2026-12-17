import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { formatCost, formatCount, formatDuration, formatExact, formatKind, cacheWriteNotReported, NOT_REPORTED } from "./format"

function Tile({ label, value, testId, wide = false, children }: { label: string; value: string; testId: string; wide?: boolean; children?: React.ReactNode }) {
  return (
    <div
      data-testid={testId}
      className={cn("min-w-0 rounded-[var(--radius-lg)] border border-[var(--separator)] bg-[var(--bg-secondary)] p-[var(--space-4)]", wide && "col-span-full")}
    >
      <dt className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{label}</dt>
      <dd className="mt-1">
        <span className="block whitespace-nowrap text-[length:var(--text-title2)] font-[var(--weight-semibold)] leading-tight text-[var(--text-primary)]">{value}</span>
        {children}
      </dd>
    </div>
  )
}

/** A tile's figures by name, small, under the headline. */
function Breakdown({ rows, wide = false }: { rows: [string, number][]; wide?: boolean }) {
  return (
    <span className={cn("mt-2 grid grid-cols-1 gap-y-0.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]", wide && "@min-[480px]/usage:grid-cols-2 @min-[480px]/usage:gap-x-[var(--space-3)]")}>
      {rows.map(([name, value]) => (
        <span key={name} className="flex justify-between gap-2" title={`${formatExact(value)} ${name.toLowerCase()}`}>
          <span>{name}</span>
          <span className="text-[var(--text-primary)]">{formatCount(value)}</span>
        </span>
      ))}
    </span>
  )
}

/** The comment, problem and message tiles: what moved between people and agents, and what went wrong. */
function ActivityTiles({ totals }: { totals: UsageAnalytics["totals"] }) {
  const { messageKinds, problems } = totals
  const messageRows: [string, number][] = [
    ["You to agents", messageKinds.operatorToAgent],
    ["Agents to you", messageKinds.agentToOperator],
    ["Agent to agent", messageKinds.agentToAgent],
    ["System to agents", messageKinds.systemToAgent],
    ["Kind not recorded", messageKinds.unrecorded],
  ]
  const messageTotal = messageRows.reduce((sum, [, value]) => sum + value, 0)
  const problemTotal = problems.notDelivered + problems.turnError + problems.limitStop
  return (
    <>
      <Tile label="Todo comments" value={formatCount(totals.comments.byOperator + totals.comments.byAgents)} testId="tile-comments">
        <Breakdown rows={[["By you", totals.comments.byOperator], ["By agents", totals.comments.byAgents]]} />
      </Tile>
      <Tile label="Problems" value={formatCount(problemTotal)} testId="tile-problems">
        <Breakdown rows={[["Not delivered", totals.problems.notDelivered], ["Turn errors", totals.problems.turnError], ["Limit stops", totals.problems.limitStop]]} />
      </Tile>
      <Tile label="Messages" value={formatCount(messageTotal)} testId="tile-messages" wide>
        <Breakdown rows={messageRows} wide />
      </Tile>
    </>
  )
}

/**
 * The headline figures. They are the whole range's totals and are not touched by the legend (which only decides what
 * the token charts draw): a total that moved when a kind was hidden would disagree with the table beside it.
 */
export function StatTiles({ totals, loading, stale }: { totals: UsageAnalytics["totals"] | undefined; loading: boolean; stale: boolean }) {
  if (!totals) {
    if (!loading) return null
    return (
      <div data-testid="stat-tiles-loading" role="status" aria-label="Loading totals" className="grid gap-[var(--space-3)] [grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr))]">
        {Array.from({ length: 7 }, (_, index) => (
          <Skeleton key={index} height={88} className={cn("rounded-[var(--radius-lg)]", (index === 0 || index === 6) && "col-span-full")} />
        ))}
      </div>
    )
  }
  const { tokens } = totals
  const kinds: [string, string, string][] = [
    ["Input", formatCount(tokens.input), formatExact(tokens.input)],
    ["Output", formatCount(tokens.output), formatExact(tokens.output)],
    ["Cache read", formatCount(tokens.cacheRead), formatExact(tokens.cacheRead)],
    ["Cache write", cacheWriteNotReported(tokens.cacheRead, tokens.cacheWrite) ? NOT_REPORTED : formatCount(tokens.cacheWrite), formatKind(tokens, "cacheWrite")],
  ]
  return (
    <dl
      data-testid="stat-tiles"
      aria-busy={stale}
      className={cn("grid gap-[var(--space-3)] [grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr))] transition-opacity duration-150 motion-reduce:transition-none", stale && "opacity-55")}
    >
      <Tile label="Total tokens" value={formatCount(tokens.total)} testId="tile-tokens" wide>
        <span className="mt-2 grid grid-cols-2 gap-x-[var(--space-3)] gap-y-0.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">
          {kinds.map(([name, shown, exact]) => (
            <span key={name} className="flex justify-between gap-2" title={exact === NOT_REPORTED ? `${name} not reported by the provider` : `${exact} ${name.toLowerCase()} tokens`}>
              <span>{name}</span>
              <span className="text-[var(--text-primary)]">{shown}</span>
            </span>
          ))}
        </span>
      </Tile>
      <Tile label="Cost" value={formatCost(totals.cost)} testId="tile-cost" />
      <Tile label="Sessions" value={formatCount(totals.sessions)} testId="tile-sessions" />
      <Tile label="Active time" value={formatDuration(totals.activeMs)} testId="tile-active" />
      <ActivityTiles totals={totals} />
    </dl>
  )
}
