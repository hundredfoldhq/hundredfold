import { useState } from "react"
import { Button } from "@/components/ui/button"
import { CalendarClock } from "@/components/ui/icon"
import type { PlannedWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { formatMinutes } from "./duration"
import { blockText } from "./planned-text"
import type { useTodoSchedule } from "./use-todo-schedule"

/* A Todo's Planned line: whether it is on the calendar, and when. It is a panel of its own, apart from Start after and
 * Due, which limit the plan and are not the plan (plan call C62). The gateway decides what a reader may be told: with
 * no calendar to read, it says only what is about the Todo, or nothing. */

type Schedule = ReturnType<typeof useTodoSchedule>

function Blocks({ planned }: { planned: Extract<PlannedWire, { state: "planned" }> }) {
  const [open, setOpen] = useState(false)
  const [next, ...more] = planned.blocks
  if (!next) return null
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid="rail-planned-blocks">
      <p className="font-semibold tabular-nums text-[var(--text-primary)]">
        {planned.atFixedTime && <span className="mr-1 font-normal text-[var(--text-secondary)]">At its fixed time:</span>}
        {blockText(next, planned.timeZone)}
      </p>
      {more.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          data-testid="rail-planned-more"
          onClick={() => setOpen(!open)}
          className="focus-outline w-fit rounded-[var(--radius-sm)] text-left text-[12px] text-[var(--text-secondary)] underline-offset-2 hover:underline max-[700px]:min-h-11"
        >
          {open ? "Hide" : `and ${more.length} more`}
        </button>
      )}
      {open && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 tabular-nums text-[var(--text-secondary)]" data-testid="rail-planned-all">
          {more.map((block) => <li key={block.id}>{blockText(block, planned.timeZone)}</li>)}
        </ul>
      )}
      {planned.atFixedTime && <p className="text-[12px] text-[var(--text-tertiary)]">Change it under Fixed time.</p>}
      {planned.rest && (
        <p className="text-[12px] text-[var(--text-tertiary)]" data-testid="rail-planned-rest">
          {formatMinutes(planned.rest.min)} not placed: {planned.rest.text}
        </p>
      )}
    </div>
  )
}

function Actions({ view, schedule, planned, editable }: { view: TodoScheduleWire; schedule: Schedule; planned: PlannedWire; editable: boolean }) {
  // Remove takes what has not started, and a Todo at its fixed time changes that time instead.
  const remove = editable && planned.state === "planned" && planned.removable > 0 && !planned.atFixedTime
  // Auto-schedule is off, and only the Todo's own time could put it on the calendar.
  const again = editable && !view.autoSchedule && view.fixedStart === null
  if (!remove && !again) return null
  const button = (testId: string, label: string, patch: Parameters<Schedule["save"]>[0]) => (
    <Button variant="secondary" size="sm" disabled={schedule.saving} data-testid={testId} className="max-[700px]:!h-11" onClick={() => schedule.save(patch)}>
      {label}
    </Button>
  )
  return (
    <div className="flex flex-wrap gap-1.5">
      {remove && button("rail-planned-remove", "Remove from calendar", { removeFromCalendar: true })}
      {again && button("rail-planned-schedule", "Schedule it", { autoSchedule: true })}
    </div>
  )
}

function Undo({ undo }: { undo: NonNullable<Schedule["undo"]> }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-secondary)]" data-testid="rail-planned-undo">
      {undo.text}.
      <button
        type="button" disabled={undo.running} onClick={undo.run}
        className="focus-outline rounded-[var(--radius-sm)] font-semibold text-[var(--accent)] hover:underline max-[700px]:min-h-11"
      >
        Undo
      </button>
    </p>
  )
}

export function PlannedLine({ view, schedule, editable }: { view: TodoScheduleWire; schedule: Schedule; editable: boolean }) {
  const planned = view.planned
  if (!planned) return null
  return (
    <div
      data-testid="rail-planned"
      className="my-2 flex flex-col gap-1.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] px-2.5 py-2 text-[length:var(--text-subheadline)]"
    >
      <div className="flex items-start gap-2">
        <CalendarClock size={14} aria-hidden className="mt-0.5 flex-none text-[var(--text-tertiary)]" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[length:var(--text-footnote)] font-semibold text-[var(--text-tertiary)]">Planned</span>
          {planned.state === "planned"
            ? <Blocks planned={planned} />
            : (
              <p data-testid="rail-planned-none" className="text-[var(--text-primary)]">
                <span className="font-semibold">Not scheduled</span>
                <span className="text-[var(--text-secondary)]">: {planned.text}</span>
              </p>
            )}
        </div>
      </div>
      <Actions view={view} schedule={schedule} planned={planned} editable={editable} />
      {schedule.undo && <Undo undo={schedule.undo} />}
    </div>
  )
}
