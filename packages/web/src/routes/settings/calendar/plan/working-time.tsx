import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Plus, Trash2 } from "@/components/ui/icon"
import { deleteSchedule, patchCalendarSettings, putSchedule, type CalendarSettingsWire, type ScheduleWire } from "@/lib/calendar-api"
import { TIME_ZONE_QUERY_KEY } from "@/hooks/use-time-zone"
import { useCalendarWrite } from "@/routes/calendar/use-calendar"
import { FieldBlock, FieldRow, Section, SettingsSelect } from "../../shared"
import { ScheduleEditor } from "./schedule-editor"
import { hoursLines } from "./schedule-form"
import { zoneLabel, zoneNames } from "./time-zones"

type Write = ReturnType<typeof useCalendarWrite>

const isPhone = () => window.matchMedia("(max-width: 767px)").matches
const newSchedule = (): ScheduleWire => ({
  id: `sch_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
  name: "",
  timeZone: null,
  weekly: Object.fromEntries((["mon", "tue", "wed", "thu", "fri"] as const).map((day) => [day, [["09:00", "17:30"]]])),
})

/** The zone the calendar's days and hours are in. */
export function TimeZoneRow({ timeZone, write }: { timeZone: string; write: Write }) {
  const qc = useQueryClient()
  const [options] = useState(() => zoneNames(timeZone).map((zone) => ({ value: zone, label: zoneLabel(zone) })))
  const shown = options.some((option) => option.value === timeZone) ? options : [{ value: timeZone, label: zoneLabel(timeZone) }, ...options]
  return (
    <FieldRow label="Time zone" hint="Work is planned in this zone, and a time you type is read in it">
      <SettingsSelect
        ariaLabel="Time zone"
        value={timeZone}
        onChange={(zone) => write.run(() => patchCalendarSettings({ timeZone: zone }), () => void qc.invalidateQueries({ queryKey: TIME_ZONE_QUERY_KEY }))}
        options={shown}
      />
    </FieldRow>
  )
}

function ScheduleRow({ schedule, isDefault, write, onEdit }: { schedule: ScheduleWire; isDefault: boolean; write: Write; onEdit: () => void }) {
  const lines = hoursLines(schedule.weekly)
  return (
    <FieldBlock className="sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-[var(--space-2)] text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
          <span className="min-w-0 break-words">{schedule.name}</span>
          {isDefault && <Badge variant="secondary">Default</Badge>}
        </p>
        <p className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">
          {lines.length > 0 ? lines.join(" · ") : "No hours: nothing is placed in it"}
          {schedule.timeZone && ` · ${zoneLabel(schedule.timeZone)}`}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-[var(--space-1)]">
        {!isDefault && (
          <Button size="sm" variant="ghost" className="max-md:!h-10" disabled={write.pending} aria-label={`Make ${schedule.name} the default`} onClick={() => write.run(() => patchCalendarSettings({ defaultScheduleId: schedule.id }))}>
            Make default
          </Button>
        )}
        <Button size="sm" variant="secondary" className="max-md:!h-10" aria-label={`Edit ${schedule.name}`} onClick={onEdit}>Edit</Button>
        {!isDefault && (
          <Button size="icon-sm" variant="ghost" className="max-md:!size-10" disabled={write.pending} aria-label={`Delete ${schedule.name}`} onClick={() => write.run(() => deleteSchedule(schedule.id))}>
            <Trash2 size={15} />
          </Button>
        )}
      </div>
    </FieldBlock>
  )
}

/** When work may be placed: the calendar's zone, and its named schedules. */
export function WorkingTime({ settings, schedules, zoneRow = true }: { settings: CalendarSettingsWire; schedules: ScheduleWire[]; zoneRow?: boolean }) {
  const write = useCalendarWrite()
  const [editing, setEditing] = useState<{ schedule: ScheduleWire; isNew: boolean; sheet: boolean } | null>(null)
  const open = (schedule: ScheduleWire, isNew: boolean) => {
    write.clear()
    setEditing({ schedule, isNew, sheet: isPhone() })
  }
  return (
    <Section title="Working time">
      {zoneRow
        ? <TimeZoneRow timeZone={settings.timeZone} write={write} />
        : <FieldBlock><p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">Your time zone is {zoneLabel(settings.timeZone)}. Change it in your account menu.</p></FieldBlock>}
      {schedules.map((schedule) => (
        <ScheduleRow key={schedule.id} schedule={schedule} isDefault={schedule.id === settings.defaultScheduleId} write={write} onEdit={() => open(schedule, false)} />
      ))}
      <FieldBlock className="flex-row flex-wrap items-center justify-between">
        <p className="min-w-0 flex-1 basis-48 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">A Todo is placed in the default schedule unless it names another.</p>
        <Button size="sm" variant="secondary" className="max-md:!h-10" onClick={() => open(newSchedule(), true)}>
          <Plus size={14} aria-hidden /> Add schedule
        </Button>
      </FieldBlock>
      {write.error && !editing && (
        <FieldBlock><p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{write.error}</p></FieldBlock>
      )}
      {editing && (
        <ScheduleEditor
          {...editing}
          pending={write.pending}
          error={write.error}
          onSave={(schedule) => write.run(() => putSchedule(schedule), () => setEditing(null))}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
  )
}
