import { Link, useNavigate } from "react-router-dom"
import { openTabFromLink } from "@/components/nav-surface"
import { Button } from "@/components/ui/button"
import { CalendarClock, CheckCircle, TriangleAlert } from "@/components/ui/icon"
import type { BlockWire, FixWire } from "@/lib/calendar-api"
import type { TodoScheduleWire } from "@/lib/todo-schedule-api"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { setCalendarUi } from "@/routes/calendar/calendar-store"
import { QuickFixes } from "@/routes/calendar/detail/quick-fixes"
import { DEADLINE_STATE } from "@/routes/calendar/labels"
import { zoned } from "@/routes/calendar/time"
import { useCalendar, useToday } from "@/routes/calendar/use-calendar"
import { useReadsCalendar } from "./use-reads-calendar"

/**
 * The next block of the Todo still to come on its calendar, else one of today's already gone. The fields name the first, so the
 * whole calendar is read only when they have none. One with no id is a fixed time the calendar has yet to make a block of, and
 * one may have ended since the fields were read, on a page left open.
 */
function useFirstBlock(view: TodoScheduleWire): Pick<BlockWire, "id" | "start"> | undefined {
  const { today, now, zone } = useToday()
  const reads = useReadsCalendar(view.owner)
  const planned = reads && view.planned?.state === "planned" ? view.planned.blocks.find((block) => block.id !== "" && Date.parse(block.end) > now) : undefined
  const read = useCalendar(view.owner, today, reads && !planned)
  if (planned) return planned
  const own = (read.data?.blocks ?? []).filter((block) => block.todoId === view.todoId).sort((a, b) => a.start.localeCompare(b.start))
  // The read reaches a week back, and a block from before today is history.
  return own.find((block) => Date.parse(block.end) > now) ?? own.find((block) => zoned(block.start, zone).day === today)
}

/** The deadline's state in words, why it is at risk, and those of the placer's ways out this person may take (FR-032, FR-033). */
export function DeadlineState({ view, mayFix }: { view: TodoScheduleWire; mayFix: (fix: FixWire) => boolean }) {
  if (!view.deadlineState) return null
  const late = view.deadlineState !== "on_track"
  const Icon = late ? TriangleAlert : CheckCircle
  return (
    <div data-testid="rail-deadline-state" className="my-1 flex flex-col gap-1.5">
      <p className="flex min-h-[34px] items-center justify-between gap-2 text-[length:var(--text-subheadline)]">
        <span className="text-[var(--text-tertiary)]">Deadline</span>
        <span className={`inline-flex items-center gap-1 rounded-full px-2 text-[12px] font-semibold text-[var(--text-primary)] ${late ? "bg-[var(--danger-soft)]" : "bg-[var(--fill-tertiary)]"}`}>
          <Icon size={12} aria-hidden />
          {DEADLINE_STATE[view.deadlineState]}
        </span>
      </p>
      {late && view.riskReason && <p className="text-[12px] text-[var(--text-secondary)]">{view.riskReason}</p>}
      {late && <QuickFixes todoId={view.todoId} allow={mayFix} />}
    </div>
  )
}

/**
 * Once the Todo holds a block, its rail opens the calendar on it (call C25); until then it offers to add it, which
 * turns auto-scheduling on and nothing else: the gateway owns the default estimate (FR-013). With no `onAdd` it is not
 * this person's to add.
 */
export function CalendarAction({ view, saving, onAdd }: { view: TodoScheduleWire; saving: boolean; onAdd?: () => void }) {
  const block = useFirstBlock(view)
  const navigate = useNavigate()
  const { zone } = useToday()
  if (!block) {
    if (view.autoSchedule || !onAdd) return null
    return (
      <Button variant="secondary" size="sm" disabled={saving} onClick={onAdd} data-testid="rail-add-to-calendar" className="mt-1.5 w-full max-[700px]:!h-11">
        <CalendarClock aria-hidden />
        Add to calendar
      </Button>
    )
  }
  const show = () => setCalendarUi({
    anchor: zoned(block.start, zone).day,
    focusBlock: block.id,
    owner: view.owner === "@operator" ? undefined : view.owner,
  })
  return (
    <Button asChild variant="secondary" size="sm" className="mt-1.5 w-full max-[700px]:!h-11">
      <Link
        to={CALENDAR_TAB_HREF}
        data-testid="rail-open-in-calendar"
        onClick={(event) => {
          show()
          openTabFromLink(event, () => void navigate("/calendar"))
        }}
      >
        <CalendarClock aria-hidden />
        Open in calendar
      </Link>
    </Button>
  )
}
