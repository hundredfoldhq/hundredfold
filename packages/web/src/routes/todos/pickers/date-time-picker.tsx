import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ChevronDown, ChevronUp } from "@/components/ui/icon"
import {
  formatClock,
  formatWhen,
  nextStep,
  pad2,
  parseClock,
  schedulePresets,
  scheduleRefusal,
  stepClock,
} from "@/lib/schedule-time"
import { PickerRow } from "./picker-shell"

/* The calendar behind every date a Todo or a message can be set to. One component, two modes:
 *
 *  - date only (the default): a day is a UTC calendar day and one tap commits it, the way the start and due pickers
 *    always worked. `dayHour` is the UTC hour a committed day lands on.
 *  - with a time (`time`): the viewer's local time zone throughout. A time row (typeable HH:MM, 15-minute steps) and,
 *    with `presets`, the quick choices; a day and a time are confirmed together by the confirm button. Value in, ISO
 *    instant out, so a surface that needs a time of day (a dispatch, a message, later a calendar slot) takes it as a prop
 *    rather than forking the calendar. */

export interface DateTimePickerProps {
  /** The ISO instant shown as chosen, or null. */
  value: string | null
  /** The chosen ISO instant, or null for the clear row. In date-only mode this fires on the day tap. */
  onCommit: (iso: string | null) => void
  onDone: () => void
  sheet?: boolean
  /** Prefix of every test id: `${prefix}-picker`, `${prefix}-day-N`, `${prefix}-clear`, … */
  testPrefix: string
  /** Date-only: the UTC hour a tapped day commits at (0 for a start date, 12 for a due date). */
  dayHour?: number
  /** Shows the clear row, saying this. Absent: no clear row. */
  clearLabel?: string
  /** Adds the time row and local-time days. */
  time?: boolean
  /** With `time`: the quick choices (In 1 hour, This evening, Tomorrow, Monday). */
  presets?: boolean
  /** With `time`: the confirm button's words, e.g. "Schedule". */
  confirmLabel?: string
  /** With `time`: a latest instant that can be chosen (a due date), as an ISO string. */
  max?: string | null
  /** With `time`: the clock; tests pass a fixed one. */
  now?: () => Date
}

interface Ymd { y: number; m: number; d: number }
interface View { year: number; month: number }

const arrow = "focus-outline grid size-7 place-items-center rounded-lg text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
/** What a disabled control adds, in the time mode only: the date-only picker's markup is what it always was. */
const dim = "disabled:opacity-30 disabled:hover:bg-transparent"

function monthDays(year: number, month: number): Array<number | null> {
  const first = new Date(Date.UTC(year, month, 1))
  const lead = (first.getUTCDay() + 6) % 7 // Monday-first grid
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => i + 1)]
}

/** The calendar is read in UTC for a date, in local time for a date and time: a day pinned to a zone the viewer is
 *  not in would name the wrong evening. */
function partsOf(date: Date, local: boolean): Ymd {
  return local
    ? { y: date.getFullYear(), m: date.getMonth(), d: date.getDate() }
    : { y: date.getUTCFullYear(), m: date.getUTCMonth(), d: date.getUTCDate() }
}

const inMonth = (p: Ymd | null, view: View, day: number) => !!p && p.y === view.year && p.m === view.month && p.d === day

function dayClass(opts: { time: boolean; picked: boolean; current: boolean; sheet?: boolean }): string {
  const { time, picked, current, sheet } = opts
  const tone = time && picked
    ? "bg-[var(--accent)] font-semibold text-[var(--accent-contrast)]" // hundredfold-shell: ok the picked day, not page chrome
    : current
      ? "bg-[var(--accent-fill)] font-semibold text-[var(--accent)]"
      : "text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]"
  return `grid ${sheet ? "h-10" : "h-8"} place-items-center rounded-lg text-[12.5px] tabular-nums outline-none focus-visible:bg-[var(--fill-tertiary)] ${time ? dim : ""} ${tone}`
}

/** Which month is showing, and which day (with a time) is picked. With a time it opens on the chosen instant, or on the
 *  next step an hour out: the choice it is about to offer. */
function useCalendar(value: string | null, time: boolean, clock: () => Date) {
  const [initial] = useState<Date | null>(() => {
    if (value) return new Date(value)
    return time ? nextStep(new Date(clock().getTime() + 3_600_000)) : null
  })
  const [view, setView] = useState<View>(() => {
    const p = partsOf(initial ?? new Date(), time)
    return { year: p.y, month: p.m }
  })
  const [picked, setPicked] = useState<Ymd | null>(() => (time && initial ? partsOf(initial, true) : null))
  const move = (delta: number) =>
    setView(({ year, month }) => {
      const next = new Date(Date.UTC(year, month + delta, 1))
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() }
    })
  return { initial, view, move, picked, setPicked, current: value ? partsOf(new Date(value), time) : null }
}

/** The time row's text and what it makes of it: the instant it names with the picked day, and why that cannot be used. */
function useTimeDraft(opts: { initial: Date | null; time: boolean; picked: Ymd | null; max: string | null; clock: () => Date }) {
  const { initial, time, picked, max, clock } = opts
  const [text, setText] = useState(() => (initial && time ? formatClock(initial) : ""))
  const [invalid, setInvalid] = useState(false)
  const typed = parseClock(text)
  const chosen = time && picked && typed ? new Date(picked.y, picked.m, picked.d, typed.hour, typed.minute) : null
  const refusal = chosen ? scheduleRefusal(chosen, clock(), max) : null
  const set = (hour: number, minute: number) => {
    setText(`${pad2(hour)}:${pad2(minute)}`)
    setInvalid(false)
  }
  const step = (direction: 1 | -1) => {
    const from = typed ?? { hour: 9, minute: 0 }
    const next = stepClock(from.hour, from.minute, direction)
    set(next.hour, next.minute)
  }
  // Leaving the field with what was typed: a reading it understands is normalised to HH:MM, one it does not is flagged.
  const settle = () => {
    if (text.trim() === "") return
    if (typed) set(typed.hour, typed.minute)
    else setInvalid(true)
  }
  return { text, setText, invalid, setInvalid, step, settle, chosen, refusal }
}

type TimeDraft = ReturnType<typeof useTimeDraft>

function PresetList(props: Pick<DateTimePickerProps, "sheet" | "testPrefix" | "onCommit" | "onDone" | "max"> & { clock: () => Date }) {
  const { sheet, testPrefix, onCommit, onDone, max, clock } = props
  const list = schedulePresets(clock()).filter((p) => !scheduleRefusal(p.at, clock(), max))
  if (list.length === 0) return null
  return (
    <div className="pb-1" role="group" aria-label="Quick times">
      {list.map((preset) => (
        <PickerRow
          key={preset.id}
          sheet={sheet}
          label={preset.label}
          trailing={preset.id === "hour" ? <span className="tabular-nums text-[12px] text-[var(--text-tertiary)]">{formatClock(preset.at)}</span> : undefined}
          onSelect={() => {
            onCommit(preset.at.toISOString())
            onDone()
          }}
          testId={`${testPrefix}-preset-${preset.id}`}
        />
      ))}
      <div aria-hidden className="mx-2.5 mt-1 h-px bg-[var(--separator)]" />
    </div>
  )
}

function MonthHeader({ view, move, backDisabled }: { view: View; move: (delta: number) => void; backDisabled: boolean }) {
  const label = new Date(Date.UTC(view.year, view.month, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
  return (
    <div className="flex items-center justify-between px-1.5 py-1">
      <button type="button" aria-label="Previous month" disabled={backDisabled} onClick={() => move(-1)} className={backDisabled ? `${arrow} ${dim}` : arrow}>
        <ChevronLeft size={13} aria-hidden />
      </button>
      <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">{label}</span>
      <button type="button" aria-label="Next month" onClick={() => move(1)} className={arrow}>
        <ChevronRight size={13} aria-hidden />
      </button>
    </div>
  )
}

function DayGrid(props: {
  view: View
  time: boolean
  sheet?: boolean
  testPrefix: string
  picked: Ymd | null
  current: Ymd | null
  clock: () => Date
  onTap: (day: number) => void
}) {
  const { view, time, sheet, testPrefix, picked, current, clock, onTap } = props
  const isPast = (day: number) => time && new Date(view.year, view.month, day + 1).getTime() <= clock().getTime()
  return (
    <>
      <div className="grid grid-cols-7 gap-px px-0.5 pb-1 text-center text-[10px] text-[var(--text-quaternary)]">
        {["M", "T", "W", "T2", "F", "S", "S2"].map((d) => (
          <span key={d}>{d.charAt(0)}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-px px-0.5 pb-1">
        {monthDays(view.year, view.month).map((day, i) =>
          day === null ? (
            <span key={`pad-${i}`} />
          ) : (
            <button
              key={day}
              type="button"
              data-testid={`${testPrefix}-day-${day}`}
              disabled={isPast(day)}
              aria-pressed={time ? inMonth(picked, view, day) : undefined}
              onClick={() => onTap(day)}
              className={dayClass({ time, sheet, picked: inMonth(picked, view, day), current: inMonth(current, view, day) })}
            >
              {day}
            </button>
          ),
        )}
      </div>
    </>
  )
}

function TimeInput({ testPrefix, sheet, draft, onConfirm, autoFocus }: {
  testPrefix: string
  sheet?: boolean
  draft: TimeDraft
  onConfirm: () => void
  autoFocus: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  // Opening with a bare time row hands the keyboard to the time, the part most often changed.
  useEffect(() => { if (autoFocus) input.current?.focus({ preventScroll: true }) }, [autoFocus])
  const stepper = `${arrow} ${sheet ? "size-9" : ""}`
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={`${testPrefix}-time`} className="text-[12.5px] text-[var(--text-secondary)]">Time</label>
      <input
        id={`${testPrefix}-time`}
        ref={input}
        data-testid={`${testPrefix}-time`}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder="HH:MM"
        value={draft.text}
        aria-invalid={draft.invalid || undefined}
        onChange={(e) => { draft.setText(e.target.value); draft.setInvalid(false) }}
        onBlur={draft.settle}
        onKeyDown={(e) => timeKey(e, draft, onConfirm)}
        className={`h-9 w-[84px] rounded-[9px] bg-[var(--fill-tertiary)] px-2.5 text-center text-[16px] tabular-nums text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] focus-visible:shadow-[0_0_0_2px_var(--accent)] sm:text-[13.5px] ${draft.invalid ? "shadow-[0_0_0_1.5px_var(--system-red)]" : ""}`}
      />
      <button type="button" aria-label="Later by 15 minutes" data-testid={`${testPrefix}-time-up`} onClick={() => draft.step(1)} className={stepper}>
        <ChevronUp size={14} aria-hidden />
      </button>
      <button type="button" aria-label="Earlier by 15 minutes" data-testid={`${testPrefix}-time-down`} onClick={() => draft.step(-1)} className={stepper}>
        <ChevronDown size={14} aria-hidden />
      </button>
    </div>
  )
}

/** The line under the time: what is wrong with it, or the instant it names. */
function timeNote(draft: TimeDraft, clock: () => Date): string {
  if (draft.invalid) return "Enter a time like 09:30."
  if (draft.refusal) return draft.refusal
  return draft.chosen ? `Your time zone: ${formatWhen(draft.chosen.toISOString(), clock())}` : ""
}

function TimeRow({ testPrefix, sheet, draft, confirmLabel, clock, onConfirm, autoFocus }: {
  testPrefix: string
  sheet?: boolean
  draft: TimeDraft
  confirmLabel: string
  clock: () => Date
  onConfirm: () => void
  autoFocus: boolean
}) {
  const { invalid, refusal, chosen } = draft
  const flagged = invalid || !!refusal
  const note = timeNote(draft, clock)
  const when = chosen && !refusal ? ` · ${formatWhen(chosen.toISOString(), clock())}` : ""
  return (
    <div className="px-1 pb-1.5 pt-1">
      <TimeInput testPrefix={testPrefix} sheet={sheet} draft={draft} onConfirm={onConfirm} autoFocus={autoFocus} />
      <div role={flagged ? "alert" : undefined} data-testid={`${testPrefix}-note`} className={`min-h-[18px] pt-1 text-[12px] ${flagged ? "text-[var(--system-red)]" : "text-[var(--text-tertiary)]"}`}>
        {note}
      </div>
      <button
        type="button"
        data-testid={`${testPrefix}-confirm`}
        disabled={!chosen || !!refusal}
        onClick={onConfirm}
        className={`mt-1 w-full rounded-[10px] bg-[var(--accent)] px-3 text-[13.5px] font-medium text-[var(--accent-contrast)] outline-none focus-visible:shadow-[0_0_0_2px_var(--accent-fill)] disabled:opacity-40 ${sheet ? "h-11" : "h-9"}`} // hundredfold-shell: ok picker confirm, not page chrome
      >
        {confirmLabel}{when}
      </button>
    </div>
  )
}

/** ↑/↓ step the time; Enter settles what was typed and confirms. */
function timeKey(e: React.KeyboardEvent<HTMLInputElement>, draft: TimeDraft, onConfirm: () => void) {
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault()
    e.stopPropagation()
    draft.step(e.key === "ArrowUp" ? 1 : -1)
  } else if (e.key === "Enter") {
    e.preventDefault()
    draft.settle()
    onConfirm()
  }
}

function ClearRow({ props }: { props: DateTimePickerProps }) {
  const { value, clearLabel, sheet, testPrefix, onCommit, onDone } = props
  if (!value || !clearLabel) return null
  return (
    <PickerRow
      sheet={sheet}
      label={<span className="text-[var(--text-tertiary)]">{clearLabel}</span>}
      onSelect={() => {
        onCommit(null)
        onDone()
      }}
      testId={`${testPrefix}-clear`}
    />
  )
}

export function DateTimePicker(props: DateTimePickerProps) {
  const { value, onCommit, onDone, sheet, testPrefix } = props
  const time = props.time === true
  const max = props.max ?? null
  const clock = props.now ?? (() => new Date())
  const cal = useCalendar(value, time, clock)
  const draft = useTimeDraft({ initial: cal.initial, time, picked: cal.picked, max, clock })
  const today = partsOf(clock(), true)

  const confirm = () => {
    if (!draft.chosen || draft.refusal) return
    onCommit(draft.chosen.toISOString())
    onDone()
  }
  const tapDay = (day: number) => {
    if (time) return cal.setPicked({ y: cal.view.year, m: cal.view.month, d: day })
    // A due date lands at midday; a start date at the start of the day, the
    // same instant a date-only `startAt` means, so "Starts <today>" holds nothing.
    onCommit(new Date(Date.UTC(cal.view.year, cal.view.month, day, props.dayHour ?? 12)).toISOString())
    onDone()
  }

  return (
    <div className="px-1" data-testid={`${testPrefix}-picker`}>
      {time && props.presets && <PresetList sheet={sheet} testPrefix={testPrefix} onCommit={onCommit} onDone={onDone} max={max} clock={clock} />}
      <MonthHeader view={cal.view} move={cal.move} backDisabled={time && cal.view.year === today.y && cal.view.month === today.m} />
      <DayGrid view={cal.view} time={time} sheet={sheet} testPrefix={testPrefix} picked={cal.picked} current={cal.current} clock={clock} onTap={tapDay} />
      {time && <TimeRow testPrefix={testPrefix} sheet={sheet} draft={draft} confirmLabel={props.confirmLabel ?? "Confirm"} clock={clock} onConfirm={confirm} autoFocus={!props.presets} />}
      <ClearRow props={props} />
    </div>
  )
}
