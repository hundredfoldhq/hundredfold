import type { BlockWire, DeadlineWire } from "@/lib/calendar-api"
import { cn } from "@/lib/utils"
import { blockMinutes, isDayOff, isMovable, layoutLanes, restHours, type CalendarItem, type DayModel, type GridWindow } from "../model"
import { clock, clockRange, DAY_MIN, zoned } from "../time"
import { startDrag, useCalendarDrag, type DragSpec, type DropTarget } from "./drag"
import { ClosedHours } from "./closed-hours"
import { ItemCard, type ItemContext } from "./item-card"
import { SlotMark, type SlotApi } from "./slot-controller"

export interface ColumnProps extends ItemContext {
  day: DayModel
  window: GridWindow
  pxPerHour: number
  zone: string
  now: number
  onDrop: (spec: DragSpec, target: DropTarget) => void
  /** Choosing an empty stretch of the day (call C72). */
  slots: SlotApi
}

/** Hours outside the working day, and all of a day off: shaded, never hatched (hatching is blocked time). */
const SHADE = "bg-[color-mix(in_oklab,var(--foreground)_5%,transparent)]"

/** Where a stretch of the day sits in the column, as percentages of it. */
function band(window: GridWindow, start: number, end: number): React.CSSProperties {
  const span = window.end - window.start
  const from = Math.max(start, window.start)
  const to = Math.min(end, window.end)
  return { top: `${((from - window.start) / span) * 100}%`, height: `${(Math.max(0, to - from) / span) * 100}%` }
}

/** Which ends of a block this day holds: one that runs over midnight moves by its start and resizes by its end. */
const endsOn = (block: BlockWire, day: string, zone: string) => ({
  starts: zoned(block.start, zone).day === day,
  ends: zoned(Date.parse(block.end) - 1, zone).day === day,
})

/** The pointer handlers of a block that may be dragged: the card moves it, the edge below pulls its end. */
function dragOf(item: CalendarItem, { sheet, onDrop, zone, day: { day } }: ColumnProps) {
  if (sheet || item.kind !== "block" || !isMovable(item.block)) return undefined
  const block = item.block
  const spec = { id: block.id, todoId: block.todoId!, title: block.title ?? "Busy", length: blockMinutes(block) }
  const { starts, ends } = endsOn(block, day, zone)
  const move = (event: React.PointerEvent) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const grab = ((event.clientY - rect.top) / Math.max(1, rect.height)) * (item.end - item.start)
    const dragged: DragSpec = { ...spec, kind: "move", grab, was: { day, minute: item.start, length: spec.length } }
    startDrag(event, dragged, (target) => onDrop(dragged, target))
  }
  const resize = (event: React.PointerEvent) => {
    event.preventDefault()
    const dragged: DragSpec = { ...spec, kind: "resize", grab: item.start, was: { day, minute: item.start, length: item.end - item.start } }
    startDrag(event, dragged, (target) => onDrop(dragged, target))
  }
  return { move: starts ? move : undefined, resize: ends ? resize : undefined }
}

/** The shortest a card is drawn, so a title still reads. */
const MIN_PX = 20

/** Items as they are drawn: one too short to read takes the room of the shortest card, and lanes are laid out on
 *  that, so whatever follows it sits beside it and not over it. */
function drawn(items: CalendarItem[], pxPerHour: number) {
  const shortest = (MIN_PX / pxPerHour) * 60
  return items.map((item) => ({ start: item.start, end: Math.max(item.end, item.start + shortest), item }))
}

function Placed({ item, until, lane, lanes, ...props }: ColumnProps & { item: CalendarItem; until: number; lane: number; lanes: number }) {
  const { window, pxPerHour, day } = props
  const height = ((Math.min(item.end, window.end) - Math.max(item.start, window.start)) / 60) * pxPerHour
  const drag = dragOf(item, props)
  return (
    <div
      className="group absolute px-px pb-px"
      style={{ ...band(window, item.start, until), left: `${(lane / lanes) * 100}%`, width: `${100 / lanes}%` }}
      data-testid={`cal-item-${item.key}`}
      data-cal-item=""
      data-day={day.day}
    >
      <ItemCard {...props} item={item} compact={height < 40} time={height >= 56} className={cn("h-full", drag?.move && "cursor-grab")} onPointerDown={drag?.move} />
      {drag?.resize && height >= 30 && (
        <div aria-hidden data-testid={`resize-${item.key}`} onPointerDown={drag.resize} className="absolute inset-x-2 bottom-0 flex h-2 cursor-ns-resize items-end justify-center opacity-0 group-hover:opacity-100">
          <span className="h-0.5 w-6 rounded-full bg-[var(--fill-primary)]" />
        </div>
      )}
    </div>
  )
}

/** A timed deadline's mark in the grid (FR-004). */
function DeadlineMark({ deadline, window, zone }: { deadline: DeadlineWire; window: GridWindow; zone: string }) {
  const { minute } = zoned(deadline.dueAt, zone)
  if (minute < window.start || minute > window.end) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 border-t-2 border-dashed border-[var(--danger)]" style={{ top: band(window, minute, minute).top }} data-testid="deadline-mark">
      <span className="absolute right-0 top-0 rounded-bl-[6px] bg-[var(--bg)] px-1 text-[11px] font-semibold text-[var(--text-primary)]">{deadline.todoId} due {clock(minute)}</span>
    </div>
  )
}

function Ghost({ day, window }: Pick<ColumnProps, "day" | "window">) {
  const drag = useCalendarDrag()
  const target = drag?.target
  if (!drag || target?.day !== day.day) return null
  const end = target.minute + target.length
  return (
    <div data-testid="drag-ghost" className="pointer-events-none absolute inset-x-0.5 z-10 overflow-hidden rounded-[var(--radius-sm)] border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft)] px-1.5 text-[11px] font-semibold text-[var(--text-primary)]" style={band(window, target.minute, end)}>
      {drag.title} · {clockRange(target.minute, end > DAY_MIN ? end - DAY_MIN : end)}
    </div>
  )
}

export function NowLine({ window, zone, now }: Pick<ColumnProps, "window" | "zone" | "now">) {
  const { minute } = zoned(now, zone)
  if (minute < window.start || minute > window.end) return null
  return (
    <div aria-hidden data-testid="now-line" className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-[var(--danger)]" style={{ top: band(window, minute, minute).top }}>
      <span className="absolute -left-1 -top-[5px] size-2 rounded-full bg-[var(--danger)]" />
    </div>
  )
}

/** One day of the grid. */
export function DayColumn(props: ColumnProps) {
  const { day, window, pxPerHour, zone, slots, owner, sheet } = props
  const hours = (window.end - window.start) / 60
  const inside = day.items.filter((item) => item.end > window.start && item.start < window.end)
  // Hours an older day change closed are hatched and can be selected; anything else that closes hours is shaded.
  const changed = !isDayOff(day) && day.override !== undefined && day.override.kind !== "off"
  return (
    <div
      data-cal-column={day.day}
      data-cal-from={window.start}
      data-cal-to={window.end}
      className={cn("relative min-w-0 select-none border-l border-[var(--separator)]", day.isToday && "bg-[var(--fill-quaternary)]")}
      style={{ height: hours * pxPerHour }}
      onPointerDown={(event) => slots.press(event, day.day)}
      onClick={(event) => slots.tap(event, day.day)}
    >
      {Array.from({ length: hours }, (_, index) => (
        <div key={index} aria-hidden className="absolute inset-x-0 border-t border-[var(--separator)]" style={{ top: index * pxPerHour }} />
      ))}
      {restHours(day).map(([start, end]) => (
        <div key={`rest-${start}`} aria-hidden data-testid="rest-hours" className={cn("pointer-events-none absolute inset-x-0", SHADE)} style={band(window, start, end)} />
      ))}
      {changed
        ? day.closed.map(([start, end]) => <ClosedHours key={start} day={day.day} owner={owner} sheet={sheet} style={band(window, start, end)} />)
        : !isDayOff(day) && day.closed.map(([start, end]) => (
          <div key={`closed-${start}`} aria-hidden data-testid="closed-hours" className={cn("pointer-events-none absolute inset-x-0", SHADE)} style={band(window, start, end)} />
        ))}
      {layoutLanes(drawn(inside, pxPerHour)).map(({ item, end, lane, lanes }) => (
        <Placed key={item.key} {...props} item={item} until={end} lane={lane} lanes={lanes} />
      ))}
      {day.deadlines.filter((deadline) => !deadline.dateOnly).map((deadline) => (
        <DeadlineMark key={deadline.todoId} deadline={deadline} window={window} zone={zone} />
      ))}
      <SlotMark api={slots} day={day.day} />
      <Ghost day={day} window={window} />
      {day.isToday && <NowLine window={window} zone={zone} now={props.now} />}
    </div>
  )
}
