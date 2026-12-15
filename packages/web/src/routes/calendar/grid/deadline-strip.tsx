import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BusyWire, DeadlineWire } from "@/lib/calendar-api"
import { Flag, Moon } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { cn } from "@/lib/utils"
import { BusyEditor } from "../editors/busy-editor"
import { DEADLINE_STATE, deadlineHeading } from "../labels"
import type { DayModel } from "../model"

const LATE = new Set(["will_miss", "missed"])

function tint(deadline: DeadlineWire): string {
  if (LATE.has(deadline.state ?? "") || deadline.kind === "hard") return "bg-[var(--danger-soft)] border-[color-mix(in_oklab,var(--danger)_40%,transparent)]"
  if (deadline.state === "at_risk") return "bg-[var(--fill-tertiary)] border-[var(--warning)]"
  return "bg-[var(--fill-tertiary)] border-[var(--separator)]"
}

/** One "Deadline: <title>" of a day's strip (FR-004). */
export function DeadlineChip({ deadline }: { deadline: DeadlineWire }) {
  const zone = useTimeZone()
  const navigate = useNavigate()
  const heading = deadlineHeading(deadline, zone)
  const state = deadline.state && deadline.state !== "on_track" ? DEADLINE_STATE[deadline.state] : ""
  const label = [`${heading}: ${deadline.title}`, deadline.todoId, deadline.kind === "hard" && "Hard deadline", state].filter(Boolean).join(", ")
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-testid="deadline-chip"
      onClick={() => void navigate(`/todos/${encodeURIComponent(deadline.todoId)}`)}
      className={cn("focus-outline block w-full min-w-0 rounded-[var(--radius-sm)] border px-2 py-0.5 text-left outline-none max-[700px]:min-h-11", tint(deadline))}
    >
      <span className="flex items-center gap-1 text-[11px] font-semibold text-[var(--text-secondary)]">
        <Flag size={11} aria-hidden className="flex-none" />
        <span className="truncate">{heading}</span>
        {deadline.kind === "hard" && <span className="flex-none rounded-full bg-[var(--fill-primary)] px-1.5 text-[var(--text-primary)]">Hard</span>}
      </span>
      <span className="block truncate text-[12px] text-[var(--text-primary)]">{deadline.title}</span>
      {state && <span className="block truncate text-[11px] font-semibold text-[var(--text-primary)]">{state}</span>}
    </button>
  )
}

/** A whole day blocked out, named where it can be changed. */
function TimeOffChip({ busy, zone, owner, sheet }: { busy: BusyWire; zone: string; owner: string | undefined; sheet: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setEditing(true)} className="focus-outline flex w-full min-w-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--separator)] bg-[var(--fill-tertiary)] px-2 py-0.5 text-left text-[12px] text-[var(--text-primary)] outline-none max-[700px]:min-h-11">
        <Moon size={11} aria-hidden className="flex-none" />
        <span className="truncate">{busy.title}</span>
      </button>
      {editing && <BusyEditor busy={busy} owner={owner} zone={zone} sheet={sheet} onClose={() => setEditing(false)} />}
    </>
  )
}

/** The top of a day: its deadlines, and any time off. */
export function Strip({ day, calendarZone, owner, sheet }: { day: DayModel; calendarZone: string; owner: string | undefined; sheet: boolean }) {
  return (
    <>
      {day.timeOff.map((busy) => <TimeOffChip key={busy.id} busy={busy} zone={calendarZone} owner={owner} sheet={sheet} />)}
      {day.deadlines.map((deadline) => <DeadlineChip key={deadline.todoId} deadline={deadline} />)}
    </>
  )
}
