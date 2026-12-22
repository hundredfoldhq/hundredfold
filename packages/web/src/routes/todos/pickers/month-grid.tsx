import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import { cn } from "@/lib/utils"

/* One month to choose a day from: the one the date pickers of a Todo and of the calendar draw. Monday first, in whole
 * weeks. The arrows move by a day and a week, Page Up and Page Down by a month. */

const DAY_MS = 86_400_000
const toDay = (time: number): string => new Date(time).toISOString().slice(0, 10)
const plus = (day: string, days: number): string => toDay(Date.parse(day) + days * DAY_MS)
const monthOf = (day: string): string => day.slice(0, 7)

/** `YYYY-MM` some months on. */
function stepMonth(month: string, by: number): string {
  const [year, index] = month.split("-").map(Number) as [number, number]
  return toDay(Date.UTC(year, index - 1 + by, 1)).slice(0, 7)
}

/** The whole weeks that hold a month. */
function weeksOf(month: string): string[] {
  const first = `${month}-01`
  const from = plus(first, -((new Date(first).getUTCDay() + 6) % 7))
  const last = plus(`${stepMonth(month, 1)}-01`, -1)
  const days: string[] = []
  for (let day = from; day <= last || days.length % 7 !== 0; day = plus(day, 1)) days.push(day)
  return days
}

const monthName = (month: string): string =>
  new Date(`${month}-01`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
const dayName = (day: string): string =>
  new Date(day).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(",", "")

function MonthStep({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="focus-outline grid size-7 place-items-center rounded-lg text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:size-11"
    >
      {children}
    </button>
  )
}

/** Where a key moves the focus to from `day`. */
function moved(day: string, key: string): string | undefined {
  const days: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
  if (days[key]) return plus(day, days[key])
  if (key !== "PageUp" && key !== "PageDown") return undefined
  const month = stepMonth(monthOf(day), key === "PageUp" ? -1 : 1)
  const last = Number(plus(`${stepMonth(month, 1)}-01`, -1).slice(8))
  return `${month}-${String(Math.min(last, Number(day.slice(8)))).padStart(2, "0")}`
}

export interface MonthGridProps {
  selected: string | undefined
  today: string
  /** Days before it cannot be chosen. */
  min?: string
  testPrefix: string
  sheet?: boolean
  onPick: (day: string) => void
}

interface DayProps {
  day: string
  shown: string
  stop: boolean
  grid: MonthGridProps
}

const SOLID = "font-semibold"

function inkOf(day: string, shown: string, { selected, today }: MonthGridProps): string {
  if (day === selected) return `${SOLID} bg-[var(--accent)] text-[var(--accent-foreground)]`
  if (day === today) return `${SOLID} bg-[var(--text-primary)] text-[var(--background)]`
  return cn("hover:bg-[var(--fill-tertiary)]", monthOf(day) === shown ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]")
}

function DayButton({ day, shown, stop, grid }: DayProps) {
  const { selected, today, min, testPrefix, sheet, onPick } = grid
  const inMonth = monthOf(day) === shown
  return (
    <button
      type="button"
      data-day={day}
      data-testid={inMonth ? `${testPrefix}-day-${Number(day.slice(8))}` : undefined}
      aria-label={`${dayName(day)}${day === today ? ", today" : ""}`}
      aria-pressed={selected === day}
      disabled={min !== undefined && day < min}
      tabIndex={stop ? 0 : -1}
      onClick={() => onPick(day)}
      className={cn("focus-outline grid place-items-center rounded-[8px] text-[12.5px] tabular-nums outline-none disabled:opacity-40", sheet ? "h-11" : "h-8 pointer-coarse:h-11", inkOf(day, shown, grid))}
    >
      {Number(day.slice(8))}
    </button>
  )
}

/** One month, opened on the chosen day or on `today`. */
export function MonthGrid(props: MonthGridProps) {
  const { selected, today } = props
  const [shown, setShown] = useState(monthOf(selected ?? today))
  const [at, setAt] = useState(selected ?? today)
  const days = useRef<HTMLDivElement>(null)
  // A key moved the day: the focus follows it, into another month too.
  const follow = useRef(false)
  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    days.current?.querySelector<HTMLElement>(`[data-day="${at}"]`)?.focus()
  }, [at, shown])
  const step = (by: number) => {
    const month = stepMonth(shown, by)
    setShown(month)
    setAt(`${month}-01`)
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    const from = (event.target as HTMLElement).dataset.day
    const next = from && moved(from, event.key)
    if (!next) return
    event.preventDefault()
    follow.current = true
    setAt(next)
    setShown(monthOf(next))
  }
  const weeks = weeksOf(shown)
  const stop = weeks.includes(at) ? at : `${shown}-01`
  return (
    <>
      <div className="flex items-center justify-between px-0.5 py-1">
        <MonthStep label="Previous month" onClick={() => step(-1)}><ChevronLeft size={13} aria-hidden /></MonthStep>
        <span aria-live="polite" className="text-[13px] font-semibold text-[var(--text-primary)]">{monthName(shown)}</span>
        <MonthStep label="Next month" onClick={() => step(1)}><ChevronRight size={13} aria-hidden /></MonthStep>
      </div>
      <div aria-hidden className="grid grid-cols-7 px-0.5 py-1 text-center text-[11px] text-[var(--text-secondary)]">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name) => <span key={name}>{name.charAt(0)}</span>)}
      </div>
      {/* Room for six weeks (six rows, their gaps and the padding), whatever the month has: a picker that grew for a longer one
          would move Next month from under the pointer. */}
      <div ref={days} role="group" aria-label={monthName(shown)} onKeyDown={onKeyDown}
        className={cn("grid grid-cols-7 content-start gap-px px-0.5 pb-1", props.sheet ? "min-h-[273px]" : "min-h-[201px] pointer-coarse:min-h-[273px]")}>
        {weeks.map((day) => <DayButton key={day} day={day} shown={shown} stop={day === stop} grid={props} />)}
      </div>
    </>
  )
}
