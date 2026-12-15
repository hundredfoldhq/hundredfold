import { useState } from "react"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { useTimeZone } from "@/hooks/use-time-zone"
import { todoDateOf, wallClockIn, type TodoDateField, type TodoDateValue } from "@/lib/todo-dates"
import type { PickerContentProps } from "./picker-contents"
import { PickerNote, PickerRow } from "./picker-shell"

/* The date-or-time picker for a Todo's two dates (specs/013-todo-calendar FR-010). A day alone is the whole day;
 * a time with it is read in the user's zone. */

function monthDays(year: number, month: number): Array<number | null> {
  const first = new Date(Date.UTC(year, month, 1))
  const lead = (first.getUTCDay() + 6) % 7 // Monday-first grid
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => i + 1)]
}

const dayOf = (year: number, month: number, day: number): string => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)

function MonthStep({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="focus-outline grid size-7 place-items-center rounded-lg text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
    >
      {children}
    </button>
  )
}

function DayButton({ day, selected, sheet, testId, onPick }: {
  day: number
  selected: boolean
  sheet?: boolean
  testId: string
  onPick: () => void
}) {
  const ink = selected
    ? "bg-[var(--accent-fill)] font-semibold text-[var(--accent-soft-foreground)]"
    : "text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]"
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={selected}
      onClick={onPick}
      className={`grid ${sheet ? "h-10" : "h-8"} place-items-center rounded-lg text-[12.5px] tabular-nums outline-none focus-visible:bg-[var(--fill-tertiary)] ${ink}`}
    >
      {day}
    </button>
  )
}

/** One month, opened on the chosen day or on `today`. */
function MonthGrid({ selected, today, testPrefix, sheet, onPick }: {
  selected: string | undefined
  today: string
  testPrefix: string
  sheet?: boolean
  onPick: (day: string) => void
}) {
  const [shown, setShown] = useState<{ year: number; month: number } | null>(null)
  const base = selected ?? today
  const view = shown ?? { year: Number(base.slice(0, 4)), month: Number(base.slice(5, 7)) - 1 }
  const move = (delta: number) => {
    const next = new Date(Date.UTC(view.year, view.month + delta, 1))
    setShown({ year: next.getUTCFullYear(), month: next.getUTCMonth() })
  }
  const monthLabel = new Date(Date.UTC(view.year, view.month, 1))
    .toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
  return (
    <>
      <div className="flex items-center justify-between px-1.5 py-1">
        <MonthStep label="Previous month" onClick={() => move(-1)}><ChevronLeft size={13} aria-hidden /></MonthStep>
        <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">{monthLabel}</span>
        <MonthStep label="Next month" onClick={() => move(1)}><ChevronRight size={13} aria-hidden /></MonthStep>
      </div>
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
            <DayButton
              key={day}
              day={day}
              selected={selected === dayOf(view.year, view.month, day)}
              sheet={sheet}
              testId={`${testPrefix}-day-${day}`}
              onPick={() => onPick(dayOf(view.year, view.month, day))}
            />
          ),
        )}
      </div>
    </>
  )
}

function TimeField({ value, testId, sheet, onChange, onEnter }: {
  value: string
  testId: string
  sheet?: boolean
  onChange: (value: string) => void
  onEnter: () => void
}) {
  return (
    <label className="flex items-center gap-2 border-t border-[var(--separator)] px-1.5 pt-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
      <span className="flex-none">Time</span>
      <Input
        type="time"
        value={value}
        data-testid={testId}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") onEnter() }}
        className={sheet ? "!h-11" : undefined}
      />
    </label>
  )
}

/**
 * The row that applies a changed time to the day already chosen, or drops the time to make it the whole day.
 * It stays, ticked, on a date that is already the whole day, so the menu does not change height under the pointer.
 */
function TimeAction({ current, time, testPrefix, sheet, onApply, onDone }: {
  current: TodoDateValue
  time: string
  testPrefix: string
  sheet?: boolean
  onApply: (time: string | null) => void
  onDone: () => void
}) {
  const stored = current.time ?? ""
  const changed = time !== stored
  const allDay = !changed && !stored
  const label = changed ? (time ? "Save time" : "Save as all day") : "All day"
  return (
    <PickerRow
      sheet={sheet}
      label={label}
      checked={allDay}
      onSelect={() => (allDay ? onDone() : onApply(changed && time ? time : null))}
      testId={changed ? `${testPrefix}-time-save` : `${testPrefix}-all-day`}
    />
  )
}

export function DatePickerContent({
  detail,
  commit,
  sheet,
  onDone,
  field = "dueAt",
}: PickerContentProps & { commit: (value: TodoDateValue | null) => void; field?: TodoDateField }) {
  const zone = useTimeZone()
  const current = todoDateOf(detail.workItem, field, zone)
  // Untouched, the time field follows the Todo, so a zone or a flag that arrives late still shows.
  const [edited, setEdited] = useState<string | null>(null)
  const time = edited ?? current?.time ?? ""
  const testPrefix = field === "dueAt" ? "due" : "start"
  const apply = (value: TodoDateValue | null) => {
    commit(value)
    onDone()
  }
  const applyTime = (next: string | null) => current && apply({ day: current.day, time: next })
  return (
    <div className="px-1" data-testid={`${testPrefix}-picker`}>
      <MonthGrid
        selected={current?.day}
        today={wallClockIn(Date.now(), zone).day}
        testPrefix={testPrefix}
        sheet={sheet}
        onPick={(day) => apply({ day, time: time || null })}
      />
      <TimeField
        value={time}
        testId={`${testPrefix}-time`}
        sheet={sheet}
        onChange={setEdited}
        onEnter={() => { if (time !== (current?.time ?? "")) applyTime(time || null) }}
      />
      <PickerNote>{time ? `Time zone: ${zone}` : "No time means the whole day."}</PickerNote>
      {current && <TimeAction current={current} time={time} testPrefix={testPrefix} sheet={sheet} onApply={applyTime} onDone={onDone} />}
      {current && (
        <PickerRow
          sheet={sheet}
          label={<span className="text-[var(--text-tertiary)]">Clear {testPrefix} date</span>}
          onSelect={() => apply(null)}
          testId={`${testPrefix}-clear`}
        />
      )}
    </div>
  )
}
