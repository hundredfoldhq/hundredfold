import { useRef, type PointerEvent, type RefObject } from "react"
import type { UsageBucket, UsageBucketSize } from "@hundredfold/usage-analytics-wire"
import { cn } from "@/lib/utils"
import { CHART_SURFACE, ChartTooltip, PLOT_HEIGHT, segmentExtents, tooltipPosition, useActiveMark, type Series } from "./chart-parts"
import { bucketLabel, bucketTick, formatFigure, formatTick, niceScale } from "./format"

/** Beyond this many buckets the 2px gap between columns would take more than the columns themselves. */
const GAP_BELOW = 120

type Slot = Pick<UsageBucket, "start" | "end">
type Axis = { divisor: number; format: (scaled: number) => string }
type Marks = ReturnType<typeof useActiveMark>

interface ChartProps {
  label: string
  buckets: Slot[]
  bucket: UsageBucketSize
  /** The series drawn, bottom first. A series left out is not in the scale either. */
  series: Series[]
  valueOf: (bucketIndex: number, key: string) => number
  format: (value: number) => string
  /** What a figure counts, for a bucket's accessible name ("tokens"). */
  unit: string
  /** For a figure the axis would count in awkward steps (milliseconds): the step it is scaled by, and how a tick reads. */
  axis?: Axis
  withTotal?: boolean
}

/** Where the axis puts its labels: the first, the last and a few between. */
function tickIndexes(count: number, labels: number): number[] {
  if (count <= labels) return Array.from({ length: count }, (_, index) => index)
  return Array.from({ length: labels }, (_, k) => Math.round((k * (count - 1)) / (labels - 1)))
}

const UNIT_WORD: Record<UsageBucketSize, string> = { day: "days", week: "weeks", month: "months" }

/** The scale a chart's columns are drawn on, from the tallest stack. */
function scaleOf(totals: number[], axis: Axis | undefined) {
  const divisor = axis?.divisor ?? 1
  const scale = niceScale(Math.max(0, ...totals) / divisor, axis === undefined)
  return { ceiling: scale.ceiling * divisor, ticks: scale.ticks.map((tick) => tick * divisor), text: (tick: number) => (axis ? axis.format(tick / divisor) : formatTick(tick)) }
}

function YAxis({ ticks, ceiling, text }: { ticks: number[]; ceiling: number; text: (tick: number) => string }) {
  return (
    <div aria-hidden className="relative w-11 shrink-0 text-right text-[length:var(--text-caption2)] text-[var(--text-tertiary)] [font-variant-numeric:tabular-nums]" style={{ height: PLOT_HEIGHT }}>
      {ticks.map((tick) => (
        <span key={tick} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${(tick / ceiling) * 100}%` }}>
          {text(tick)}
        </span>
      ))}
    </div>
  )
}

function Gridlines({ ticks, ceiling }: { ticks: number[]; ceiling: number }) {
  return (
    <>
      {ticks.map((tick) => (
        <div key={tick} aria-hidden className={cn("absolute inset-x-0 h-px", tick === 0 ? "bg-[var(--border)]" : "bg-[var(--separator)]")} style={{ bottom: `${(tick / ceiling) * 100}%` }} />
      ))}
    </>
  )
}

function XAxis({ buckets, bucket }: { buckets: Slot[]; bucket: UsageBucketSize }) {
  const count = buckets.length
  const acrossYears = count > 0 && buckets[0]!.start.slice(0, 4) !== buckets[count - 1]!.start.slice(0, 4)
  const labelled = tickIndexes(count, acrossYears ? 3 : 4)
  const last = labelled.length - 1
  return (
    <div aria-hidden className="relative mt-1 h-4 text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">
      {labelled.map((index, at) => (
        <span
          key={index}
          className={cn("absolute whitespace-nowrap", at > 0 && at < last && "-translate-x-1/2", at === last && at > 0 && "-translate-x-full")}
          style={{ left: at === 0 ? 0 : at === last ? "100%" : `${((index + 0.5) / count) * 100}%` }}
        >
          {bucketTick(buckets[index]!.start, bucket, acrossYears)}
        </span>
      ))}
    </div>
  )
}

/** One bucket's stack of segments, bottom first, the topmost rounded. */
function Stack({ series, values, ceiling }: { series: Series[]; values: number[]; ceiling: number }) {
  const segments = segmentExtents(values, ceiling, PLOT_HEIGHT)
  const top = segments.reduce((found, segment, at) => (segment.size > 0 ? at : found), -1)
  return (
    <div className="flex w-full max-w-[24px] flex-col-reverse" aria-hidden>
      {series.map((item, at) => {
        const segment = segments[at]!
        if (segment.size === 0) return null
        const radius = at === top ? Math.min(4, segment.size) : 0
        return (
          <div
            key={item.key}
            data-series={item.key}
            className="w-full shrink-0"
            style={{
              height: segment.size,
              background: item.color,
              boxShadow: segment.gap ? `inset 0 -2px 0 0 ${CHART_SURFACE}` : undefined,
              borderTopLeftRadius: radius,
              borderTopRightRadius: radius,
            }}
          />
        )
      })}
    </div>
  )
}

function Column({ props, marks, index, ceiling, active, dense, name }: { props: ChartProps; marks: Marks; index: number; ceiling: number; active: boolean; dense: boolean; name: string }) {
  const { buckets, series, valueOf } = props
  return (
    <div
      role="img"
      aria-label={name}
      data-bucket={buckets[index]!.start}
      {...marks.markProps(index)}
      className={cn("focus-outline relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-[2px] outline-none", !dense && "px-px", active && "bg-[var(--fill-tertiary)]")}
    >
      <Stack series={series} values={series.map((item) => valueOf(index, item.key))} ceiling={ceiling} />
    </div>
  )
}

/** A series' figure in a bucket: "n/a" for a cache write its provider never reported. */
function figureAt({ format, valueOf }: ChartProps, index: number, key: string): string {
  return formatFigure(format, key, (kind) => valueOf(index, kind))
}

function bucketName(props: ChartProps, total: number, index: number): string {
  const { buckets, bucket, series, format, unit, withTotal } = props
  const parts = series.map((item) => `${item.label} ${figureAt(props, index, item.key)}`)
  const all = withTotal ? `, ${format(total)} in all` : ""
  return `${bucketLabel(buckets[index]!.start, buckets[index]!.end, bucket)}: ${parts.join(", ")}${all} ${unit}`.trim()
}

function BucketTooltip({ props, index, total }: { props: ChartProps; index: number; total: number }) {
  const { buckets, bucket, series, format, withTotal } = props
  const rows = [...series].reverse().map((item) => ({ label: item.label, value: figureAt(props, index, item.key), color: item.color }))
  return (
    <ChartTooltip
      title={bucketLabel(buckets[index]!.start, buckets[index]!.end, bucket)}
      style={tooltipPosition((index + 0.5) / buckets.length)}
      rows={withTotal ? [{ label: "In all", value: format(total), plain: true }, ...rows] : rows}
    />
  )
}

/** The bucket under a pointer, from how far along the plot it is. */
function indexAt(event: PointerEvent<HTMLElement>, plot: RefObject<HTMLDivElement | null>, count: number): number | null {
  const box = plot.current?.getBoundingClientRect()
  if (!box || box.width === 0) return null
  return Math.max(0, Math.min(count - 1, Math.floor(((event.clientX - box.left) / box.width) * count)))
}

/**
 * A column per bucket, the series stacked in order from the baseline. One mark per bucket is also the hit target (the
 * whole slot, full height), the keyboard stop and the thing with an accessible name; the figures it says are the
 * tooltip's and the table's.
 */
export function TimeChart(props: ChartProps) {
  const { label, buckets, bucket, series, valueOf, axis } = props
  const plot = useRef<HTMLDivElement>(null)
  const count = buckets.length
  const marks = useActiveMark(count, "horizontal", plot)
  const totals = buckets.map((_, index) => series.reduce((sum, item) => sum + valueOf(index, item.key), 0))
  const { ceiling, ticks, text } = scaleOf(totals, axis)
  const active = marks.active
  return (
    <div className="flex gap-2" data-testid="time-chart">
      <YAxis ticks={ticks} ceiling={ceiling} text={text} />
      <div className="min-w-0 flex-1">
        <div
          ref={plot}
          role="group"
          aria-label={`${label}. Arrow keys move between ${UNIT_WORD[bucket]}.`}
          className="relative touch-pan-y"
          style={{ height: PLOT_HEIGHT }}
          onPointerMove={(event) => marks.point(indexAt(event, plot, count), event.pointerType)}
          onPointerDown={(event) => marks.point(indexAt(event, plot, count), event.pointerType)}
          onPointerLeave={(event) => marks.leave(event.pointerType)}
        >
          <Gridlines ticks={ticks} ceiling={ceiling} />
          <div className="absolute inset-0 flex items-end">
            {buckets.map((entry, index) => (
              <Column key={entry.start} props={props} marks={marks} index={index} ceiling={ceiling} active={active === index} dense={count > GAP_BELOW} name={bucketName(props, totals[index]!, index)} />
            ))}
          </div>
          {active !== null ? <BucketTooltip props={props} index={active} total={totals[active]!} /> : null}
        </div>
        <XAxis buckets={buckets} bucket={bucket} />
      </div>
    </div>
  )
}
