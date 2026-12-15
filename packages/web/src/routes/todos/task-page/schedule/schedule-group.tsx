import { useState } from "react"
import { CalendarClock } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { useTimeZone } from "@/hooks/use-time-zone"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import type { WorkItemDetailWire } from "@/lib/api"
import { formatTodoDate } from "@/lib/todo-dates"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { ToggleSwitch } from "@/routes/settings/shared"
import { RailKicker } from "../rail-rows"
import { useIsTaskMobile } from "../use-task-mobile"
import { formatMinutes } from "./duration"
import { ChoiceEditor, FixedTimeEditor } from "./editors"
import { FieldRow } from "./field-row"
import { scheduleFields } from "./fields"
import { useCalendarEnabled } from "./use-calendar-enabled"
import { useTodoSchedule } from "./use-todo-schedule"

/* The Todo rail's Schedule group (todo.html): the two dates, and with the calendar on, what the scheduler works
 * from. Members see the dates only: the fields are the operator's to set. */

type Schedule = ReturnType<typeof useTodoSchedule>

function State({ view }: { view: TodoScheduleWire }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[var(--text-tertiary)]" data-testid="rail-schedule-state">
      <CalendarClock size={12} aria-hidden />
      {view.autoSchedule ? "Auto-scheduled" : "Not auto-scheduled"}
    </span>
  )
}

function Progress({ view }: { view: TodoScheduleWire }) {
  if (view.estimateMin === null || view.progressMin === 0) return null
  const percent = Math.min(100, Math.round((view.progressMin / view.estimateMin) * 100))
  return (
    <div className="mb-1 flex items-center gap-2" data-testid="rail-schedule-meter">
      <span
        role="meter"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--fill-secondary)]"
      >
        <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${percent}%` }} />
      </span>
      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">{formatMinutes(view.remainingMin ?? 0)} left</span>
    </div>
  )
}

function fixedValue(view: TodoScheduleWire, zone: string): string {
  if (!view.fixedStart) return "None"
  return `${formatTodoDate(view.fixedStart, false, zone)} · ${formatMinutes(view.fixedDurationMin ?? 0)}`
}

/** The editable rows. One picker is open at a time, and choosing closes it. */
function Fields({ detail, view, schedule }: { detail: WorkItemDetailWire; view: TodoScheduleWire; schedule: Schedule }) {
  const zone = useTimeZone()
  const mobile = useIsTaskMobile()
  const [open, setOpen] = useState<string | null>(null)
  const row = (id: string) => ({ id, mobile, open: open === id, onOpenChange: (next: boolean) => setOpen(next ? id : null) })
  const pick: Schedule["save"] = (patch) => {
    setOpen(null)
    schedule.save(patch)
  }
  return (
    <>
      {scheduleFields(view, schedule.schedules, Boolean(detail.workItem.dueAt)).map((field) => (
        <div key={field.key}>
          <FieldRow {...row(field.key)} label={field.label} value={field.value} mark={field.mark} readOnly={field.readOnly}>
            <ChoiceEditor field={field} sheet={mobile} onPick={pick} />
          </FieldRow>
          {field.key === "progress" && <Progress view={view} />}
        </div>
      ))}
      <FieldRow {...row("fixed")} label="Fixed time" value={fixedValue(view, zone)} autoFocusFirst={false}>
        <FixedTimeEditor view={view} zone={zone} sheet={mobile} onPick={pick} />
      </FieldRow>
      <div className="flex min-h-[34px] items-center justify-between gap-2 text-[length:var(--text-subheadline)] max-[700px]:min-h-11" data-testid="rail-schedule-auto">
        <span className="text-[var(--text-tertiary)]">Auto-schedule</span>
        <ToggleSwitch checked={view.autoSchedule} disabled={schedule.saving} onChange={(autoSchedule) => schedule.save({ autoSchedule })} ariaLabel="Auto-schedule this Todo" />
      </div>
      {!view.autoSchedule && (
        <Button
          variant="secondary"
          size="sm"
          disabled={schedule.saving}
          // Auto-scheduling on and nothing else (plan call C25): the gateway owns the default estimate (FR-013).
          onClick={() => schedule.save({ autoSchedule: true })}
          data-testid="rail-add-to-calendar"
          className="mt-1.5 w-full max-[700px]:!h-11"
        >
          <CalendarClock aria-hidden />
          Add to calendar
        </Button>
      )}
    </>
  )
}

/** `children` are the start and due date rows, which every viewer has. */
export function ScheduleGroup({ detail, children }: { detail: WorkItemDetailWire; children: React.ReactNode }) {
  const { operatorControls } = useTodoCapabilities()
  const schedule = useTodoSchedule(detail, useCalendarEnabled(operatorControls))
  return (
    <>
      <RailKicker later aside={schedule.view && <State view={schedule.view} />}>Schedule</RailKicker>
      <div data-testid="rail-schedule">
        {children}
        {schedule.view && <Fields detail={detail} view={schedule.view} schedule={schedule} />}
        {schedule.error && <p role="alert" className="mt-1 text-[11.5px] text-[var(--system-red)]">{schedule.error}</p>}
      </div>
    </>
  )
}
