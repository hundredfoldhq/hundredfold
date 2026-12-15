import { useState } from "react"
import type { UsageAnalytics } from "@hundredfold/usage-analytics-wire"
import { Info } from "@/components/ui/icon"
import { OptionPills } from "@/components/ui/option-pills"
import { AccountsCard } from "./accounts-chart"
import { BUCKET_COLUMN, kindValues, periodOf, statusOf, visibleKinds, type Frame } from "./chart-frame"
import { ChartCard, ChartTable, KIND_META, KindLegend, type Series } from "./chart-parts"
import { formatCost, formatExact, formatPercent } from "./format"
import { RankedBars, type RankedRow } from "./ranked-bars"
import { splitChart } from "./split-series"
import { TimeChart } from "./time-chart"
import { TOKEN_KINDS, type TokenKind, type UsageSplit } from "./usage-view"

type Namer = (kind: "engine" | "model", value: string) => string

const SPLIT_OPTIONS: { value: UsageSplit; label: string }[] = [
  { value: "kind", label: "Kind" },
  { value: "engine", label: "Engine" },
  { value: "account", label: "Account" },
  { value: "model", label: "Model" },
]
const SPLIT_WORD: Record<UsageSplit, string> = { kind: "kind", engine: "engine", account: "account", model: "model" }
type Group = UsageAnalytics["byEngine"][number]

/** Largest first by what is drawn: a kind switched off in the legend is not counted in the ranking either. */
function rankedRows(groups: Group[], shown: Series[], nameOf: Namer, kind: "engine" | "model"): RankedRow[] {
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

function GroupTable({ groups, nameOf, kind, heading }: { groups: Group[]; nameOf: Namer; kind: "engine" | "model"; heading: string }) {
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

/** Which series the chart wears, one line each, so the colours are never the only way to tell them apart. */
function SeriesLegend({ series }: { series: Series[] }) {
  return (
    <ul aria-label="Series in the chart" data-testid="series-legend" className="mb-[var(--space-3)] flex flex-wrap gap-x-[var(--space-4)] gap-y-1.5">
      {series.map((item) => (
        <li key={item.key} data-series-key={item.key} className="flex min-w-0 max-w-full items-start gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
          <span aria-hidden className="mt-[3px] inline-block size-3 shrink-0 rounded-[3px]" style={{ background: item.color }} />
          <span className="min-w-0 break-words">{item.label}</span>
        </li>
      ))}
    </ul>
  )
}

/** What Tokens over time draws: by kind, the legend's kinds; split, the ranking's series and "Other". */
function overTimeOf(data: UsageAnalytics | undefined, split: UsageSplit, shown: Series[], nameOf: Namer) {
  const chart = data && split !== "kind" ? splitChart(data, split, shown.map((item) => item.key as TokenKind), nameOf) : null
  const buckets = data?.buckets ?? []
  return {
    chart,
    series: chart?.series ?? shown,
    valueOf: chart?.valueOf ?? ((index: number, key: string) => buckets[index]?.tokens[key as TokenKind] ?? 0),
  }
}

function OverTimeTable({ frame, chart, series, valueOf }: { frame: Frame; chart: ReturnType<typeof overTimeOf>["chart"]; series: Series[]; valueOf: (index: number, key: string) => number }) {
  const buckets = frame.data?.buckets ?? []
  const period = periodOf(frame)
  const head = chart ? [...series.map((item) => item.label), "Total"] : ["Input", "Output", "Cache read", "Cache write", "Total"]
  const cells = (index: number) =>
    chart
      ? [...series.map((item) => formatExact(valueOf(index, item.key))), formatExact(chart.totalOf(index))]
      : [...TOKEN_KINDS.map((kind) => formatExact(buckets[index]!.tokens[kind])), formatExact(buckets[index]!.tokens.total)]
  return <ChartTable caption="Tokens over time" head={[BUCKET_COLUMN[frame.bucket], ...head]} rows={buckets.map((entry, index) => [period(entry), ...cells(index)])} />
}

function TokensOverTime({ frame, shown, split, onSplit, nameOf }: { frame: Frame; shown: Series[]; split: UsageSplit; onSplit: (split: UsageSplit) => void; nameOf: Namer }) {
  const { chart, series, valueOf } = overTimeOf(frame.data, split, shown, nameOf)
  return (
    <ChartCard
      testId="chart-tokens"
      title="Tokens over time"
      subtitle={`Stacked by ${SPLIT_WORD[split]}, per ${frame.bucket}`}
      status={statusOf(frame, (answer) => shownTotal(answer.totals.tokens, shown) === 0)}
      stale={frame.stale}
      emptyText={emptyText(shown, frame.data)}
      table={<OverTimeTable frame={frame} chart={chart} series={series} valueOf={valueOf} />}
      controls={<OptionPills touch label="Split tokens over time by" options={SPLIT_OPTIONS} selected={split} onSelect={(value) => onSplit(value as UsageSplit)} />}
    >
      {chart ? <SeriesLegend series={series} /> : null}
      <TimeChart
        label={`Tokens over time, stacked by ${SPLIT_WORD[split]}`}
        buckets={frame.data?.buckets ?? []}
        bucket={frame.bucket}
        series={series}
        valueOf={valueOf}
        format={formatExact}
        unit="tokens"
        withTotal
      />
    </ChartCard>
  )
}

function GroupCard({ frame, shown, nameOf, kind, title, testId }: { frame: Frame; shown: Series[]; nameOf: Namer; kind: "engine" | "model"; title: string; testId: string }) {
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
export function TokensGroup({ frame, hide, onToggle, split, onSplit, nameOf }: { frame: Frame; hide: readonly TokenKind[]; onToggle: (kind: TokenKind) => void; split: UsageSplit; onSplit: (split: UsageSplit) => void; nameOf: Namer }) {
  const shown = visibleKinds(hide)
  return (
    <div className="flex flex-col gap-[var(--space-3)]">
      <div className="flex flex-wrap items-center justify-between gap-x-[var(--space-4)] gap-y-1">
        <h3 className="text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Tokens</h3>
        <KindLegend hide={hide} onToggle={onToggle} />
      </div>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Turning a kind off leaves it out of every chart below. The totals above always count every kind.</p>
      <CacheHint data={frame.data} hide={hide} />
      <TokensOverTime frame={frame} shown={shown} split={split} onSplit={onSplit} nameOf={nameOf} />
      <div className="grid grid-cols-1 gap-[var(--space-3)] @min-[680px]/usage:grid-cols-2">
        <GroupCard frame={frame} shown={shown} nameOf={nameOf} kind="engine" title="Tokens by engine" testId="chart-engines" />
        <GroupCard frame={frame} shown={shown} nameOf={nameOf} kind="model" title="Tokens by model" testId="chart-models" />
      </div>
      <AccountsCard frame={frame} shown={shown} nameOf={nameOf} />
    </div>
  )
}
