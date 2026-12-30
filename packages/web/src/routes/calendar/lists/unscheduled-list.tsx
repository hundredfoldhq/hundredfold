import { useRef } from "react"
import { Link, useNavigate } from "react-router-dom"
import type { CalendarWire, UnscheduledWire } from "@/lib/calendar-api"
import { GripVertical } from "@/components/ui/icon"
import { openWords, waitingFor, type OrderEnd } from "@/lib/orders"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { boardLook, boardProps, type BoardLook } from "../board"
import { Anchored } from "../detail/anchored"
import { MoveFields } from "../detail/move-fields"
import { startDrag, type DragSpec } from "../grid/drag"
import { useOpenRepeat } from "../grid/preview-card"
import { useDrop } from "../grid/use-drop"
import { UNPLACED_WHY } from "../labels"
import { addDays, DAY_MIN, zoned } from "../time"
import { useToday } from "../use-calendar"
import { InlineMessage } from "@/components/ui/inline-message"

/** Blocks are on 5-minute steps, and what is left of a Todo need not be. */
const BLOCK_STEP = 5

/** What a Todo placed by hand takes when it says nothing about its length. */
const DEFAULT_MIN = 30
const NINE = 9 * 60
const QUARTER = 15

/** The time first offered: nine, or the next quarter of an hour once that has gone; after the last quarter
 *  of today (from 23:46), nine tomorrow. */
export function firstOffer(nowMinute: number, today: string): { day: string; minute: number } {
  const quarter = Math.ceil(nowMinute / QUARTER) * QUARTER
  if (quarter >= DAY_MIN) return { day: addDays(today, 1), minute: NINE }
  return { day: today, minute: Math.max(NINE, quarter) }
}

export function unscheduledLine(item: UnscheduledWire): string {
  if (item.remainingMin === null) return "Needs an estimate"
  const length = item.estimateKind && item.estimateKind !== "confirmed" ? `~${formatMinutes(item.remainingMin)}` : formatMinutes(item.remainingMin)
  return item.reason ? `${length} · ${item.waitsFor ? waitingFor(item.waitsFor) : UNPLACED_WHY[item.reason]}` : length
}

const OPEN = "focus-outline mr-3 inline-flex min-h-6 items-center rounded-sm text-[12px] font-semibold text-[var(--accent)] outline-none max-[700px]:min-h-11"

function OpenRepeat({ end, owner, sheet }: { end: OrderEnd; owner: string | undefined; sheet: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const { open, disabled } = useOpenRepeat(owner, sheet, end.id, button)
  const words = openWords(end)
  return <button ref={button} type="button" className={OPEN} aria-label={words.name} disabled={disabled} onClick={open}>{words.said}</button>
}

/** The way to each one it waits for that the reader may open. */
function Awaited({ item, owner, sheet }: { item: UnscheduledWire; owner: string | undefined; sheet: boolean }) {
  const ends = (item.waitsFor ?? []).filter((end): end is OrderEnd => end !== null)
  if (ends.length === 0) return null
  return (
    <span className="block">
      {ends.map((end) => (end.type === "series"
        ? <OpenRepeat key={end.id} end={end} owner={owner} sheet={sheet} />
        : <Link key={end.id} to={`/todos/${encodeURIComponent(end.id)}`} className={OPEN} aria-label={openWords(end).name}>{openWords(end).said}</Link>))}
    </span>
  )
}

const placeLength = (remaining: number | null | undefined): number =>
  Math.min(24 * 60, Math.ceil((remaining ?? DEFAULT_MIN) / BLOCK_STEP) * BLOCK_STEP)

/** What Place needs of a Todo: how much of it is left to place, `null` when it has no estimate, and `undefined` for one this list does not hold. */
export type Placeable = Pick<UnscheduledWire, "todoId" | "title"> & { remainingMin?: number | null }

const placeSpec = (item: Placeable): DragSpec =>
  ({ kind: "place", id: item.todoId, todoId: item.todoId, title: item.title, length: placeLength(item.remainingMin), grab: 0 })

type Drop = ReturnType<typeof useDrop>["drop"]

interface RowProps { item: UnscheduledWire; sheet: boolean; owner: string | undefined; board: BoardLook; drop: Drop }

const SMALL = "cal-bt cal-bt--quiet cal-bt--sm max-[700px]:!h-11"
/** In a list that has a button of its own to a row, Place is a pill, as Add estimate is. */
const PILL = "cal-bt cal-bt--soft cal-bt--sm max-[700px]:!h-11"

/** The button a Todo with no time is offered: Place, which asks for a time, or Add estimate where it has none to place by. */
export function PlaceControl({ item, sheet, drop, pill = false }: { item: Placeable; sheet: boolean; drop: Drop; pill?: boolean }) {
  const size = pill ? PILL : SMALL
  const navigate = useNavigate()
  const { today, now, zone } = useToday()
  const spec = placeSpec(item)
  const offer = firstOffer(zoned(now, zone).minute, today)
  if (item.remainingMin === null) {
    return <button type="button" className={size} onClick={() => void navigate(`/todos/${encodeURIComponent(item.todoId)}`)}>Add estimate</button>
  }
  return (
    <Anchored sheet={sheet} label={`Place ${item.title}`} trigger={<button type="button" aria-label={`Place ${item.title}`} className={size}>Place</button>}>
      {(close) => (
        <div className="cal cal-pop">
          <div className="cal-pop__h"><h3>{item.title}</h3></div>
          <MoveFields today={today} day={offer.day} minute={offer.minute} action="Place" onMove={(day, minute) => { drop(spec, { day, minute, length: spec.length }); close() }} />
        </div>
      )}
    </Anchored>
  )
}

function Row({ item, sheet, owner, board, drop }: RowProps) {
  const spec = placeSpec(item)
  return (
    <li
      data-testid={`unscheduled-${item.todoId}`}
      data-drag={sheet ? undefined : ""}
      onPointerDown={sheet ? undefined : (event) => {
        if (!(event.target as HTMLElement).closest("button, a")) startDrag(event, spec, (target) => drop(spec, target))
      }}
      className="cal-li"
    >
      {!sheet && <GripVertical size={14} aria-hidden />}
      <b className="cal-dot" {...boardProps(board)} aria-hidden />
      <span className="cal-li__t" title={item.todoId}>{item.title}<span className="sr-only"> {item.todoId}</span><small>{[board.project && board.said, unscheduledLine(item)].filter(Boolean).join(" · ")}</small><Awaited item={item} owner={owner} sheet={sheet} /></span>
      <PlaceControl item={item} sheet={sheet} drop={drop} />
    </li>
  )
}

export function UnscheduledList({ items, data, owner, sheet }: { items: UnscheduledWire[]; data?: Pick<CalendarWire, "boards">; owner: string | undefined; sheet: boolean }) {
  const { zone } = useToday()
  const { drop, error } = useDrop(owner, zone)
  return (
    <ul className="cal-list">
      {items.map((item) => <Row key={item.todoId} item={item} sheet={sheet} owner={owner} board={boardLook(data, item.board, item.project)} drop={drop} />)}
      {error && <InlineMessage level="warning" role="alert" as="li" className="text-[12.5px] leading-[17px]">{error}</InlineMessage>}
    </ul>
  )
}
