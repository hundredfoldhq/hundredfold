import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { ChartTooltip, tooltipPosition, type TooltipRow } from "@/routes/statistics/chart-parts"
import type { CountPoint, Grant, LoadPoint } from "@/lib/api-work-grants"
import { cn } from "@/lib/utils"
import {
  PARTS,
  STATE_LABEL,
  clockOf,
  coverage,
  cpuFigure,
  cpusOf,
  duration,
  fraction,
  momentOf,
  packBars,
  totalOf,
  type Bar,
  type Span,
  type Tick,
} from "./model"
import { STATE_LOOK, useAgentName, whoName } from "./vocab"

/**
 * The charts of one host, hand-written on one time axis: the CPU stacked four ways, the grants running and waiting,
 * and the grants themselves as bars. Each is drawn in a box 1000 wide that stretches to its pane, so nothing is
 * measured; strokes are kept at their width and every label is HTML.
 */

const WIDTH = 1000
const HATCH = "repeating-linear-gradient(45deg, transparent 0 5px, var(--separator) 5px 6px)"
const AXIS_TEXT = "text-[length:var(--text-caption2)] text-[var(--text-tertiary)] [font-variant-numeric:tabular-nums]"

const percent = (span: Span, at: number) => fraction(span, at) * 100

/** A row of a chart: its scale on the left, its plot taking the rest. */
function Row({ scale, height, children }: { scale: { at: number; label: string }[]; height: number; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <div aria-hidden className={cn("relative w-9 shrink-0 text-right", AXIS_TEXT)} style={{ height }}>
        {scale.map((mark) => (
          <span key={mark.label} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${mark.at * 100}%` }}>{mark.label}</span>
        ))}
      </div>
      <div className="relative min-w-0 flex-1" style={{ height }}>{children}</div>
    </div>
  )
}

/** The stretches with no reading. Hatched and labelled, never a line at zero. */
function Gaps({ gaps, span, label }: { gaps: Span[]; span: Span; label?: boolean }) {
  return (
    <>
      {gaps.map((gap) => {
        const left = percent(span, gap.from)
        const width = percent(span, gap.to) - left
        return (
          <div key={gap.from} data-gap aria-hidden className="absolute inset-y-0 flex items-center justify-center overflow-hidden" style={{ left: `${left}%`, width: `${width}%`, backgroundImage: HATCH }}>
            {label && width > 18 ? <span className={cn("rounded bg-surface-secondary px-1", AXIS_TEXT)}>No reading</span> : null}
          </div>
        )
      })}
    </>
  )
}

function Grid({ ticks, span, levels }: { ticks: Tick[]; span: Span; levels: number[] }) {
  return (
    <>
      {levels.map((level) => (
        <div key={level} aria-hidden className={cn("absolute inset-x-0 h-px", level === 0 ? "bg-[var(--border)]" : "bg-[var(--separator)]")} style={{ bottom: `${level * 100}%` }} />
      ))}
      {ticks.map((tick) => (
        <div key={tick.at} aria-hidden className="absolute inset-y-0 w-px bg-[var(--separator)] opacity-60" style={{ left: `${percent(span, tick.at)}%` }} />
      ))}
    </>
  )
}

/** A dashed level line: the CPUs set aside for grants, or the most grants at once. */
function Level({ at }: { at: number }) {
  return <div aria-hidden className="absolute inset-x-0 border-t border-dashed border-[var(--text-tertiary)]" style={{ bottom: `${at * 100}%` }} />
}

export function TimeAxis({ ticks, span }: { ticks: Tick[]; span: Span }) {
  return (
    <div aria-hidden className={cn("flex gap-2", AXIS_TEXT)}>
      <span className="w-9 shrink-0" />
      <div className="@container/axis relative h-4 min-w-0 flex-1">
        {ticks.map((tick, index) => {
          const at = percent(span, tick.at)
          if (at > 93) return null
          return (
            <span key={tick.at} className={cn("absolute -translate-x-1/2 whitespace-nowrap", at < 4 && "translate-x-0", index % 2 === 1 && "@max-[420px]/axis:hidden")} style={{ left: `${at}%` }}>
              {tick.label}
            </span>
          )
        })}
        <span className="absolute right-0 font-[var(--weight-semibold)] text-[var(--text-secondary)]">now</span>
      </div>
    </div>
  )
}

/** The sample a key moves to, or null for a key that moves nothing. */
function keyMove(key: string, at: number, count: number): number | null {
  const moves: Record<string, number> = { ArrowLeft: at - 1, ArrowRight: at + 1, PageUp: at - 10, PageDown: at + 10, Home: 0, End: count - 1 }
  return key in moves ? Math.min(count - 1, Math.max(0, moves[key]!)) : null
}

/** Which sample the pointer or the keyboard is on. One tab stop for the chart, arrows along it. */
function useSampleCursor(times: number[], span: Span) {
  const [active, setActive] = useState<number | null>(null)
  const count = times.length
  const at = active === null || count === 0 ? null : Math.min(active, count - 1)
  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (!box.width || !count) return
    const time = span.from + ((event.clientX - box.left) / box.width) * (span.to - span.from)
    setActive(times.reduce((best, value, index) => (Math.abs(value - time) < Math.abs(times[best]! - time) ? index : best), 0))
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") return setActive(null)
    const next = keyMove(event.key, at ?? count - 1, count)
    if (next === null || !count) return
    event.preventDefault()
    setActive(next)
  }
  return {
    at,
    props: {
      onPointerMove: point,
      onPointerDown: point,
      onPointerLeave: () => setActive(null),
      onBlur: () => setActive(null),
      onFocus: () => setActive(count ? count - 1 : null),
      onKeyDown,
    },
  }
}

const sayPoint = (point: LoadPoint) =>
  `${PARTS.map((part) => `${part.label} ${point[part.key] === null ? "not known" : cpuFigure(point[part.key]!)}`).join(", ")} CPUs`

/** The area of one part of the stack over one run of samples, as a path. */
function areaPath(run: LoadPoint[], part: number, x: (at: number) => number, y: (cpus: number) => number): string {
  const below = (point: LoadPoint) => PARTS.slice(0, part).reduce((sum, entry) => sum + (point[entry.key] ?? 0), 0)
  // A run of one sample still has a width, so it is seen.
  const spread = run.length === 1 ? [-1.5, 1.5] : [0]
  const top = run.flatMap((point) => spread.map((shift) => `${x(point.at) + shift},${y(below(point) + (point[PARTS[part]!.key] ?? 0))}`))
  const bottom = run.flatMap((point) => spread.map((shift) => `${x(point.at) + shift},${y(below(point))}`)).reverse()
  return `M${top.join(" L")} L${bottom.join(" L")}Z`
}

/** The stretches with no reading, for a reader who cannot see the hatching. */
const saidGaps = (gaps: Span[], span: Span) =>
  gaps.map((gap) => `. No reading from ${momentOf(gap.from, span.to)} to ${momentOf(gap.to, span.to)}`).join("")

/** A chart's plot as one tab stop: the pointer or the arrows pick a sample, and it is read out. */
function Plot({ label, testId, cursor, count, said, span, children }: {
  label: string
  testId: string
  cursor: ReturnType<typeof useSampleCursor>
  count: number
  said: { at: number; words: string } | null
  span: Span
  children: ReactNode
}) {
  const last = Math.max(0, count - 1)
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={cursor.at ?? last}
      aria-valuetext={said ? `${momentOf(said.at, span.to)}: ${said.words}` : "No reading in this time"}
      data-testid={testId}
      className="focus-outline absolute inset-0 touch-pan-y rounded-[2px]"
      {...cursor.props}
    >
      {children}
    </div>
  )
}

/** The sample picked, as a line and its figures. */
function Picked({ at, span, rows }: { at: number; span: Span; rows: TooltipRow[] }) {
  return (
    <>
      <div aria-hidden className="absolute inset-y-0 w-px bg-[var(--text-primary)]" style={{ left: `${percent(span, at)}%` }} />
      <ChartTooltip title={momentOf(at, span.to)} style={tooltipPosition(fraction(span, at))} rows={rows} />
    </>
  )
}

const cpuRows = (point: LoadPoint): TooltipRow[] => [
  { label: "CPUs in use", value: cpuFigure(totalOf(point)), plain: true },
  ...[...PARTS].reverse().map((part) => ({ label: part.label, value: point[part.key] === null ? "not known" : cpuFigure(point[part.key]!), color: part.color })),
]

function Stack({ runs, span, cpus }: { runs: LoadPoint[][]; span: Span; cpus: number }) {
  const x = (at: number) => fraction(span, at) * WIDTH
  const y = (value: number) => Math.round((1 - Math.min(1, value / cpus)) * 1000) / 10
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
      {runs.map((run) =>
        PARTS.map((part, index) => (
          <path key={`${run[0]!.at}-${part.key}`} data-part={part.key} d={areaPath(run, index, x, y)} fill={part.color} stroke="var(--bg-secondary)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        )),
      )}
    </svg>
  )
}

export function CpuChart({ label, load, span, stepMs, cpus, setAside, ticks }: {
  label: string
  load: LoadPoint[]
  span: Span
  stepMs: number
  cpus: number
  setAside: number | null
  ticks: Tick[]
}) {
  const { runs, gaps } = coverage(load, span, stepMs)
  const points = runs.flat()
  const cursor = useSampleCursor(points.map((point) => point.at), span)
  const shown = cursor.at === null ? null : points[cursor.at]!
  const said = shown ?? points[points.length - 1]
  return (
    <Row height={96} scale={[{ at: 0, label: "0%" }, { at: 0.5, label: "50%" }, { at: 1, label: "100%" }]}>
      <Plot label={`${label}${saidGaps(gaps, span)}`} testId="cpu-chart" cursor={cursor} count={points.length} span={span} said={said ? { at: said.at, words: sayPoint(said) } : null}>
        <Grid ticks={ticks} span={span} levels={[0, 0.5, 1]} />
        <Gaps gaps={gaps} span={span} label />
        <Stack runs={runs} span={span} cpus={cpus} />
        {setAside ? <Level at={Math.min(1, setAside / cpus)} /> : null}
        {shown ? <Picked at={shown.at} span={span} rows={cpuRows(shown)} /> : null}
      </Plot>
    </Row>
  )
}

/** The step line of one count over a run of samples. */
const stepPath = (run: CountPoint[], key: "running" | "waiting", x: (at: number) => number, y: (n: number) => number, stepMs: number) =>
  run.map((point, i) => `${i ? "L" : "M"}${x(point.at - (i ? 0 : stepMs))},${y(point[key])} L${x(run[i + 1]?.at ?? point.at)},${y(point[key])}`).join(" ")

function Steps({ runs, span, stepMs, top }: { runs: CountPoint[][]; span: Span; stepMs: number; top: number }) {
  const x = (at: number) => fraction(span, at) * WIDTH
  const y = (n: number) => Math.round((1 - n / top) * 960) / 10 + 2
  return (
    <svg aria-hidden viewBox={`0 0 ${WIDTH} 100`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
      {runs.map((run) => {
        const running = stepPath(run, "running", x, y, stepMs)
        return (
          <g key={run[0]!.at}>
            <path d={`${running} L${x(run[run.length - 1]!.at)},${y(0)} L${x(run[0]!.at - stepMs)},${y(0)}Z`} fill="var(--viz-series-1)" opacity={0.22} />
            <path data-count="running" d={running} fill="none" stroke="var(--viz-series-1)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <path data-count="waiting" d={stepPath(run, "waiting", x, y, stepMs)} fill="none" stroke="var(--text-primary)" strokeWidth={1.25} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          </g>
        )
      })}
    </svg>
  )
}

const countRows = (point: CountPoint): TooltipRow[] => [
  { label: "running", value: String(point.running), color: "var(--viz-series-1)" },
  { label: "waiting", value: String(point.waiting), plain: true },
]

export function CountsChart({ label, counts, span, stepMs, limit, ticks }: {
  label: string
  counts: CountPoint[]
  span: Span
  stepMs: number
  /** The most grants that run at once, where that is a number. */
  limit: number | null
  ticks: Tick[]
}) {
  const { runs, gaps } = coverage(counts, span, stepMs)
  const points = runs.flat()
  const cursor = useSampleCursor(points.map((point) => point.at), span)
  const top = Math.max(1, limit ?? 0, ...points.map((point) => Math.max(point.running, point.waiting)))
  const shown = cursor.at === null ? null : points[cursor.at]!
  const said = shown ?? points[points.length - 1]
  return (
    <div className="flex flex-col gap-0.5">
      {/* Above the plot: the line reaches the top of it whenever every place is taken. */}
      <span aria-hidden className={cn("pl-11", AXIS_TEXT)}>Grants: running, and waiting (dashed)</span>
      <Row height={44} scale={[{ at: 0.12, label: "0" }, { at: 0.8, label: String(top) }]}>
        <Plot label={label} testId="counts-chart" cursor={cursor} count={points.length} span={span} said={said ? { at: said.at, words: `${said.running} running, ${said.waiting} waiting` } : null}>
          <Grid ticks={ticks} span={span} levels={[0]} />
          <Gaps gaps={gaps} span={span} />
          <Steps runs={runs} span={span} stepMs={stepMs} top={top} />
          {limit ? <Level at={(limit / top) * 0.96 + 0.02} /> : null}
          {shown ? <Picked at={shown.at} span={span} rows={countRows(shown)} /> : null}
        </Plot>
      </Row>
    </div>
  )
}

/** What stands where the CPU line would be for a host that is only asked: nothing is measured there. */
export function Unmeasured() {
  return (
    <Row height={52} scale={[]}>
      <div data-testid="not-measured" className="absolute inset-0 flex items-center justify-center rounded-[var(--radius-sm)] px-2" style={{ backgroundImage: HATCH }}>
        <p className="rounded-[var(--radius-sm)] bg-surface px-2 py-1 text-center text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          CPU is not measured on this machine.
        </p>
      </div>
    </Row>
  )
}

const LANE = 18
const GAP = 3
/** The narrowest a bar is drawn, in pixels. */
const SLIVER = 8

/** A bar's accessible name: everything the lists say of the grant. */
function barName(grant: Grant, who: string): string {
  const cpus = cpusOf(grant)
  return [
    grant.command,
    STATE_LABEL[grant.state],
    cpus ? `${cpus} CPUs` : null,
    who,
    grant.todo,
    `asked ${clockOf(grant.askedAt)}`,
    grant.startedAt ? `waited ${duration(grant.startedAt - grant.askedAt)}` : null,
  ].filter(Boolean).join(", ")
}

/** The bars are one tab stop: the arrows move between them, in the order they were asked for. */
function moveAlong(event: KeyboardEvent<HTMLElement>): void {
  const bars = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-bar]")]
  const at = bars.indexOf(document.activeElement as HTMLElement)
  const next = at < 0 ? null : keyMove(event.key === "ArrowUp" ? "ArrowLeft" : event.key === "ArrowDown" ? "ArrowRight" : event.key, at, bars.length)
  if (next === null) return
  event.preventDefault()
  bars[next]!.focus()
}

interface BarProps {
  bar: Bar
  span: Span
  name: string
  open: boolean
  /** The one bar Tab stops on. */
  stop: boolean
  onFocus: () => void
  onOpen: (grant: Grant) => void
}

function BarMark({ bar, span, name, open, stop, onFocus, onOpen }: BarProps) {
  const { grant, lane, wait, run } = bar
  const top = lane * (LANE + GAP)
  const { icon: Icon, bar: look } = STATE_LOOK[grant.state]
  const box = (run ?? wait)!
  const width = (of: Span) => percent(span, of.to) - percent(span, of.from)
  return (
    <div>
      {run && wait ? (
        <span aria-hidden className="absolute border-b-2 border-dotted border-[var(--text-tertiary)]" style={{ left: `${percent(span, wait.from)}%`, width: `${width(wait)}%`, top, height: LANE / 2 + 1 }} />
      ) : null}
      <button
        type="button"
        data-bar={grant.id}
        aria-label={name}
        title={name}
        aria-pressed={open}
        tabIndex={stop ? 0 : -1}
        onFocus={onFocus}
        onClick={() => onOpen(grant)}
        className={cn(
          "focus-outline absolute flex min-w-[8px] items-center gap-1 overflow-hidden rounded-[4px] px-1 text-left font-[family-name:var(--font-code)] text-[length:var(--text-caption2)] leading-none",
          // A finger cannot hit a bar this thin: the lists carry the same grants at full size.
          "[@media(pointer:coarse)]:pointer-events-none",
          look,
          open && "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-secondary)]",
        )}
        // A short grant that is just now would start at the very edge and be cut off.
        style={{ left: `min(${percent(span, box.from)}%, calc(100% - ${SLIVER}px))`, width: `${width(box)}%`, top, height: LANE }}
      >
        <Icon aria-hidden size={11} className="shrink-0" />
        <span className="truncate">{grant.command}</span>
      </button>
    </div>
  )
}

export function GrantBars({ grants, span, openId, onOpen }: { grants: Grant[]; span: Span; openId: string | null; onOpen: (grant: Grant) => void }) {
  const { bars, lanes } = packBars(grants, span)
  const nameOf = useAgentName()
  const [focused, setFocused] = useState<string | null>(null)
  const drawn = bars.filter((bar) => bar.run ?? bar.wait)
  if (drawn.length === 0) return <p className="pl-11 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">No grants in this time.</p>
  const stopId = drawn.some((bar) => bar.grant.id === focused) ? focused : drawn[drawn.length - 1]!.grant.id
  return (
    <div className="flex gap-2">
      <span className="w-9 shrink-0" />
      {/* Past a screenful of lanes the bars scroll in their own box, so the queue beside them stays in view. */}
      <div className="max-h-64 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div role="group" aria-label="Grants over time. Arrow keys move between them." className="relative" style={{ height: lanes * (LANE + GAP) }} onKeyDown={moveAlong}>
          {drawn.map((bar) => (
            <BarMark
              key={`${bar.grant.host}/${bar.grant.id}`}
              bar={bar}
              span={span}
              name={barName(bar.grant, whoName(bar.grant, nameOf))}
              open={openId === bar.grant.id}
              stop={bar.grant.id === stopId}
              onFocus={() => setFocused(bar.grant.id)}
              onOpen={onOpen}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
