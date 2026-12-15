import { useState } from "react"
import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { Info } from "@/components/ui/icon"
import { BUCKET_COLUMN, kindValues, periodOf, statusOf, visibleKinds, type Frame } from "./chart-frame"
import { ChartCard, ChartTable, KIND_META, KindLegend, type Series } from "./chart-parts"
import { formatCost, formatExact, formatPercent } from "./format"
import { RankedBars, type RankedRow } from "./ranked-bars"
import { TimeChart } from "./time-chart"
import { TOKEN_KINDS, type TokenKind } from "./usage-view"

type Namer = (kind: "engine" | "groupModel", value: string) => string
type Group = UsageAnalytics["byEngine"][number]

/** Largest first by what is drawn: a kind switched off in the legend is not counted in the ranking either. */
function rankedRows(groups: Group[], shown: Series[], nameOf: Namer, kind: "engine" | "groupModel"): RankedRow[] {
  const visible = (group: Group) => shownTotal(group.tokens, shown)
  return [...groups].sort((a, b) => visible(b) - visible(a)).map((group) => ({ key: group.key, label: nameOf(kind, group.key), values: kindValues(group.tokens) }))
}

/** What the legend leaves on the charts: the tokens of the kinds still shown. */
function shownTotal(tokens: Record<TokenKind, number>, shown: Series[]): number {
  return shown.reduce((sum, item) => sum + tokens[item.key as TokenKind], 0)
}

/** Why a token chart has nothing to draw: the legend has every kind off, the kinds left on have none, or nothing was recorded. */
function emptyText(shown: Series[], data: UsageAnalytics | undefined): string {
  if (shown.length === 0) return "Every token kind is switched off. Turn one back on in the legend."
  if (data && data.totals.tokens.total > 0) return "None of the kinds shown were recorded in this range. Turn another on in the legend."
  return "No tokens recorded in this range."
}

function GroupTable({ groups, nameOf, kind, heading }: { groups: Group[]; nameOf: Namer; kind: "engine" | "groupModel"; heading: string }) {
  return (
    <ChartTable
      caption={`Tokens by ${heading.toLowerCase()}`}
      head={[heading, "Input", "Output", "Cache read", "Cache write", "Total", "Cost", "Turns"]}
      rows={groups.map((group) => [
        nameOf(kind, group.key),
        ...TOKEN_KINDS.map((tokenKind) => formatExact(group.tokens[tokenKind])),
        formatExact(group.tokens.total),
        formatCost(group.cost),
        formatExact(group.turns),
      ])}
    />
  )
}

function TokensOverTime({ frame, shown }: { frame: Frame; shown: Series[] }) {
  const { data } = frame
  const buckets = data?.buckets ?? []
  const period = periodOf(frame)
  const table = (
    <ChartTable
      caption="Tokens over time"
      head={[BUCKET_COLUMN[frame.bucket], "Input", "Output", "Cache read", "Cache write", "Total"]}
      rows={buckets.map((entry) => [period(entry), ...TOKEN_KINDS.map((kind) => formatExact(entry.tokens[kind])), formatExact(entry.tokens.total)])}
    />
  )
  return (
    <ChartCard
      testId="chart-tokens"
      title="Tokens over time"
      subtitle={`Stacked by kind, per ${frame.bucket}`}
      status={statusOf(frame, (answer) => shownTotal(answer.totals.tokens, shown) === 0)}
      stale={frame.stale}
      emptyText={emptyText(shown, frame.data)}
      table={table}
    >
      <TimeChart
        label="Tokens over time, stacked by kind"
        buckets={buckets}
        bucket={frame.bucket}
        series={shown}
        valueOf={(index, key) => buckets[index]?.tokens[key as TokenKind] ?? 0}
        format={formatExact}
        unit="tokens"
        withTotal
      />
    </ChartCard>
  )
}

function GroupCard({ frame, shown, nameOf, kind, title, testId }: { frame: Frame; shown: Series[]; nameOf: Namer; kind: "engine" | "groupModel"; title: string; testId: string }) {
  const [expanded, setExpanded] = useState(false)
  const groups = (kind === "engine" ? frame.data?.byEngine : frame.data?.byModel) ?? []
  return (
    <ChartCard
      testId={testId}
      title={title}
      subtitle="Largest first, stacked by kind"
      status={statusOf(frame, () => groups.every((group) => shownTotal(group.tokens, shown) === 0))}
      stale={frame.stale}
      emptyText={emptyText(shown, frame.data)}
      table={<GroupTable groups={groups} nameOf={nameOf} kind={kind} heading={title.replace("Tokens by ", "").replace(/^./, (c) => c.toUpperCase())} />}
    >
      <RankedBars label={title} rows={rankedRows(groups, shown, nameOf, kind)} series={shown} format={formatExact} unit="tokens" expanded={expanded} onExpand={() => setExpanded(true)} />
    </ChartCard>
  )
}

/** Cache reads are usually most of a Claude day's tokens, so the other kinds are slivers beside them. Say so, and where the fix is. */
function CacheHint({ data, hide }: { data: UsageAnalytics | undefined; hide: readonly TokenKind[] }) {
  const total = data?.totals.tokens.total ?? 0
  const share = total > 0 && data ? data.totals.tokens.cacheRead / total : 0
  if (share < 0.8 || hide.includes("cacheRead")) return null
  return (
    <p data-testid="cache-dominates" className="flex items-start gap-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
      {KIND_META.cacheRead.label} is {formatPercent(share)} of the tokens in this range, so the other kinds are thin slivers. Turn it off in the legend to compare them.
    </p>
  )
}

/** The three charts the legend governs, under the legend. */
export function TokensGroup({ frame, hide, onToggle, nameOf }: { frame: Frame; hide: readonly TokenKind[]; onToggle: (kind: TokenKind) => void; nameOf: Namer }) {
  const shown = visibleKinds(hide)
  return (
    <div className="flex flex-col gap-[var(--space-3)]">
      <div className="flex flex-wrap items-center justify-between gap-x-[var(--space-4)] gap-y-1">
        <h3 className="text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Tokens</h3>
        <KindLegend hide={hide} onToggle={onToggle} />
      </div>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Turning a kind off leaves it out of all three charts below. The totals above always count every kind.</p>
      <CacheHint data={frame.data} hide={hide} />
      <TokensOverTime frame={frame} shown={shown} />
      <div className="grid grid-cols-1 gap-[var(--space-3)] xl:grid-cols-2">
        <GroupCard frame={frame} shown={shown} nameOf={nameOf} kind="engine" title="Tokens by engine" testId="chart-engines" />
        <GroupCard frame={frame} shown={shown} nameOf={nameOf} kind="groupModel" title="Tokens by model" testId="chart-models" />
      </div>
    </div>
  )
}
