import { useNavigate } from "react-router-dom"
import type { DeadlineWire } from "@/lib/calendar-api"
import { Flag } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { Strip } from "../grid/deadline-strip"
import { deadlineDay, hasAllDay, type DayModel } from "../model"
import { dayShort } from "../time"

/** The day's deadlines at the top, or when the next one is. */
export function DeadlineCard({ day, upcoming, calendarZone, owner, sheet }: {
  day: DayModel
  upcoming: DeadlineWire[]
  calendarZone: string
  owner: string | undefined
  sheet: boolean
}) {
  const zone = useTimeZone()
  const navigate = useNavigate()
  if (day.deadlines.length > 0 || hasAllDay(day)) {
    return <div className="flex flex-col gap-1"><Strip day={day} calendarZone={calendarZone} owner={owner} sheet={sheet} /></div>
  }
  const next = upcoming
    .filter((deadline) => deadlineDay(deadline, zone) > day.day)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))[0]
  return (
    <button
      type="button"
      disabled={!next}
      onClick={() => next && void navigate(`/todos/${encodeURIComponent(next.todoId)}`)}
      className="focus-outline flex min-h-11 w-full min-w-0 items-center gap-2 rounded-[var(--radius-lg)] bg-surface-secondary px-3 py-1.5 text-left outline-none"
    >
      <Flag size={14} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold text-[var(--text-primary)]">{day.isToday ? "No deadlines today" : "No deadlines"}</span>
        {next && <span className="block truncate text-[12px] text-[var(--text-secondary)]">Next: {dayShort(deadlineDay(next, zone))} · {next.todoId} {next.title}</span>}
      </span>
    </button>
  )
}
