import { useLayoutEffect, useRef, useState } from "react"
import { CHART_SURFACE, ChartTooltip, useActiveMark, type Series } from "./chart-parts"
import { formatFigure } from "./format"

export interface RankedRow {
  key: string
  label: string
  /** The kind values, by series key. */
  values: Record<string, number>
}

/** Rows shown before "Show all": a ranking is read from the top, and the table below has every row. */
const FIRST_ROWS = 8

type Marks = ReturnType<typeof useActiveMark>

export function useElementWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** One series' figure on a row: "n/a" for a cache write its provider never reported. */
export const figureOf = (format: (value: number) => string, key: string, row: RankedRow): string => formatFigure(format, key, (kind) => row.values[kind] ?? 0)
export const totalOf = (row: RankedRow, series: Series[]) => series.reduce((sum, item) => sum + (row.values[item.key] ?? 0), 0)

/** One row's bar: a segment per kind, 2px apart where there is room, the last end rounded. */
export function RowBar({ row, series, biggest, width }: { row: RankedRow; series: Series[]; biggest: number; width: number }) {
  const sizes = series.map((item) => {
    const value = row.values[item.key] ?? 0
    return value > 0 && biggest > 0 ? Math.max(1, (value / biggest) * width) : 0
  })
  const last = sizes.reduce((found, size, at) => (size > 0 ? at : found), -1)
  let below = false
  return (
    <div aria-hidden className="mt-1 flex h-3 w-full overflow-hidden rounded-r-[4px]">
      {series.map((item, at) => {
        const size = sizes[at]!
        if (size === 0) return null
        const gap = below && size >= 5
        below = true
        const radius = at === last ? 4 : 0
        return (
          <div
            key={item.key}
            data-series={item.key}
            className="h-full shrink-0"
            style={{ width: size, background: item.color, boxShadow: gap ? `inset 2px 0 0 0 ${CHART_SURFACE}` : undefined, borderTopRightRadius: radius, borderBottomRightRadius: radius }}
          />
        )
      })}
    </div>
  )
}

interface RowProps {
  row: RankedRow
  index: number
  series: Series[]
  format: (value: number) => string
  unit: string
  biggest: number
  width: number
  marks: Marks
}

function nameOfRow({ row, series, format, unit }: RowProps): string {
  return `${row.label}: ${series.map((item) => `${item.label} ${figureOf(format, item.key, row)}`).join(", ")}, ${format(totalOf(row, series))} in all ${unit}`
}

function Row(props: RowProps) {
  const { row, index, series, format, biggest, width, marks } = props
  const total = totalOf(row, series)
  return (
    <div
      role="img"
      aria-label={nameOfRow(props)}
      data-row={row.key}
      {...marks.markProps(index)}
      onPointerEnter={(event) => marks.point(index, event.pointerType)}
      onPointerLeave={(event) => marks.leave(event.pointerType)}
      onPointerDown={(event) => marks.point(index, event.pointerType)}
      className="focus-outline relative -mx-1 rounded-[var(--radius-sm)] px-1 py-0.5 outline-none"
    >
      <div className="flex items-baseline justify-between gap-3 text-[length:var(--text-footnote)]">
        <span className="min-w-0 break-words text-[var(--text-primary)]" title={row.label}>
          {row.label}
        </span>
        <span className="shrink-0 font-[var(--weight-semibold)] text-[var(--text-primary)] [font-variant-numeric:tabular-nums]">{format(total)}</span>
      </div>
      <RowBar row={row} series={series} biggest={biggest} width={width} />
      {marks.active === index ? (
        <ChartTooltip
          title={row.label}
          style={{ left: 0, top: "calc(100% - 2px)" }}
          rows={[{ label: "In all", value: format(total), plain: true }, ...[...series].reverse().map((item) => ({ label: item.label, value: figureOf(format, item.key, row), color: item.color }))]}
        />
      ) : null}
    </div>
  )
}

/**
 * Ranked horizontal bars, largest first, each stacked by the same kinds as the time chart. Ranked bars rather than
 * donuts: many models with close shares cannot be compared by angle. The name sits above its bar, so a long model
 * name wraps instead of squeezing the bar, and the figure is the one number at its end.
 */
export function RankedBars({ label, rows, series, format, unit, expanded, onExpand }: {
  label: string
  rows: RankedRow[]
  series: Series[]
  format: (value: number) => string
  unit: string
  expanded: boolean
  onExpand: () => void
}) {
  const [list, width] = useElementWidth()
  const shown = expanded ? rows : rows.slice(0, FIRST_ROWS)
  const marks = useActiveMark(shown.length, "vertical", list)
  const biggest = Math.max(0, ...shown.map((row) => totalOf(row, series)))
  return (
    <div data-testid="ranked-bars">
      <div ref={list} role="group" aria-label={`${label}. Arrow keys move between rows.`} className="flex flex-col gap-[var(--space-3)]">
        {shown.map((row, index) => (
          <Row key={row.key} row={row} index={index} series={series} format={format} unit={unit} biggest={biggest} width={width} marks={marks} />
        ))}
      </div>
      {!expanded && rows.length > FIRST_ROWS ? (
        <button
          type="button"
          onClick={onExpand}
          className="focus-outline mt-[var(--space-2)] min-h-11 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-tertiary)]"
        >
          Show all {rows.length}
        </button>
      ) : null}
    </div>
  )
}
