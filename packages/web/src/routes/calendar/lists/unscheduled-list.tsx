import { useNavigate } from "react-router-dom"
import type { UnscheduledWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { GripVertical, Inbox } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { Anchored } from "../detail/anchored"
import { MoveFields } from "../detail/move-fields"
import { startDrag, type DragSpec } from "../grid/drag"
import { useDrop } from "../grid/use-drop"
import { UNPLACED_WHY } from "../labels"
import { addDays, DAY_MIN, zoned } from "../time"
import { useToday } from "../use-calendar"
import { Section } from "./section"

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
  return item.reason ? `${length} · ${UNPLACED_WHY[item.reason]}` : length
}

const placeLength = (remaining: number | null): number =>
  Math.min(24 * 60, Math.ceil((remaining ?? DEFAULT_MIN) / BLOCK_STEP) * BLOCK_STEP)

const placeSpec = (item: UnscheduledWire): DragSpec =>
  ({ kind: "place", id: item.todoId, todoId: item.todoId, title: item.title, length: placeLength(item.remainingMin), grab: 0 })

function Row({ item, sheet, drop }: { item: UnscheduledWire; sheet: boolean; drop: ReturnType<typeof useDrop>["drop"] }) {
  const navigate = useNavigate()
  const { today, now, zone } = useToday()
  const spec = placeSpec(item)
  const offer = firstOffer(zoned(now, zone).minute, today)
  return (
    <li
      data-testid={`unscheduled-${item.todoId}`}
      onPointerDown={sheet ? undefined : (event) => {
        if (!(event.target as HTMLElement).closest("button")) startDrag(event, spec, (target) => drop(spec, target))
      }}
      className={cn("flex min-h-11 min-w-0 items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--bg)] px-2 py-1", !sheet && "cursor-grab select-none")}
    >
      {!sheet && <GripVertical size={13} aria-hidden className="flex-none text-[var(--text-secondary)]" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-[var(--text-primary)]">
          <span className="font-[family-name:var(--font-code)] text-[11px] text-[var(--text-secondary)]">{item.todoId} </span>
          {item.title}
        </span>
        <span className="block break-words text-[11.5px] text-[var(--text-secondary)]">{unscheduledLine(item)}</span>
      </span>
      {item.remainingMin === null ? (
        <Button variant="ghost" size="sm" onClick={() => void navigate(`/todos/${encodeURIComponent(item.todoId)}`)} className="flex-none max-[700px]:!h-11">Add estimate</Button>
      ) : (
        <Anchored sheet={sheet} label={`Place ${item.title}`} trigger={<Button variant="ghost" size="sm" aria-label={`Place ${item.title}`} className="flex-none max-[700px]:!h-11">Place</Button>}>
          {(close) => (
            <div className="flex flex-col gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">{item.title}</h3>
              <MoveFields today={today} day={offer.day} minute={offer.minute} action="Place" onMove={(day, minute) => { drop(spec, { day, minute, length: spec.length }); close() }} />
            </div>
          )}
        </Anchored>
      )}
    </li>
  )
}

export function UnscheduledList({ items, owner, sheet }: { items: UnscheduledWire[]; owner: string | undefined; sheet: boolean }) {
  const { zone } = useToday()
  const { drop, error } = useDrop(owner, zone)
  if (items.length === 0) return null
  return (
    <Section icon={Inbox} title="Unscheduled" count={items.length} hint={sheet ? "Tap Place to pick a time" : "Drag onto a day"}>
      {items.map((item) => <Row key={item.todoId} item={item} sheet={sheet} drop={drop} />)}
      {error && <li role="alert" className="text-[12px] text-[var(--system-red)]">{error}</li>}
    </Section>
  )
}
