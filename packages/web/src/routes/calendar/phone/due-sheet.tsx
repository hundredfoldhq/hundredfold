import { useRef } from "react"
import { useNavigate } from "react-router-dom"
import type { CalendarWire, DeadlineWire } from "@/lib/calendar-api"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Check, Flag, Repeat, TriangleAlert } from "@/components/ui/icon"
import { boardLook } from "../board"
import { Anchored } from "../detail/anchored"
import { EventDetail } from "../detail/event-detail"
import { anyTimeOf, type AnyTimeEntry } from "../grid/day-extras"
import { useEmployeeNamer } from "../use-employee-namer"
import { useOpenRepeat } from "../grid/preview-card"
import { dueTime } from "../grid/strip-chips"
import { DEADLINE_STATE } from "../labels"
import { dueOrder, isLate, type DayModel } from "../model"
import { ruleText } from "../series/series-text"
import { clock, dayFull, zoned } from "../time"
import { useSeries } from "../use-series"

const listed = (words: string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`)

/** `Studio, by 16:00, will miss. Planned 10:45 and 13:30`. */
function dueLine(deadline: DeadlineWire, day: DayModel, data: CalendarWire, zone: string): string {
  const time = dueTime(deadline, zone)
  const planned = data.blocks.filter((block) => block.todoId === deadline.todoId && zoned(block.start, zone).day === day.day).map((block) => clock(zoned(block.start, zone).minute)).sort()
  const said = [boardLook(data, deadline.board, deadline.project).said, time && `by ${time}`, isLate(deadline) && DEADLINE_STATE[deadline.state!].toLowerCase()].filter(Boolean).join(", ")
  return [said || "Due that day", planned.length > 0 && `Planned ${listed(planned)}`].filter(Boolean).join(". ")
}

function RepeatRow({ entry, owner, line }: { entry: Extract<AnyTimeEntry, { kind: "preview" }>; owner: string | undefined; line: string }) {
  const row = useRef<HTMLButtonElement>(null)
  const { open, disabled } = useOpenRepeat(owner, true, entry.preview.seriesId, row)
  return <button ref={row} type="button" className="cal-mi" disabled={disabled} onClick={open}><Repeat size={20} aria-hidden /><span><b>{entry.title}</b><small>{line}</small></span></button>
}

/** An event that lasts all day, opening what can be done about it. */
function EventRow({ entry, data, owner, line }: { entry: Extract<AnyTimeEntry, { kind: "event" }>; data: CalendarWire; owner: string | undefined; line: string }) {
  return (
    <Anchored
      sheet label={entry.title}
      trigger={<button type="button" className="cal-mi" data-testid="all-day-event"><b className="cal-dot mx-1.5" data-event="" aria-hidden /><span><b>{entry.title}</b><small>{line}</small></span></button>}
    >
      {(close) => <EventDetail event={entry.event} owner={owner} calendarZone={data.timeZone} sheet onClose={close} />}
    </Anchored>
  )
}

interface SheetProps { day: DayModel; data: CalendarWire; owner: string | undefined; zone: string; onClose: () => void }

/** Everything a tap on a phone's two rows opens: all that is due that day, and all that can happen at any time of it. */
export function DueSheet({ day, data, owner, zone, onClose }: SheetProps) {
  const navigate = useNavigate()
  const series = useSeries(owner).data ?? []
  const due = dueOrder(day.deadlines)
  const any = anyTimeOf(day, data, series, useEmployeeNamer())
  const open = (todoId: string) => { onClose(); void navigate(`/todos/${encodeURIComponent(todoId)}`) }
  const anyLine = (entry: AnyTimeEntry) => {
    const rule = entry.kind === "preview" ? series.find((one) => one.id === entry.preview.seriesId)?.rule : undefined
    return [entry.board.said, entry.kind === "event" ? "All day" : entry.said ?? (rule ? ruleText(rule).toLowerCase() : "Repeating")].filter(Boolean).join(", ")
  }
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent placement="sheet-bottom" showCloseButton={false} className="cal cal-sheet !gap-0">
        <DialogTitle className={due.length > 0 ? "cal-sheet__h" : "sr-only"}>{due.length > 0 ? `Due ${dayFull(day.day)}` : dayFull(day.day)}</DialogTitle>
        {due.map((deadline) => {
          const Icon = isLate(deadline) ? TriangleAlert : Flag
          return (
            <button key={deadline.todoId} type="button" className="cal-mi" data-late={isLate(deadline) ? "" : undefined} onClick={() => open(deadline.todoId)}>
              <Icon size={20} aria-hidden /><span><b>{deadline.title}</b><small>{dueLine(deadline, day, data, zone)}</small></span>
            </button>
          )
        })}
        {any.length > 0 && <h3 className="cal-sheet__h">Any time that day</h3>}
        {any.map((entry) => {
          if (entry.kind === "preview") return <RepeatRow key={entry.key} entry={entry} owner={owner} line={anyLine(entry)} />
          if (entry.kind === "event") return <EventRow key={entry.key} entry={entry} data={data} owner={owner} line={anyLine(entry)} />
          return <button key={entry.key} type="button" className="cal-mi" onClick={() => open(entry.todoId)}>{entry.kind === "todo" && entry.done ? <Check size={20} aria-hidden /> : <Repeat size={20} aria-hidden />}<span><b>{entry.title}</b><small>{anyLine(entry)}</small></span></button>
        })}
      </DialogContent>
    </Dialog>
  )
}
