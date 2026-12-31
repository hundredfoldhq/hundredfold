import { forwardRef, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { CalendarWire, DeadlineWire } from "@/lib/calendar-api"
import { Ban, Check, Flag, Repeat, TriangleAlert } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { boardLook, boardProps } from "../board"
import { Anchored } from "../detail/anchored"
import { EventDetail } from "../detail/event-detail"
import { DEADLINE_STATE, deadlineHeading } from "../labels"
import { isLate } from "../model"
import { clock, zoned } from "../time"
import { cardText } from "./card-text"
import type { AnyTimeEntry } from "./day-extras"
import { useOpenRepeat } from "./preview-card"

/* The things in the two rows over the hours, Due and Any time. */

export const dueTime = (deadline: DeadlineWire, zone: string): string => (deadline.dateOnly ? "" : clock(zoned(deadline.dueAt, zone).minute))

/** What a deadline says beside its title when there is room: its time, and in words that it will be missed. */
export function dueWords(deadline: DeadlineWire, zone: string): string {
  const late = isLate(deadline) && DEADLINE_STATE[deadline.state!].toLowerCase()
  return [dueTime(deadline, zone), late].filter(Boolean).join(", ")
}

/** A deadline's face: plain words and a flag. Only one that will be missed is red, with a triangle. */
export function DueFace({ deadline, roomy, size = 12 }: { deadline: DeadlineWire; roomy: boolean; size?: number }) {
  const zone = useTimeZone()
  const Icon = isLate(deadline) ? TriangleAlert : Flag
  const words = roomy && dueWords(deadline, zone)
  return (
    <>
      <Icon size={size} aria-hidden />
      <span>{deadline.title}</span>
      {words && <em>{words}</em>}
    </>
  )
}

const lateFlag = (deadline: DeadlineWire) => (isLate(deadline) ? "" : undefined)

/** A deadline, which opens its Todo (FR-004). */
export function DueChip({ deadline, data, roomy }: { deadline: DeadlineWire; data: Pick<CalendarWire, "boards">; roomy: boolean }) {
  const zone = useTimeZone()
  const navigate = useNavigate()
  const state = deadline.state && deadline.state !== "on_track" ? DEADLINE_STATE[deadline.state] : ""
  const label = [
    `${deadlineHeading(deadline, zone)}: ${deadline.title}`, boardLook(data, deadline.board, deadline.project).said, deadline.todoId, deadline.kind === "hard" && "Hard deadline", state,
  ].filter(Boolean).join(", ")
  return (
    <button type="button" aria-label={label} title={label} data-testid="deadline-chip" data-late={lateFlag(deadline)} className="cal-due" onClick={() => void navigate(`/todos/${encodeURIComponent(deadline.todoId)}`)}>
      <DueFace deadline={deadline} roomy={roomy} />
    </button>
  )
}

/** The same on a phone, where the rows are one button and nothing in them is pressed by itself. */
export const DueLine = ({ deadline }: { deadline: DeadlineWire }) => (
  <span className="cal-due" data-testid="deadline-chip" data-late={lateFlag(deadline)}><DueFace deadline={deadline} roomy size={14} /></span>
)

const isDoneEntry = (entry: AnyTimeEntry): boolean => entry.kind === "todo" && entry.done === true
const isDropped = (entry: AnyTimeEntry): boolean => entry.kind === "todo" && entry.dropped === true

function Icon({ entry, size }: { entry: AnyTimeEntry; size: number }) {
  if (entry.kind === "event") return null
  if (isDropped(entry)) return <Ban size={size} aria-hidden />
  return isDoneEntry(entry) ? <Check size={size} aria-hidden /> : <Repeat size={size} aria-hidden />
}

const anyProps = (entry: AnyTimeEntry) => ({
  className: "cal-any", ...boardProps(entry.board), "data-real": entry.kind === "todo" || entry.kind === "start" ? "" : undefined, "data-event": entry.kind === "event" ? "" : undefined,
  "data-done": isDoneEntry(entry) ? "" : undefined, "data-dropped": isDropped(entry) ? "" : undefined,
})

/** A chip's words: its title, and of one that was dropped what it was skipped for, as far as there is room. */
const ChipWords = ({ entry }: { entry: AnyTimeEntry }) => <><span>{entry.title}</span>{isDropped(entry) && <em>{entry.said}</em>}</>

export const AnyTimeFace = ({ entry }: { entry: AnyTimeEntry }) => <span {...anyProps(entry)}><Icon entry={entry} size={14} /><ChipWords entry={entry} /></span>

/** As a row of a phone's list, which has no hour to say. A list that says what each row is in its first column (`column`) does not say it again under the title. */
function RowFace({ entry, column }: { entry: AnyTimeEntry; column?: string }) {
  const said = [entry.board.said, column === undefined ? (entry.kind === "event" ? "All day" : entry.said ?? "Any time") : entry.kind === "event" ? undefined : entry.said].filter(Boolean).join(" · ")
  // Only the title is struck through: what it was skipped for is to be read.
  const title = isDropped(entry) ? <span className="block" data-dropped="">{entry.title}</span> : entry.title
  return <><i>{column}</i><b className="cal-dot" data-event={entry.kind === "event" ? "" : undefined} data-personal={entry.board.personal ? "" : undefined} aria-hidden /><span>{title}{said && <small>{said}</small>}</span></>
}

const Chip = forwardRef<HTMLButtonElement, React.ComponentProps<"button"> & { entry: AnyTimeEntry; row?: boolean; column?: string }>(function Chip({ entry, row, column, ...props }, ref) {
  const label = [entry.title, entry.board.said, entry.words].filter(Boolean).join(", ")
  const testId = entry.kind === "event" ? "all-day-event" : "any-time-line"
  if (row) return <button ref={ref} type="button" aria-label={label} data-testid={testId} className="cal-pl__r" style={boardProps(entry.board).style} {...props}><RowFace entry={entry} column={column} /></button>
  return (
    <button ref={ref} type="button" aria-label={label} title={label} data-testid={testId} {...anyProps(entry)} {...props}>
      <Icon entry={entry} size={12} />
      <ChipWords entry={entry} />
    </button>
  )
})

interface AnyChipProps { data: CalendarWire; owner: string | undefined; sheet: boolean; row?: boolean; /** What the row is called in its first column, in a list that has one. */ column?: string }

function PreviewChip({ entry, owner, sheet, row, column }: AnyChipProps & { entry: Extract<AnyTimeEntry, { kind: "preview" }> }) {
  const chip = useRef<HTMLButtonElement>(null)
  const { open, disabled } = useOpenRepeat(owner, sheet, entry.preview.seriesId, chip)
  return <Chip ref={chip} entry={entry} row={row} column={column} disabled={disabled} onClick={open} />
}

function EventChip({ entry, data, owner, sheet, row, column }: AnyChipProps & { entry: Extract<AnyTimeEntry, { kind: "event" }> }) {
  const [open, setOpen] = useState(false)
  return (
    <Anchored sheet={sheet} label={cardText({ kind: "external", key: entry.key, start: 0, end: 0, external: entry.event }, data).title} side="bottom" trigger={<Chip entry={entry} row={row} column={column} />} open={open} onOpenChange={setOpen}>
      {(close) => <EventDetail event={entry.event} owner={owner} calendarZone={data.timeZone} sheet={sheet} onClose={close} />}
    </Anchored>
  )
}

/** One thing that has no hour, opening what it is: a repeat, a Todo or an event. */
export function AnyTimeChip({ entry, ...props }: AnyChipProps & { entry: AnyTimeEntry }) {
  const navigate = useNavigate()
  if (entry.kind === "preview") return <PreviewChip entry={entry} {...props} />
  if (entry.kind === "event") return <EventChip entry={entry} {...props} />
  return <Chip entry={entry} row={props.row} column={props.column} onClick={() => void navigate(`/todos/${encodeURIComponent(entry.todoId)}`)} />
}
