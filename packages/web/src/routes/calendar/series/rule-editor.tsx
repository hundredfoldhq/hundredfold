import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Weekday } from "@/lib/calendar-api"
import { TimeField } from "@/routes/todos/pickers/time-field"
import { MonthGrid } from "@/routes/todos/pickers/month-grid"
import { PickerNote, PickerRow } from "@/routes/todos/pickers/picker-shell"
import { FIXED_CLEARS_PREFERRED, FixedRow, inputClass, timeProblem, type Typed } from "@/routes/todos/task-page/schedule/editors"
import { useState } from "react"
import type { RepeatFreq, SeriesForm } from "./series-form"
import { WEEKDAYS } from "./series-text"

/* What opens from the rows of a repeating Todo's rail that a Todo has none of: how often it repeats, its first and last day, and the
 * time of day it is fixed at. */

type Change = (patch: Partial<SeriesForm>) => void

const UNITS: ReadonlyArray<[RepeatFreq, string]> = [["daily", "day"], ["weekly", "week"], ["monthly", "month"]]
const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" }

function Days({ form, change }: { form: SeriesForm; change: Change }) {
  const toggle = (day: Weekday) => change({ days: form.days.includes(day) ? form.days.filter((one) => one !== day) : [...form.days, day] })
  return (
    <fieldset className="border-t border-[var(--separator)] px-1.5 pt-2">
      <legend className="sr-only">On</legend>
      <div className="grid grid-cols-7 gap-1">
        {WEEKDAYS.map((day) => (
          <Button
            key={day} type="button" size="sm" variant={form.days.includes(day) ? "default" : "secondary"} aria-pressed={form.days.includes(day)}
            onClick={() => toggle(day)} className="w-full !px-0 text-[12px] max-[700px]:!h-11"
          >
            {DAY_LABEL[day]}
          </Button>
        ))}
      </div>
      <PickerNote>None chosen means the weekday of the first day.</PickerNote>
    </fieldset>
  )
}

/** How often: the form takes each choice as it is made, so the row above already says it. */
export function RuleEditor({ form, change, sheet }: { form: SeriesForm; change: Change; sheet: boolean }) {
  const one = form.interval.trim() === "1"
  return (
    <>
      <FixedRow label="Every">
        <Input inputMode="numeric" aria-label="Repeat every" value={form.interval} onChange={(event) => change({ interval: event.target.value })} className={inputClass(sheet)} />
      </FixedRow>
      {UNITS.map(([freq, unit]) => (
        <PickerRow key={freq} sheet={sheet} label={one ? unit : `${unit}s`} checked={form.freq === freq} onSelect={() => change({ freq })} testId={`series-unit-${freq}`} />
      ))}
      {form.freq === "weekly" && <Days form={form} change={change} />}
      {form.freq === "monthly" && (
        <FixedRow label="On day">
          <Input inputMode="numeric" aria-label="Day of the month" placeholder="The first day's" value={form.monthDay} onChange={(event) => change({ monthDay: event.target.value })} className={inputClass(sheet)} />
        </FixedRow>
      )}
    </>
  )
}

/** Its first or last day, from the same month a Todo's dates are chosen in. `none` is what having no last day is called. */
export function DayEditor({ value, min, today, name, none, sheet, onPick }: {
  value: string
  min?: string
  today: string
  name: string
  none?: string
  sheet: boolean
  onPick: (day: string) => void
}) {
  return (
    <div className="px-1">
      <MonthGrid selected={value || undefined} today={today} min={min} testPrefix={name} sheet={sheet} onPick={onPick} />
      {none && <PickerRow sheet={sheet} label={none} checked={value === ""} onSelect={() => onPick("")} testId={`${name}-none`} />}
    </div>
  )
}

/** A fixed time lets go of the preferred one; none leaves it. */
const fixedAt = (fixedTime: string): Partial<SeriesForm> => (fixedTime ? { fixedTime, preferredTime: "" } : { fixedTime })

/** The time of day each one is at. Its day is its own, so unlike a Todo's fixed time it is an hour alone. */
export function FixedTimeOfDay({ form, zone, sheet, onPick, onTyped }: {
  form: SeriesForm
  zone: string
  sheet: boolean
  onPick: (patch: Partial<SeriesForm>) => void
  onTyped: (typed: Typed<Partial<SeriesForm>>) => void
}) {
  const [time, setTime] = useState(form.fixedTime)
  const problem = timeProblem(time)
  const type = (next: string) => {
    setTime(next)
    const wrong = next === "" ? undefined : timeProblem(next)
    onTyped(wrong ? { text: next, problem: wrong } : { patch: fixedAt(next) })
  }
  return (
    <>
      <FixedRow label="Start"><TimeField value={time} onChange={type} data-testid="series-fixed-time" className={inputClass(sheet)} /></FixedRow>
      <PickerNote>{problem ?? `Time zone: ${zone}`}</PickerNote>
      {form.preferredTime && <PickerNote>{FIXED_CLEARS_PREFERRED}</PickerNote>}
      <PickerRow sheet={sheet} label="Save fixed time" disabled={problem !== undefined} onSelect={() => onPick(fixedAt(time))} testId="series-fixed-save" />
      {form.fixedTime && <PickerRow sheet={sheet} label="Clear fixed time" onSelect={() => onPick(fixedAt(""))} testId="series-fixed-clear" />}
    </>
  )
}
