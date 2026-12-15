import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BusyWire, DeadlineWire, ExternalWire } from "@/lib/calendar-api"
import { ChevronDown, Flag, Globe, Moon } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { cn } from "@/lib/utils"
import { Anchored } from "../detail/anchored"
import { EventDetail } from "../detail/event-detail"
import { BusyEditor } from "../editors/busy-editor"
import { DEADLINE_STATE, deadlineHeading, UNTITLED } from "../labels"
import { foldDeadlines, type DayModel } from "../model"
import { dayLong } from "../time"
import { eventSub } from "./card-text"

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

const ALL_DAY = "focus-outline flex w-full min-w-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--separator)] bg-[var(--fill-tertiary)] px-2 py-0.5 text-left text-[12px] text-[var(--text-primary)] outline-none max-[700px]:min-h-11"

/** An event that covers the day. */
function AllDayEvent({ event, calendarZone, owner, sheet }: { event: ExternalWire; calendarZone: string; owner: string | undefined; sheet: boolean }) {
  const title = event.title ?? "Busy"
  const label = [title, "All day", eventSub(event)].join(", ")
  return (
    <Anchored
      sheet={sheet}
      label={title}
      side="bottom"
      trigger={(
        <button type="button" aria-label={label} title={label} data-testid="all-day-event" className={ALL_DAY}>
          <Globe size={11} aria-hidden className="flex-none" />
          <span className="truncate">{title}</span>
        </button>
      )}
    >
      {(close) => <EventDetail event={event} owner={owner} calendarZone={calendarZone} sheet={sheet} onClose={close} />}
    </Anchored>
  )
}

/** A whole day blocked out, named where it can be changed. */
function TimeOffChip({ busy, zone, owner, sheet }: { busy: BusyWire; zone: string; owner: string | undefined; sheet: boolean }) {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setEditing(true)} className={ALL_DAY}>
        <Moon size={11} aria-hidden className="flex-none" />
        <span className="truncate">{busy.title ?? UNTITLED}</span>
      </button>
      {editing && <BusyEditor busy={busy} owner={owner} zone={zone} sheet={sheet} onClose={() => setEditing(false)} />}
    </>
  )
}

/** A day's deadlines, with the ones that can wait behind a count. Opening it goes on to the first of them. */
function Deadlines({ day }: { day: DayModel }) {
  const [open, setOpen] = useState(false)
  const rest = useRef<HTMLDivElement>(null)
  const { shown, folded } = foldDeadlines(day.deadlines)
  useEffect(() => { if (open) rest.current?.querySelector("button")?.focus({ preventScroll: true }) }, [open])
  return (
    <>
      {shown.map((deadline) => <DeadlineChip key={deadline.todoId} deadline={deadline} />)}
      {folded.length > 0 && (
        <>
          {open && <div ref={rest} className="flex flex-col gap-1">{folded.map((deadline) => <DeadlineChip key={deadline.todoId} deadline={deadline} />)}</div>}
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "Show fewer" : `${folded.length} more`} deadlines, ${dayLong(day.day)}`}
            onClick={() => setOpen(!open)}
            className="focus-outline flex w-full min-w-0 items-center gap-1 rounded-[var(--radius-sm)] px-2 py-0.5 text-left text-[12px] font-semibold text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)] hover:text-[var(--text-primary)] pointer-coarse:min-h-11 max-[700px]:min-h-11"
          >
            <ChevronDown size={12} aria-hidden className={cn("flex-none", open && "rotate-180")} />
            <span className="truncate">{open ? "Show fewer" : `${folded.length} more`}</span>
          </button>
        </>
      )}
    </>
  )
}

/** The top of a day: its deadlines, and what covers the whole of it. */
export function Strip({ day, calendarZone, owner, sheet }: { day: DayModel; calendarZone: string; owner: string | undefined; sheet: boolean }) {
  return (
    <>
      {day.timeOff.map((busy) => <TimeOffChip key={busy.id} busy={busy} zone={calendarZone} owner={owner} sheet={sheet} />)}
      {day.allDay.map((event) => <AllDayEvent key={event.id} event={event} calendarZone={calendarZone} owner={owner} sheet={sheet} />)}
      <Deadlines key={day.day} day={day} />
    </>
  )
}
