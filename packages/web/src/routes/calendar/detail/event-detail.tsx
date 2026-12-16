import { useEffect, useRef } from "react"
import { useNavigate } from "react-router-dom"
import { eventRef, makeEventTodo, setEventIgnored, unlinkEventTodo, type EventRef } from "@/lib/calendar-events-api"
import { patchBlock, type ExternalWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Check, ExternalLink, Eye, EyeOff, ListTodo, Unlink } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { when } from "../labels"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { dayShort, zoned } from "../time"
import { useCalendarWrite } from "../use-calendar"
import { ActionList, type BlockAction } from "./action-list"

export interface EventDetailProps {
  event: ExternalWire
  owner: string | undefined
  /** The zone an all-day event's days are kept in. */
  calendarZone: string
  sheet: boolean
  onClose: () => void
}

/** An all-day event ends as its last day does: the instant is the next day's first. */
function eventWhen(event: ExternalWire, zone: string, calendarZone: string): string {
  if (!event.allDay) return when(event, zone)
  const first = zoned(event.start, calendarZone).day
  const last = zoned(Date.parse(event.end) - 1, calendarZone).day
  return `${first === last ? dayShort(first) : `${dayShort(first)} – ${dayShort(last)}`} · All day`
}

/** What the event does to the plan. Linked, its Todo holds the time, and the two follow each other. */
function noteOn(event: ExternalWire): string | null {
  if (event.todoId) {
    return event.editable
      ? "The event and the Todo follow each other: a new time or title on one reaches the other at the next sync."
      : "Its time follows Google: you can't change this event there, so the Todo's time can't be changed here."
  }
  if (event.busy === false) return "It is marked free in Google, so it takes no time from your work."
  if (event.calendarIgnored) return "Its calendar is ignored in your calendar settings, so its time is free for work."
  return event.ignored ? "Ignored: its time is free for work." : null
}

type Write = ReturnType<typeof useCalendarWrite>

const lengthOf = (event: ExternalWire): number => Math.round((Date.parse(event.end) - Date.parse(event.start)) / 60_000)

/** Done, as it is on a block: the whole of its time counts. The Todo's time is held by a block this event stands in for. */
function doneAction(event: ExternalWire, write: Write): BlockAction | null {
  if (event.title === undefined || !event.todoId || !event.blockId || (event.doneMin ?? 0) >= lengthOf(event)) return null
  const { blockId } = event
  return { icon: Check, label: "Mark done", hint: `Counts the full ${formatMinutes(lengthOf(event))}`, run: () => write.run(() => patchBlock(blockId, { doneMin: lengthOf(event) })) }
}

function todoAction(event: ExternalWire, ref: EventRef, write: Write): BlockAction | null {
  // With no title it is a Todo's event whose Todo this person may not read: not theirs to make one of, or unlink.
  if (event.title === undefined) return null
  if (event.todoId) {
    const hint = `${event.todoId} and the event stay, and stop following each other`
    return { icon: Unlink, label: "Unlink", hint, run: () => write.run(() => unlinkEventTodo(ref)) }
  }
  if (event.allDay) return null
  return { icon: ListTodo, label: "Make a Todo", hint: "On your personal board, with the event's title and time", run: () => write.run(() => makeEventTodo(ref)) }
}

/** Nothing to ignore where it holds no time: its Todo does, Google shows it free, or its whole calendar is ignored. */
function ignoreAction(event: ExternalWire, ref: EventRef, write: Write): BlockAction | null {
  if (event.todoId || event.busy === false || event.calendarIgnored) return null
  const run = () => write.run(() => setEventIgnored(ref, !event.ignored))
  return event.ignored
    ? { icon: Eye, label: "Stop ignoring", hint: "Its time counts as busy again", run }
    : { icon: EyeOff, label: "Ignore", hint: "It stays in Google, and its time is free for work", run }
}

/** Only what this event allows, and nothing on a calendar whose events this person may not read. */
const actionsOn = (event: ExternalWire, ref: EventRef | null, write: Write): BlockAction[] =>
  [doneAction(event, write), ...(ref ? [todoAction(event, ref, write), ignoreAction(event, ref, write)] : [])].filter((action) => action !== null)

/** An action that changes what the event is takes its own button away. Focus then stays here, so Escape still closes this. */
function useKeptFocus(state: string) {
  const ref = useRef<HTMLDivElement>(null)
  const was = useRef(state)
  useEffect(() => {
    if (was.current === state) return
    was.current = state
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus()
  }, [state])
  return ref
}

const SAID = "text-[12px] text-[var(--text-secondary)]"

/** What the event does to the plan, how much of it is done, and why a Todo cannot be made of it. */
function Notes({ event, note }: { event: ExternalWire; note: string | null }) {
  const done = event.todoId && event.blockId && (event.doneMin ?? 0) >= lengthOf(event)
  return (
    <>
      {note && <p className={SAID}>{note}</p>}
      {done && <p className={SAID}>Done: {formatMinutes(lengthOf(event))} counted</p>}
      {event.allDay && !event.todoId && <p className={SAID}>An all-day event has no time for a Todo to take.</p>}
    </>
  )
}

/** One event read from Google: what it is, what it does to the plan, and what its owner can do with it (FR-064, FR-069). */
export function EventDetail({ event, owner, calendarZone, sheet, onClose }: EventDetailProps) {
  const zone = useTimeZone()
  const navigate = useNavigate()
  const write = useCalendarWrite(event.todoId)
  const note = noteOn(event)
  const ref = useKeptFocus(`${event.todoId ?? ""} ${event.ignored} ${event.doneMin ?? 0}`)
  const openTodo = () => { onClose(); void navigate(`/todos/${encodeURIComponent(event.todoId!)}`) }
  return (
    <div ref={ref} tabIndex={-1} className="flex flex-col gap-2.5 outline-none" data-testid="event-detail">
      <div className="min-w-0">
        <p className="text-[11.5px] text-[var(--text-secondary)]">{["Google Calendar", event.todoId].filter(Boolean).join(" · ")}</p>
        <h3 className="break-words text-[15px] font-semibold text-[var(--text-primary)]">{event.title === undefined ? "Busy" : event.title.trim() || "(No title)"}</h3>
        <p className="text-[12px] tabular-nums text-[var(--text-secondary)]">{eventWhen(event, zone, calendarZone)}</p>
      </div>
      <Notes event={event} note={note} />
      <ActionList actions={actionsOn(event, eventRef(event, owner), write)} sheet={sheet} disabled={write.pending} />
      {event.todoId && (
        <Button variant="secondary" onClick={openTodo} className="w-full max-[700px]:!h-11">
          <ExternalLink aria-hidden />
          Open Todo
        </Button>
      )}
      {write.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{write.error}</p>}
    </div>
  )
}
