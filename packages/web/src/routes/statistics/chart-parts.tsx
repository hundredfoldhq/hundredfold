import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react"
import { AlertTriangle, Eye, EyeOff } from "@/components/ui/icon"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { TOKEN_KINDS, type TokenKind } from "./usage-view"

/** What a token kind is called and which chart colour it wears (`--viz-*` in globals.css), in stacking order. */
export const KIND_META: Record<TokenKind, { label: string; color: string; hint: string }> = {
  input: { label: "Input", color: "var(--viz-input)", hint: "Fresh input tokens, neither read from nor written to a cache" },
  output: { label: "Output", color: "var(--viz-output)", hint: "Tokens the model wrote" },
  cacheRead: { label: "Cache read", color: "var(--viz-cache-read)", hint: "Input served from the prompt cache" },
  cacheWrite: { label: "Cache write", color: "var(--viz-cache-write)", hint: "Input written to the prompt cache" },
}

export interface Series {
  key: string
  label: string
  color: string
}

export const KIND_SERIES: Series[] = TOKEN_KINDS.map((kind) => ({ key: kind, label: KIND_META[kind].label, color: KIND_META[kind].color }))

/** The plot's height in px. Segment heights are computed from it, so a stack needs no measuring. */
export const PLOT_HEIGHT = 176

/** The surface a chart is drawn on, which the 2px gaps between segments are painted in. */
export const CHART_SURFACE = "var(--bg-secondary)"

/**
 * The px extent of each visible segment of one stack, bottom first. A nonzero value is never thinner than 1px, so a
 * sliver of input beside a mountain of cache reads is still there to hover; the tooltip and table carry the value.
 * `gap` is whether the 2px surface gap may be cut into a segment (not where that would leave nothing of it).
 */
export function segmentExtents(values: number[], ceiling: number, extent: number): { size: number; gap: boolean }[] {
  let below = false
  return values.map((value) => {
    if (!(value > 0)) return { size: 0, gap: false }
    const size = Math.max(1, (value / ceiling) * extent)
    const gap = below && size >= 5
    below = true
    return { size, gap }
  })
}

// -- the card ---------------------------------------------------------------------------------------------------------

export type ChartStatus = "loading" | "error" | "empty" | "ready"

/** What a card holds in place of its chart while there is none to draw. */
function Placeholder({ status, title, testId, emptyText }: { status: ChartStatus; title: string; testId: string; emptyText: string }) {
  if (status === "loading") {
    return (
      <div data-testid={`${testId}-loading`} role="status" aria-label={`Loading ${title}`}>
        <Skeleton className="w-full" height={PLOT_HEIGHT} />
      </div>
    )
  }
  const error = status === "error"
  return (
    <p data-testid={`${testId}-${error ? "error" : "empty"}`} className="flex min-h-[72px] items-center gap-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
      {error ? <AlertTriangle size={14} aria-hidden className="shrink-0" /> : null}
      {error ? "Couldn\u2019t load this chart." : emptyText}
    </p>
  )
}

function CardHeader({ headingId, title, subtitle, toggle }: { headingId: string; title: string; subtitle?: string; toggle: ReactNode }) {
  return (
    <header className="mb-[var(--space-3)] flex flex-wrap items-start justify-between gap-x-[var(--space-3)] gap-y-1">
      <div className="min-w-0">
        <h3 id={headingId} className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
          {title}
        </h3>
        {subtitle ? <p className="mt-0.5 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{subtitle}</p> : null}
      </div>
      {toggle}
    </header>
  )
}

function TableToggle({ open, controls, onToggle }: { open: boolean; controls: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="focus-outline -my-2 min-h-11 shrink-0 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-tertiary)]"
    >
      {open ? "Hide table" : "Show as table"}
    </button>
  )
}

/**
 * One chart's frame: its name, a way to its table, and its own loading, error and empty state. `stale` holds the
 * previous figures at reduced opacity while a new answer loads, with no layout change.
 */
export function ChartCard({ title, subtitle, status, stale = false, emptyText, testId, table, controls, children }: {
  title: string
  subtitle?: string
  status: ChartStatus
  stale?: boolean
  emptyText: string
  testId: string
  /** The table alternative; absent while there is nothing to tabulate. */
  table?: ReactNode
  /** Choices that change what the chart draws, under its name; shown with the chart, not in place of it. */
  controls?: ReactNode
  children: ReactNode
}) {
  const [tableOpen, setTableOpen] = useState(false)
  const headingId = useId()
  const tableId = useId()
  const ready = status === "ready"
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      data-status={status}
      data-stale={stale ? "true" : undefined}
      className="min-w-0 rounded-[var(--radius-lg)] border border-[var(--separator)] bg-[var(--bg-secondary)] p-[var(--space-4)]"
    >
      <CardHeader
        headingId={headingId}
        title={title}
        subtitle={subtitle}
        toggle={ready && table !== undefined ? <TableToggle open={tableOpen} controls={tableId} onToggle={() => setTableOpen((open) => !open)} /> : null}
      />
      {ready ? (
        <div aria-busy={stale} className={cn("transition-opacity duration-150 motion-reduce:transition-none", stale && "opacity-55")}>
          {controls ? <div className="mb-[var(--space-3)]">{controls}</div> : null}
          {children}
          <div id={tableId} hidden={!tableOpen} className="mt-[var(--space-3)]">
            {tableOpen ? table : null}
          </div>
        </div>
      ) : (
        <Placeholder status={status} title={title} testId={testId} emptyText={emptyText} />
      )}
    </section>
  )
}

// -- the table alternative --------------------------------------------------------------------------------------------

/** The figures a chart draws, as a table: the first column names the row. Capped in height, and a scroll stop of its own. */
export function ChartTable({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <div
      role="region"
      aria-label={`${caption}, table`}
      tabIndex={0}
      className="focus-outline max-h-72 overflow-auto rounded-[var(--radius-md)] border border-[var(--separator)]"
    >
      <table className="w-full border-collapse text-left text-[length:var(--text-caption1)] [font-variant-numeric:tabular-nums]">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-[var(--bg-secondary)]">
          <tr>
            {head.map((name, column) => (
              <th key={name} scope="col" className={cn("px-3 py-2 font-[var(--weight-semibold)] text-[var(--text-secondary)]", column > 0 && "text-right")}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at} className="border-t border-[var(--separator)]">
              {row.map((cell, column) =>
                column === 0 ? (
                  <th key={column} scope="row" className="px-3 py-1.5 font-[var(--weight-regular)] text-[var(--text-primary)]">
                    {cell}
                  </th>
                ) : (
                  <td key={column} className="px-3 py-1.5 text-right text-[var(--text-primary)]">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// -- tooltip ----------------------------------------------------------------------------------------------------------

export interface TooltipRow {
  label: string
  value: string
  color?: string
  /** A total or a note: drawn without a key. */
  plain?: boolean
}

/**
 * What the pointer or keyboard is on. It repeats what the mark's accessible name says, so it is hidden from assistive
 * technology. Values lead and names follow; each series is keyed by a short stroke of its colour, never coloured text.
 */
export function ChartTooltip({ title, rows, style }: { title: string; rows: TooltipRow[]; style: React.CSSProperties }) {
  return (
    <div
      aria-hidden
      data-testid="chart-tooltip"
      style={style}
      className="pointer-events-none absolute z-20 w-max max-w-[min(260px,100%)] rounded-[var(--radius-md)] border border-[var(--separator)] bg-[var(--material-thick-opaque)] px-3 py-2 text-[length:var(--text-caption1)] shadow-[var(--shadow-overlay)]"
    >
      <p className="mb-1 font-[var(--weight-medium)] text-[var(--text-secondary)]">{title}</p>
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-2">
            {row.plain || !row.color ? (
              <span aria-hidden className="inline-block w-3 shrink-0" />
            ) : (
              <span aria-hidden className="inline-block h-[3px] w-3 shrink-0 rounded-full" style={{ background: row.color }} />
            )}
            <span className="font-[var(--weight-semibold)] text-[var(--text-primary)] [font-variant-numeric:tabular-nums]">{row.value}</span>
            <span className="min-w-0 break-words text-[var(--text-secondary)]">{row.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Where a tooltip goes over a plot for the mark at `fraction` (0 to 1) along it: as far along itself as the mark is along
 * the plot, so it is over its mark and, being no wider than the plot, never past either edge.
 */
export function tooltipPosition(fraction: number): React.CSSProperties {
  return { left: `${fraction * 100}%`, transform: `translateX(-${fraction * 100}%)`, bottom: "calc(100% + 6px)" }
}

// -- which mark is active ---------------------------------------------------------------------------------------------

type Axis = "horizontal" | "vertical"

/** The mark a key moves to from `index`, or null when it is not a movement. */
function keyTarget(key: string, axis: Axis, index: number, count: number): number | null {
  const [back, forward] = axis === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
  const moves: Record<string, number> = { [back]: Math.max(0, index - 1), [forward]: Math.min(count - 1, index + 1), Home: 0, End: count - 1 }
  return key in moves ? moves[key]! : null
}

/** While a touch holds a mark, a tap anywhere outside the chart puts it away. */
function useTouchDismiss(held: boolean, container: RefObject<HTMLElement | null>, release: () => void) {
  useEffect(() => {
    if (!held) return
    const away = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) release()
    }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
  }, [held, container, release])
}

/**
 * The mark a tooltip is about, and the keyboard's way between marks. The marks are one tab stop (a roving tabindex)
 * and the arrow keys move along them, so 400 buckets are not 400 stops. Whichever of the pointer and the keyboard moved
 * last says which mark it is. A mouse leaving gives it back to the focused mark; a touch keeps it until the next tap
 * elsewhere, so touch needs no hover; Escape puts it away until something moves.
 */
export function useActiveMark(count: number, axis: Axis, container: RefObject<HTMLElement | null>) {
  const marks = useRef<(HTMLElement | null)[]>([])
  const [tab, setTab] = useState(0)
  const [active, setActive] = useState<number | null>(null)
  const focused = useRef<number | null>(null)
  const touched = useRef(false)
  const clamp = (index: number | null) => (index === null || count === 0 ? null : Math.min(index, count - 1))
  const dismiss = useCallback(() => {
    focused.current = null
    setActive(null)
  }, [])
  useTouchDismiss(active !== null && touched.current, container, dismiss)

  const focusOn = (index: number) => {
    focused.current = index
    setTab(index)
    setActive(index)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.key === "Escape") return dismiss()
    const next = keyTarget(event.key, axis, index, count)
    if (next === null) return
    event.preventDefault()
    touched.current = false
    marks.current[next]?.focus()
    focusOn(next) // also when the mark had focus already, at an end or after Escape
  }

  return {
    active: clamp(active),
    point: (index: number | null, pointerType: string = "mouse") => {
      touched.current = pointerType !== "mouse"
      setActive(index)
    },
    /** A mouse leaving gives the tooltip back to the focused mark, if there is one; a touch's stays. */
    leave: (pointerType: string) => { if (pointerType === "mouse") setActive(focused.current) },
    markProps: (index: number) => ({
      ref: (node: HTMLElement | null) => { marks.current[index] = node },
      tabIndex: index === (clamp(tab) ?? 0) ? 0 : -1,
      onFocus: () => focusOn(index),
      onBlur: () => {
        focused.current = null
        setActive((current) => (current === index ? null : current))
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => onKeyDown(event, index),
    }),
  }
}

// -- the legend -------------------------------------------------------------------------------------------------------

/**
 * The four token kinds, each a switch. Turning one off takes it out of every token chart at once (it is the address's
 * `hide=`), because cache reads are usually most of the tokens and bury the rest. A hidden kind is shown by a hollow
 * swatch, a struck-through name and an eye with a line through it, not by colour alone.
 */
export function KindLegend({ hide, onToggle }: { hide: readonly TokenKind[]; onToggle: (kind: TokenKind) => void }) {
  return (
    <ul aria-label="Token kinds in the charts" data-testid="kind-legend" className="flex flex-wrap gap-x-[var(--space-2)] gap-y-1">
      {TOKEN_KINDS.map((kind) => {
        const shown = !hide.includes(kind)
        const meta = KIND_META[kind]
        return (
          <li key={kind}>
            <button
              type="button"
              aria-pressed={shown}
              title={`${meta.hint}. ${shown ? "Press to hide it in the charts." : "Press to show it in the charts."}`}
              data-kind={kind}
              onClick={() => onToggle(kind)}
              className="focus-outline inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)]"
            >
              <span
                aria-hidden
                className="inline-block size-3 shrink-0 rounded-[3px]"
                style={shown ? { background: meta.color } : { boxShadow: `inset 0 0 0 2px ${meta.color}` }}
              />
              <span className={cn(!shown && "text-[var(--text-tertiary)] line-through")}>{meta.label}</span>
              {shown ? <Eye size={14} aria-hidden className="text-[var(--text-tertiary)]" /> : <EyeOff size={14} aria-hidden className="text-[var(--text-tertiary)]" />}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
