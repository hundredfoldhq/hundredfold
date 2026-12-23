import { useState } from "react"
import { useTimeZone } from "@/hooks/use-time-zone"
import { todoDateOf, wallClockIn, type TodoDateField, type TodoDateValue } from "@/lib/todo-dates"
import type { PickerContentProps } from "./picker-contents"
import { MonthGrid } from "./month-grid"
import { PickerNote, PickerRow } from "./picker-shell"
import { TimeField } from "./time-field"

/* The date-or-time picker for a Todo's two dates (specs/013-todo-calendar FR-010). A day alone is the whole day;
 * a time with it is read in the user's zone. */

function TimeRow({ value, testId, sheet, onChange, onEnter }: {
  value: string
  testId: string
  sheet?: boolean
  onChange: (value: string) => void
  onEnter: (value: string) => void
}) {
  return (
    <label className="flex items-center gap-2 border-t border-[var(--separator)] px-1.5 pt-2 text-[12.5px] font-medium text-[var(--text-secondary)]">
      <span className="flex-none">Time</span>
      <TimeField value={value} onChange={onChange} onEnter={onEnter} data-testid={testId} className={sheet ? "!h-11" : undefined} />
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
      <TimeRow
        value={time}
        testId={`${testPrefix}-time`}
        sheet={sheet}
        onChange={setEdited}
        onEnter={(next) => { if (next !== (current?.time ?? "")) applyTime(next || null) }}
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
