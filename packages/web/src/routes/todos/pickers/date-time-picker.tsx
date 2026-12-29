import { useEffect, useRef, useState } from "react"
import { ChevronLeft, ChevronRight, ChevronDown, ChevronUp } from "@/components/ui/icon"
import { formatClock, formatNight, formatWhen, schedulePresets, scheduleRefusal, type SchedulePreset } from "@/lib/schedule-time"
import { PickerRow } from "./picker-shell"
import { browserTimeZone } from "@/lib/todo-dates"
import { dayText, inMonth, monthDays, partsOf, useCalendar, useTimeDraft, type TimeDraft, type View, type Ymd } from "./date-time-picker-model"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InlineMessage } from "@/components/ui/inline-message"

/* The calendar behind every date a Todo or a message can be set to. One component, two modes:
 *
 *  - date only (the default): a day is a UTC calendar day and one tap commits it, the way the start and due pickers
 *    always worked. `dayHour` is the UTC hour a committed day lands on.
 *  - with a time (`time`): one time zone throughout, the browser's unless `zone` gives the person's own. A time row (typeable HH:MM, 15-minute steps) and,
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
  /** Adds the time row, and days read in `zone`. */
  time?: boolean
  /** With `time`: the zone its days and times are read in; the browser's by default. */
  zone?: string
  /** With `time`: the quick choices (In 1 hour, This evening, Tomorrow, Monday, Midnight, 1am). */
  presets?: boolean
  /** With `time`: the confirm button's words, e.g. "Schedule". */
  confirmLabel?: string
  /** With `time`: a latest instant that can be chosen (a due date), as an ISO string. */
  max?: string | null
  /** With `time`: the clock; tests pass a fixed one. */
  now?: () => Date
  /** With `time`: a Cancel beside the confirm button, for a surface with no row to click away on (the composer's popover and sheet). */
  onCancel?: () => void
  /** Append the chosen time to the confirm label (default). Off where the button shares its row with Cancel in a narrow popover. */
  showWhen?: boolean
}

const arrow = "focus-outline grid size-7 max-md:size-11 place-items-center rounded-lg text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
/** What a disabled control adds, in the time mode only: the date-only picker's markup is what it always was. */
const dim = "disabled:opacity-30 disabled:hover:bg-transparent"

function dayClass(opts: { time: boolean; picked: boolean; current: boolean; sheet?: boolean }): string {
  const { time, picked, current, sheet } = opts
  const tone = time && picked
    ? "bg-[var(--accent-fill)] font-semibold text-[var(--accent-soft-foreground)] shadow-[inset_0_0_0_1.5px_var(--accent)]"
    : current
      ? "bg-[var(--accent-fill)] font-semibold text-[var(--accent-soft-foreground)]"
      : "text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]"
  return `grid ${sheet ? "h-11" : "h-8"} place-items-center rounded-lg text-[12.5px] tabular-nums outline-none focus-visible:bg-[var(--fill-tertiary)] ${time ? dim : ""} ${tone}`
}

/** What a preset says beside its label: the clock for In 1 hour, the night (`Thu 17 Dec, 01:00`) for the overnight ones. */
function presetTrailing(preset: SchedulePreset, zone: string): React.ReactNode {
  const words = preset.id === "hour" ? formatClock(preset.at, zone) : preset.night ? formatNight(preset.at, zone) : null
  return words ? <span className="tabular-nums text-[12px] text-[var(--text-tertiary)]">{words}</span> : undefined
}

function PresetList(props: Pick<DateTimePickerProps, "sheet" | "testPrefix" | "onCommit" | "onDone" | "max"> & { clock: () => Date; zone: string }) {
  const { sheet, testPrefix, onCommit, onDone, max, clock, zone } = props
  const [, refresh] = useState(0)
  const list = schedulePresets(clock(), zone).filter((p) => !scheduleRefusal(p.at, clock(), max))
  if (list.length === 0) return null
  return (
    <div className="pb-1" role="group" aria-label="Quick times">
      {list.map((preset) => (
        <PickerRow
          key={preset.id}
          role="button"
          sheet={sheet}
          label={preset.label}
          trailing={presetTrailing(preset, zone)}
          onSelect={() => {
            // The list was drawn a while ago: a choice that has gone by since (This evening, once it is evening) is judged by the clock
            // now, dropped from the list, and not committed.
            if (scheduleRefusal(preset.at, clock(), max)) return refresh((n) => n + 1)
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

function MonthHeader({ view, move, backDisabled, sheet }: { view: View; move: (delta: number) => void; backDisabled: boolean; sheet?: boolean }) {
  const target = sheet ? "size-11" : ""
  const label = new Date(Date.UTC(view.year, view.month, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
  return (
    <div className="flex items-center justify-between px-1.5 py-1">
      <button type="button" aria-label="Previous month" disabled={backDisabled} onClick={() => move(-1)} className={backDisabled ? `${arrow} ${target} ${dim}` : `${arrow} ${target}`}>
        <ChevronLeft size={13} aria-hidden />
      </button>
      <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">{label}</span>
      <button type="button" aria-label="Next month" onClick={() => move(1)} className={`${arrow} ${target}`}>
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
  today: string
  onTap: (day: number) => void
}) {
  const { view, time, sheet, testPrefix, picked, current, today, onTap } = props
  const isPast = (day: number) => time && dayText({ y: view.year, m: view.month, d: day }) < today
  return (
    <>
      <div className="grid grid-cols-7 gap-px px-0.5 pb-1 text-center text-[10px] text-[var(--text-quaternary)]">
        {["M", "T", "W", "T2", "F", "S", "S2"].map((d) => (
          <span key={d}>{d.charAt(0)}</span>
        ))}
      </div>
      {/* Room for six weeks, as in month-grid.tsx: the arrows stay where they are pressed. */}
      <div className={`grid grid-cols-7 content-start gap-px px-0.5 pb-1 ${sheet ? "min-h-[273px]" : "min-h-[201px]"}`}>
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
  const stepper = `${arrow} ${sheet ? "size-11" : ""}`
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={`${testPrefix}-time`} className="text-[12.5px] text-[var(--text-secondary)]">Time</label>
      <Input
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
        className="h-9 w-[84px] px-2.5 text-center text-[16px] tabular-nums max-md:h-11 sm:text-[13.5px]"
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
function timeNote(draft: TimeDraft, clock: () => Date, zone: string): string {
  if (draft.invalid) return "Enter a time like 09:30."
  if (draft.refusal) return draft.refusal
  return draft.chosen ? `Your time zone: ${formatWhen(draft.chosen.toISOString(), clock(), zone)}` : ""
}

/** The confirm button's words: the label, and the chosen time after it unless the surface is too narrow for both. */
function confirmWords(label: string, showWhen: boolean, draft: TimeDraft, clock: () => Date, zone: string): string {
  return showWhen && draft.chosen && !draft.refusal ? `${label} · ${formatWhen(draft.chosen.toISOString(), clock(), zone)}` : label
}

function TimeRow({ testPrefix, sheet, draft, confirmLabel, showWhen, clock, zone, onConfirm, onCancel, autoFocus }: {
  testPrefix: string
  sheet?: boolean
  draft: TimeDraft
  confirmLabel: string
  showWhen: boolean
  clock: () => Date
  zone: string
  onConfirm: () => void
  onCancel?: () => void
  autoFocus: boolean
}) {
  const { invalid, refusal, chosen } = draft
  const flagged = invalid || !!refusal
  const note = timeNote(draft, clock, zone)
  const confirmText = confirmWords(confirmLabel, showWhen, draft, clock, zone)
  return (
    <div className="px-1 pb-1.5 pt-1">
      <TimeInput testPrefix={testPrefix} sheet={sheet} draft={draft} onConfirm={onConfirm} autoFocus={autoFocus} />
      {flagged
        ? <InlineMessage level="error" as="div" data-testid={`${testPrefix}-note`} className="min-h-[18px] pt-1 text-[12px]">{note}</InlineMessage>
        : <div data-testid={`${testPrefix}-note`} className="min-h-[18px] pt-1 text-[12px] text-[var(--text-tertiary)]">{note}</div>}
      <div className="mt-1 flex items-center gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" data-testid={`${testPrefix}-cancel`} className={sheet ? "h-11" : ""} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          type="button"
          data-testid={`${testPrefix}-confirm`}
          disabled={!chosen || !!refusal}
          onClick={onConfirm}
          className={`min-w-0 flex-1 ${sheet ? "h-11" : ""}`}
        >
          <span className="truncate">{confirmText}</span>
        </Button>
      </div>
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
      role="button"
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

const settingsOf = (props: DateTimePickerProps) => ({
  time: props.time === true,
  max: props.max ?? null,
  clock: props.now ?? (() => new Date()),
  zone: props.zone ?? browserTimeZone(),
})

export function DateTimePicker(props: DateTimePickerProps) {
  const { value, onCommit, onDone, sheet, testPrefix } = props
  const { time, max, clock, zone } = settingsOf(props)
  const cal = useCalendar(value, time, clock, zone)
  const draft = useTimeDraft({ initial: cal.initial, time, picked: cal.picked, max, clock, zone })
  const today = partsOf(clock(), zone)

  const confirm = () => {
    if (!draft.chosen || draft.refusal || draft.recheck()) return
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
      {time && props.presets && <PresetList sheet={sheet} testPrefix={testPrefix} onCommit={onCommit} onDone={onDone} max={max} clock={clock} zone={zone} />}
      <MonthHeader sheet={sheet} view={cal.view} move={cal.move} backDisabled={time && cal.view.year === today.y && cal.view.month === today.m} />
      <DayGrid view={cal.view} time={time} sheet={sheet} testPrefix={testPrefix} picked={cal.picked} current={cal.current} today={dayText(today)} onTap={tapDay} />
      {time && <TimeRow testPrefix={testPrefix} sheet={sheet} draft={draft} confirmLabel={props.confirmLabel ?? "Confirm"} showWhen={props.showWhen ?? true} clock={clock} zone={zone} onConfirm={confirm} onCancel={props.onCancel} autoFocus={!props.presets} />}
      <ClearRow props={props} />
    </div>
  )
}
