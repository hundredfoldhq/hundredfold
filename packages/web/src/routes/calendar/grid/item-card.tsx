import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BlockWire, BusyWire, CalendarWire, ExternalWire, PreviewWire } from "@/lib/calendar-api"
import { useTodoPreview } from "@/lib/todo-preview"
import { useTimeZone } from "@/hooks/use-time-zone"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { Anchored } from "../detail/anchored"
import { BlockDetail } from "../detail/block-detail"
import { EventDetail } from "../detail/event-detail"
import { BusyEditor } from "../editors/busy-editor"
import type { CalendarItem } from "../model"
import { clockRange } from "../time"
import { stackText } from "../series/series-text"
import { useOccurrences } from "../use-series"
import { cardText, type RepeatLook } from "./card-text"
import { justDragged } from "./drag"
import { EventCard } from "./event-card"
import { useOpenRepeat } from "./preview-card"

export interface ItemContext {
  data: CalendarWire
  owner: string | undefined
  /** A phone opens sheets and never drags. */
  sheet: boolean
  /** The view that answers "open in calendar": the desktop's grid, or the phone's day. */
  focusable?: boolean
}

export interface ItemCardProps extends ItemContext {
  item: CalendarItem
  time?: boolean
  compact?: boolean
  className?: string
  onPointerDown?: React.PointerEventHandler<HTMLButtonElement>
}

const SCROLL_SETTLE_MS = 200

/** Opens a block the rail asked the calendar to show, once, and brings it into view. */
function useFocused(blockId: string, focusable: boolean | undefined, open: () => void) {
  const ref = useRef<HTMLButtonElement>(null)
  const { focusBlock } = useCalendarUi()
  useEffect(() => {
    if (!focusable || focusBlock !== blockId) return
    ref.current?.scrollIntoView?.({ block: "center" })
    ref.current?.focus({ preventScroll: true })
    // A popover closes when what holds its trigger scrolls, so it opens once the scroll has been heard.
    const timer = setTimeout(() => {
      open()
      setCalendarUi({ focusBlock: undefined })
    }, SCROLL_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [blockId, focusBlock, focusable, open])
  return ref
}

type BlockCardProps = ItemCardProps & { block: BlockWire }

function BlockCardBody({ item, block, parentId, data, owner, sheet, focusable, time, compact, className, onPointerDown }: BlockCardProps & { parentId?: string }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const show = useRef(() => setOpen(true)).current
  const ref = useFocused(block.id, focusable, show)
  const occurrence = useOccurrences(owner).get(block.todoId ?? "")
  const repeat: RepeatLook | undefined = occurrence && {
    skipped: occurrence.occurrence.outcome === "skipped" || occurrence.occurrence.outcome === "skipped_by_person",
    stack: occurrence.head && occurrence.series.overdueCount >= 2 ? stackText(occurrence.series.overdueCount) : "",
  }
  const text = cardText(item, data.blocks, parentId, repeat)
  const card = (
    <EventCard
      ref={ref}
      text={text}
      time={time ? clockRange(item.start, item.end) : undefined}
      selected={open}
      compact={compact}
      data-block-id={block.id}
      className={className}
      onPointerDown={onPointerDown}
      // FR-005: opening an item opens its Todo.
      onDoubleClick={block.todoId ? () => void navigate(`/todos/${encodeURIComponent(block.todoId!)}`) : undefined}
    />
  )
  return (
    <Anchored sheet={sheet} label={text.title} trigger={card} open={open} onOpenChange={(next) => setOpen(next && !justDragged())}>
      {(close) => <BlockDetail block={block} data={data} owner={owner} sheet={sheet} onClose={close} />}
    </Anchored>
  )
}

function TodoBlockCard(props: BlockCardProps) {
  const parentId = useTodoPreview(props.block.todoId!).data?.workItem.parentId
  return <BlockCardBody {...props} parentId={parentId ?? undefined} />
}

function BusyCard({ item, busy, owner, data, sheet, time, compact, className }: ItemCardProps & { busy: BusyWire }) {
  const [editing, setEditing] = useState(false)
  const zone = useTimeZone()
  return (
    <>
      <EventCard text={cardText(item, data.blocks)} time={time ? clockRange(item.start, item.end) : undefined} compact={compact} className={className} onClick={() => setEditing(true)} />
      {editing && <BusyEditor busy={busy} owner={owner} zone={zone} sheet={sheet} onClose={() => setEditing(false)} />}
    </>
  )
}

function ExternalCard({ item, external, owner, data, sheet, time, compact, className }: ItemCardProps & { external: ExternalWire }) {
  const [open, setOpen] = useState(false)
  const text = cardText(item, data.blocks)
  const card = <EventCard text={text} time={time ? clockRange(item.start, item.end) : undefined} selected={open} compact={compact} className={className} />
  return (
    <Anchored sheet={sheet} label={text.title} trigger={card} open={open} onOpenChange={setOpen}>
      {(close) => <EventDetail event={external} owner={owner} calendarZone={data.timeZone} sheet={sheet} onClose={close} />}
    </Anchored>
  )
}

/** A repeat's next occurrence at a fixed time: dashed, and it opens the repeat, not a Todo. */
function PreviewCard({ item, preview, owner, sheet, data, compact, className }: ItemCardProps & { preview: PreviewWire }) {
  const { open, disabled, editor } = useOpenRepeat(owner, sheet, preview.seriesId)
  return (
    <>
      {/* Its hours are in its name whatever its height: nothing else says when it is. */}
      <EventCard text={cardText(item, data.blocks)} time={clockRange(item.start, item.end)} compact={compact} className={className} disabled={disabled} onClick={open} />
      {editor}
    </>
  )
}

/** A card for anything timed, opening what it can open. */
export function ItemCard(props: ItemCardProps) {
  const { item } = props
  if (item.kind === "block") {
    return item.block.todoId ? <TodoBlockCard {...props} block={item.block} /> : <BlockCardBody {...props} block={item.block} />
  }
  if (item.kind === "busy") return <BusyCard {...props} busy={item.busy} />
  if (item.kind === "preview") return <PreviewCard {...props} preview={item.preview} />
  return <ExternalCard {...props} external={item.external} />
}
