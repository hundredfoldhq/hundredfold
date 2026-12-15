import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Plus, X } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import type { ScheduleWire, WallRange, Weekday } from "@/lib/calendar-api"
import { CalendarDialog, EditorError, Field } from "@/routes/calendar/editors/calendar-dialog"
import { SettingsSelect } from "../../shared"
import { DAYS, endFromField, endToField, hoursLike, hoursProblem, rangesOf, tidyHours, type Weekly } from "./schedule-form"
import { zoneLabel, zoneNames } from "./time-zones"

function RangeFields({ day, range, onChange, onRemove }: { day: string; range: WallRange; onChange: (range: WallRange) => void; onRemove?: () => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <Input type="time" aria-label={`${day} from`} value={range[0]} onChange={(event) => onChange([event.target.value, range[1]])} className="h-[40px] min-w-0 flex-1 md:h-[34px]" />
      <span aria-hidden className="text-[var(--text-tertiary)]">–</span>
      <Input type="time" aria-label={`${day} until`} value={endToField(range[1])} onChange={(event) => onChange([range[0], endFromField(event.target.value)])} className="h-[40px] min-w-0 flex-1 md:h-[34px]" />
      {onRemove && (
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove these ${day} hours`} onClick={onRemove}>
          <X size={14} />
        </Button>
      )}
    </div>
  )
}

/** The hour a second stretch starts at: after the day's last one, where there is room. */
function nextRange(ranges: readonly WallRange[]): WallRange {
  const last = ranges.at(-1)?.[1] ?? "09:00"
  return last < "22:00" ? [last, "22:00"] : ["00:00", "01:00"]
}

function DayHours({ weekly, day, name, short, onChange }: { weekly: Weekly; day: Weekday; name: string; short: string; onChange: (ranges: WallRange[]) => void }) {
  const ranges = rangesOf(weekly, day)
  const on = ranges.length > 0
  return (
    <div className="flex items-start gap-[var(--space-2)] border-t border-[var(--separator)] py-2 first:border-t-0">
      <button
        type="button"
        aria-pressed={on}
        aria-label={`${name}: ${on ? "working day" : "day off"}`}
        onClick={() => onChange(on ? [] : hoursLike(weekly, day))}
        className={`focus-outline min-h-[40px] w-14 shrink-0 rounded-[var(--radius-md)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] outline-none md:min-h-[34px] ${
          on ? "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]" : "bg-[var(--fill-tertiary)] text-[var(--text-secondary)]"}`}
      >
        {short}
      </button>
      {on ? (
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {ranges.map((range, index) => (
            <RangeFields
              key={index}
              day={name}
              range={range}
              onChange={(next) => onChange(ranges.map((entry, at) => (at === index ? next : entry)))}
              onRemove={ranges.length > 1 ? () => onChange(ranges.filter((_, at) => at !== index)) : undefined}
            />
          ))}
        </div>
      ) : <span className="flex min-h-[40px] flex-1 items-center text-[length:var(--text-footnote)] text-[var(--text-secondary)] md:min-h-[34px]">Day off</span>}
      {on && (
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Add more ${name} hours`} className="max-md:!size-10" onClick={() => onChange([...ranges, nextRange(ranges)])}>
          <Plus size={14} />
        </Button>
      )}
    </div>
  )
}

/** One schedule: its name, its days and hours, and the zone they are read in. */
export function ScheduleEditor({ schedule, isNew, sheet, pending, error, onSave, onClose }: {
  schedule: ScheduleWire
  isNew: boolean
  sheet: boolean
  pending: boolean
  error: string | null
  onSave: (schedule: ScheduleWire) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(schedule)
  const [zones] = useState(() => zoneNames(schedule.timeZone))
  const problem = draft.name.trim() ? hoursProblem(draft.weekly) : "Give the schedule a name"
  return (
    <CalendarDialog title={isNew ? "New schedule" : "Edit schedule"} sheet={sheet} onClose={onClose}>
      <form
        className="flex min-h-0 flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!problem) onSave({ ...draft, name: draft.name.trim(), weekly: tidyHours(draft.weekly) })
        }}
      >
        <Field label="Name"><Input value={draft.name} maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></Field>
        <div role="group" aria-label="Hours" className="min-h-0">
          {DAYS.map(({ key, short, name }) => (
            <DayHours key={key} weekly={draft.weekly} day={key} name={name} short={short} onChange={(ranges) => setDraft({ ...draft, weekly: { ...draft.weekly, [key]: ranges } })} />
          ))}
        </div>
        <Field label="Time zone">
          <SettingsSelect
            ariaLabel="Schedule time zone"
            value={draft.timeZone ?? ""}
            onChange={(zone) => setDraft({ ...draft, timeZone: zone || null })}
            options={[{ value: "", label: "The calendar's" }, ...zones.map((zone) => ({ value: zone, label: zoneLabel(zone) }))]}
          />
        </Field>
        <EditorError>{problem ?? error}</EditorError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={pending || problem !== null}>Save schedule</Button>
        </div>
      </form>
    </CalendarDialog>
  )
}
