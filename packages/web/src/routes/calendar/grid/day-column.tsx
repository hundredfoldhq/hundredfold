import type { BlockWire } from "@/lib/calendar-api"
import { blockMinutes, isDayOff, isMovable, layoutLanes, restHours, type CalendarItem, type DayModel, type GridWindow } from "../model"
import { clockRange, DAY_MIN, zoned } from "../time"
import { startDrag, useCalendarDrag, type DragSpec, type DropTarget } from "./drag"
import { ClosedHours } from "./closed-hours"
import type { CardRoom } from "./event-card"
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
  /** The only day shown: its cards have room for more. */
  alone: boolean
}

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

/** The shortest a card is drawn: a quarter of an hour on a desktop. */
const MIN_PX = 14
/** On a phone no card is drawn under 24px tall (WCAG 2.5.8), and a quarter of an hour is 24px there (96px an hour). */
const PHONE_MIN_PX = 24
/** A card tall enough to be pulled by its lower edge and still be pressed. */
const RESIZABLE_PX = 28
/** A card shorter than this on a phone is pressed further out than it is drawn. */
const REACH_PX = 44

/** Blocked time lies under the rest of the day, across all of it, and is in nobody's way. */
const isGround = (item: CalendarItem): boolean => item.kind === "busy" && item.busy.kind === "block"
/** Said on the card's place, and not by its tone or its kind: a block of work is a "block" too. */
const groundMark = (item: CalendarItem) => (isGround(item) ? "" : undefined)

/** Items as they are drawn: one too short to read takes the room of the shortest card, and lanes are laid out on
 *  that, so whatever follows it sits beside it and not over it. */
function drawn(items: CalendarItem[], pxPerHour: number, sheet: boolean) {
  const shortest = ((sheet ? PHONE_MIN_PX : MIN_PX) / pxPerHour) * 60
  return items.map((item) => ({ start: item.start, end: Math.max(item.end, item.start + shortest), item }))
}

/** A part of a whole, as a percentage to four places. */
const share = (part: number, whole: number) => Math.round((part / whole) * 1e6) / 1e4

/** Two things at once share the width, or in a narrow column are dealt too (calendar.css). More are dealt like cards, each a step
 *  over the one before, as far as the steps fit. */
export function across(lane: number, lanes: number, tied = false): React.CSSProperties {
  if (lanes === 1) return { left: 2, right: 3 }
  // Things that start the same minute are side by side, each its share of the width, and none is over another.
  if (tied) return { left: `calc(${share(lane, lanes)}% + ${lane === 0 ? 2 : 1}px)`, right: `calc(${share(lanes - lane - 1, lanes)}% + ${lane === lanes - 1 ? 3 : 1}px)` }
  if (lanes === 2) return lane === 0 ? { left: 2, right: "calc(49% + 1px)" } : { left: "calc(51% + 1px)", right: 3 }
  return { left: `calc(${lane * Math.min(26, 72 / (lanes - 1))}% + 2px)`, right: 3 }
}

/** Under this a card is too short to give up a pixel above and below it. */
const GAPLESS_PX = 20

/** How tall a thing is drawn, and where its top is. */
function upright({ window, pxPerHour, sheet }: ColumnProps, start: number, until: number): { top: string; height: number } {
  const full = ((Math.min(until, window.end) - Math.max(start, window.start)) / 60) * pxPerHour
  const gap = full < GAPLESS_PX ? 0 : 1
  return { top: `calc(${band(window, start, until).top} + ${gap}px)`, height: Math.max(sheet ? PHONE_MIN_PX : 0, full - 2 * gap) }
}

/** The longest stretch of some blocked time that no card lies over, by what is covered above and below it. */
export function coveredOf(start: number, end: number, cards: readonly { start: number; end: number }[], pxPerMinute: number): CardRoom["covered"] {
  let [from, best] = [start, { from: start, to: start }]
  for (const card of [...cards, { start: end, end }].sort((a, b) => a.start - b.start)) {
    const to = Math.min(card.start, end)
    if (to - from > best.to - best.from) best = { from, to }
    from = Math.max(from, card.end)
  }
  if (best.from === best.to) return undefined
  return { above: (best.from - start) * pxPerMinute, below: (end - best.to) * pxPerMinute }
}

interface PlacedProps { item: CalendarItem; until: number; lane: number; lanes: number; tied?: boolean; covered?: CardRoom["covered"] }

/** What the card is told of the room it has. */
function roomOf({ day, zone, now, alone, sheet }: ColumnProps, { item, lane, lanes, covered }: PlacedProps, height: number): CardRoom {
  return { height, covered, roomy: alone, phone: sheet, half: lanes === 2, over: lanes > 2 && lane > 0, past: day.isToday && item.end <= zoned(now, zone).minute }
}

/** A short card on a phone can be pressed a little above and below it (calendar.css), where its day is empty: that press is the card's. */
const reachOf = (height: number) => ({
  "data-short": height < REACH_PX ? "" : undefined,
  onClick: (event: React.MouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) event.currentTarget.querySelector("button")?.click()
  },
})

/** Where a card sits across its column: ground lies under the day, and the rest is laid by its lane. */
const sideOf = (item: CalendarItem, lane: number, lanes: number, tied: boolean | undefined): React.CSSProperties => (isGround(item) ? { left: 0, right: 0 } : across(lane, lanes, tied))

function Placed({ item, until, lane, lanes, tied, covered, ...props }: ColumnProps & PlacedProps) {
  const { day, sheet } = props
  const { top, height } = upright(props, item.start, until)
  const drag = dragOf(item, props)
  return (
    <div
      className="cal-slot group"
      style={{ top, height, ...sideOf(item, lane, lanes, tied) }}
      data-testid={`cal-item-${item.key}`}
      data-cal-item=""
      data-ground={groundMark(item)}
      data-second={lanes === 2 && !tied ? lane === 1 : undefined}
      data-day={day.day}
      {...(sheet && reachOf(height))}
    >
      <ItemCard
        data={props.data} owner={props.owner} sheet={sheet} focusable={props.focusable}
        item={item}
        room={roomOf(props, { item, until, lane, lanes, tied, covered }, height)}
        className={drag?.move && "cursor-grab"}
        onPointerDown={drag?.move}
      />
      {drag?.resize && height >= RESIZABLE_PX && (
        <div aria-hidden data-testid={`resize-${item.key}`} onPointerDown={drag.resize} className="absolute inset-x-2 bottom-0 flex h-2 cursor-ns-resize items-end justify-center pb-0.5 opacity-0 group-hover:opacity-100">
          <span className="h-0.5 w-6 rounded-full bg-white/70" />
        </div>
      )}
    </div>
  )
}

function Ghost({ day, window }: Pick<ColumnProps, "day" | "window">) {
  const drag = useCalendarDrag()
  const target = drag?.target
  if (!drag || target?.day !== day.day) return null
  const end = target.minute + target.length
  return (
    <div data-testid="drag-ghost" className="cal-ghost pointer-events-none" style={band(window, target.minute, end)}>
      {clockRange(target.minute, end > DAY_MIN ? end - DAY_MIN : end)} {drag.title}
    </div>
  )
}

/** The time it is, in ink, under whatever is going on. The gutter says it in figures. */
export function NowLine({ window, zone, now }: Pick<ColumnProps, "window" | "zone" | "now">) {
  const { minute } = zoned(now, zone)
  return <div aria-hidden data-testid="now-line" className="cal-now" style={{ top: band(window, minute, minute).top }} />
}

/** The hours nothing is planned in: outside the working day, all of a day off, and what an older day change closed. */
function Shaded({ day, window, owner, sheet }: Pick<ColumnProps, "day" | "window" | "owner" | "sheet">) {
  // Hours an older day change closed are hatched and can be selected; anything else that closes hours is shaded.
  const changed = !isDayOff(day) && day.override !== undefined && day.override.kind !== "off"
  return (
    <>
      {restHours(day).map(([start, end]) => <div key={`rest-${start}`} aria-hidden data-testid="rest-hours" className="cal-shut" style={band(window, start, end)} />)}
      {!isDayOff(day) && day.closed.map(([start, end]) => (changed
        ? <ClosedHours key={start} day={day.day} owner={owner} sheet={sheet} style={band(window, start, end)} />
        : <div key={`closed-${start}`} aria-hidden data-testid="closed-hours" className="cal-shut" style={band(window, start, end)} />))}
    </>
  )
}

/** One day of the grid. */
export function DayColumn(props: ColumnProps) {
  const { day, window, pxPerHour, zone, slots } = props
  const inside = drawn(day.items.filter((item) => item.end > window.start && item.start < window.end), pxPerHour, props.sheet)
  const laned = layoutLanes(inside.filter(({ item }) => !isGround(item))).map((one) => ({ ...one, covered: undefined }))
  const ground = inside.filter(({ item }) => isGround(item)).map((one) => ({ ...one, lane: 0, lanes: 1, tied: false, covered: coveredOf(one.start, one.end, laned, pxPerHour / 60) }))
  // In the order of their times, which is the order the keyboard goes through them. What lies over what is the stylesheet's.
  const cards = [...ground, ...laned].sort((a, b) => a.start - b.start)
  return (
    <div
      data-cal-column={day.day}
      data-cal-from={window.start}
      data-cal-to={window.end}
      className="cal-col"
      style={{ height: ((window.end - window.start) / 60) * pxPerHour }}
      onPointerDown={(event) => slots.press(event, day.day)}
      onClick={(event) => slots.tap(event, day.day)}
    >
      <Shaded {...props} />
      {/* Before the cards, and so under them. */}
      {day.isToday && <NowLine window={window} zone={zone} now={props.now} />}
      {cards.map(({ item, end, lane, lanes, tied, covered }) => <Placed key={item.key} {...props} item={item} until={end} lane={lane} lanes={lanes} tied={tied} covered={covered} />)}
      <SlotMark api={slots} day={day.day} />
      <Ghost day={day} window={window} />
    </div>
  )
}
