import { useState } from "react"
import { CalendarClock } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import type { WorkItemDetailWire } from "@/lib/api"
import type { FixWire } from "@/lib/calendar-api"
import { preferredValue } from "@/lib/preferred-time"
import { formatTodoDate } from "@/lib/todo-dates"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { ToggleSwitch } from "@/routes/settings/shared"
import { RailKicker } from "../rail-rows"
import { CalendarAction, DeadlineState } from "./deadline-rail"
import { useIsTaskMobile } from "../use-task-mobile"
import { formatMinutes } from "./duration"
import { ChoiceEditor, FixedTimeEditor, PreferredTimeEditor } from "./editors"
import { FieldGrid, FieldRow } from "./field-row"
import { FieldsPending } from "./fields-pending"
import { PlannedLine } from "./planned-line"
import { RepeatLine } from "./repeat-line"
import { scheduleFields } from "./fields"
import { useCalendarEnabled } from "./use-calendar-enabled"
import { useReadsCalendar } from "./use-reads-calendar"
import { useTodoSchedule } from "./use-todo-schedule"
import { InlineMessage } from "@/components/ui/inline-message"

/* The Todo rail's Schedule group (todo.html): the two dates, and with the calendar on, what the scheduler works
 * from. A board member has the same group: to change where they collaborate on the board, to read where they only view
 * it (call C9). The dates stay the operator's. */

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

/** The quick fixes this person may take: the gateway's own rule, so none is offered only to be refused. */
function useMayFix(view: TodoScheduleWire): (fix: FixWire) => boolean {
  const { schedule, edit } = useTodoCapabilities()
  const readsCalendar = useReadsCalendar(view.owner)
  return ({ kind }) => {
    if (kind === "set_aside_order") return schedule
    if (kind === "make_hard" || kind === "shorten_estimate") return schedule
    return kind === "free_block" ? schedule && readsCalendar : edit
  }
}

function AutoSchedule({ view, schedule }: { view: TodoScheduleWire; schedule: Schedule }) {
  return (
    <div className="flex min-h-[34px] items-center justify-between gap-2 text-[length:var(--text-subheadline)] max-[700px]:min-h-11" data-testid="rail-schedule-auto">
      <span className="text-[var(--text-tertiary)]">Auto-schedule</span>
      <ToggleSwitch checked={view.autoSchedule} disabled={schedule.saving} onChange={(autoSchedule) => schedule.save({ autoSchedule })} ariaLabel="Auto-schedule this Todo" />
    </div>
  )
}

/** The rows. One picker is open at a time, and choosing closes it. */
function Fields({ detail, view, schedule }: { detail: WorkItemDetailWire; view: TodoScheduleWire; schedule: Schedule }) {
  const { schedule: editable } = useTodoCapabilities()
  const mayFix = useMayFix(view)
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
      {/* First of the rows, under the dates: the rail scrolls, and a line below Auto-schedule and Planned was off the screen of a short window. */}
      {view.repeat && <RepeatLine repeat={view.repeat} />}
      {/* The short fields pair up; a phone keeps one to a row. */}
      <FieldGrid stacked={!mobile}>
        {scheduleFields(view, schedule.schedules, Boolean(detail.workItem.dueAt)).map((field) => (
          <div key={field.key} className="min-w-0">
            <FieldRow {...row(field.key)} stacked={!mobile} label={field.label} value={field.value} mark={field.mark} readOnly={!editable || field.readOnly}>
              <ChoiceEditor field={field} sheet={mobile} onPick={pick} />
            </FieldRow>
            {field.key === "progress" && <div className={mobile ? undefined : "px-2"}><Progress view={view} /></div>}
          </div>
        ))}
      </FieldGrid>
      <FieldRow {...row("fixed")} label="Fixed time" value={fixedValue(view, zone)} readOnly={!editable} autoFocusFirst={false}>
        <FixedTimeEditor view={view} zone={zone} sheet={mobile} onPick={pick} />
      </FieldRow>
      <FieldRow {...row("preferred")} label="Preferred time" value={preferredValue(view.preferredTime, view.preferredFlexMin)} readOnly={!editable} autoFocusFirst={false} wrap>
        <PreferredTimeEditor view={view} zone={zone} sheet={mobile} onPick={pick} />
      </FieldRow>
      {editable
        ? <AutoSchedule view={view} schedule={schedule} />
        : <FieldRow {...row("auto")} label="Auto-schedule" value={view.autoSchedule ? "On" : "Off"} readOnly>{null}</FieldRow>}
      <PlannedLine view={view} schedule={schedule} editable={editable} />
      <DeadlineState view={view} mayFix={mayFix} />
      {/* Auto-scheduling on and nothing else (plan call C25); the Planned line has its own Schedule it. */}
      <CalendarAction view={view} saving={schedule.saving} onAdd={editable && !view.planned ? () => schedule.save({ autoSchedule: true }) : undefined} />
    </>
  )
}

/** `children` are the start and due date rows, which every viewer has. */
export function ScheduleGroup({ detail, children }: { detail: WorkItemDetailWire; children: React.ReactNode }) {
  const schedule = useTodoSchedule(detail, useCalendarEnabled())
  return (
    <>
      <RailKicker later aside={schedule.view && <State view={schedule.view} />}>Schedule</RailKicker>
      <div data-testid="rail-schedule" aria-busy={schedule.pending || undefined}>
        {children}
        {schedule.pending && <FieldsPending detail={detail} />}
        {schedule.view && <Fields detail={detail} view={schedule.view} schedule={schedule} />}
        {schedule.error && <InlineMessage level="error" size="caption" className="mt-1 text-[11.5px]">{schedule.error}</InlineMessage>}
      </div>
    </>
  )
}
