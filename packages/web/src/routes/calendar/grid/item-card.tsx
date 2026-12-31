import { forwardRef, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { deleteBusy, type BlockWire, type BusyWire, type CalendarWire, type ExternalWire, type PreviewWire } from "@/lib/calendar-api"
import { raiseNotice } from "@/lib/notices"
import { useTodoPreview } from "@/lib/todo-preview"
import { useTimeZone } from "@/hooks/use-time-zone"
import { setCalendarUi, useCalendarUi } from "../calendar-store"
import { Anchored } from "../detail/anchored"
import { BlockDetail } from "../detail/block-detail"
import { EventDetail } from "../detail/event-detail"
import { BusyEditor } from "../editors/busy-editor"
import { CalendarDialog, EditorError } from "../editors/calendar-dialog"
import { useEditor } from "../editors/editor-host"
import { Button } from "@/components/ui/button"
import { blockToMark, eventToMark, type CalendarItem } from "../model"
import { useCardSwipe } from "../phone/use-card-swipe"
import { clockRange } from "../time"
import { stackText } from "../series/series-text"
import { useCalendarWrite } from "../use-calendar"
import { useOccurrences } from "../use-series"
import { cardText, conflictsIn, type CardText, type RepeatLook } from "./card-text"
import { justDragged } from "./drag"
import { EventCard, type CardRoom } from "./event-card"
import { RowCard } from "./row-card"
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
  /** How much room it has on the grid. Without it, it is a row of a list (the Agenda and a phone's month). */
  room?: CardRoom
  /** A row of what is going on now, which shows the time it is in place of its start. */
  now?: string
  /** What a row says at its end, such as how long it takes; only a list that has room for it asks. */
  trailing?: string
  className?: string
  onPointerDown?: React.PointerEventHandler<HTMLButtonElement>
}

type FaceProps = React.ComponentProps<"button"> & Pick<ItemCardProps, "item" | "room" | "now" | "trailing"> & { text: CardText; picked?: boolean }

/** A thing as the grid draws it, or as a list does. */
const Face = forwardRef<HTMLButtonElement, FaceProps>(function Face({ item, room, now, trailing, text, ...props }, ref) {
  const time = clockRange(item.start, item.end)
  return room ? <EventCard ref={ref} text={text} time={time} room={room} {...props} /> : <RowCard ref={ref} text={text} time={time} now={now} trailing={trailing} {...props} />
})

const SCROLL_SETTLE_MS = 200

/** Only a phone's list row is swiped done. A card on the grid never is: a swipe across the calendar steps the day. */
const swipes = ({ sheet, room }: Pick<ItemCardProps, "sheet" | "room">): boolean => sheet && !room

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

/** What the block's repeat says of it, when a repeating Todo made its Todo. */
function useRepeatLook(owner: string | undefined, block: BlockWire): RepeatLook | undefined {
  const occurrence = useOccurrences(owner).get(block.todoId ?? "")
  return occurrence && {
    skipped: occurrence.occurrence.outcome === "skipped" || occurrence.occurrence.outcome === "skipped_by_person",
    skippedFor: occurrence.occurrence.skippedFor,
    stack: occurrence.head && occurrence.series.overdueCount >= 2 ? stackText(occurrence.series.overdueCount) : "",
  }
}

function BlockCardBody({ item, block, parentId, data, owner, sheet, focusable, room, now, trailing, className, onPointerDown }: BlockCardProps & { parentId?: string }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const show = useRef(() => setOpen(true)).current
  const ref = useFocused(block.id, focusable, show)
  const repeat = useRepeatLook(owner, block)
  const text = cardText(item, data, { parentId, repeat, conflict: conflictsIn(data).has(block.id) })
  const swipe = useCardSwipe(block.todoId, swipes({ sheet, room }) ? blockToMark(block) : null, text.title)
  const card = (
    <Face
      {...swipe.props}
      ref={ref}
      item={item}
      text={text}
      room={room}
      now={now}
      trailing={trailing}
      picked={open}
      data-block-id={block.id}
      className={className}
      onPointerDown={onPointerDown}
      // FR-005: opening an item opens its Todo.
      onDoubleClick={block.todoId ? () => void navigate(`/todos/${encodeURIComponent(block.todoId!)}`) : undefined}
    />
  )
  return (
    <>
      {swipe.reveal}
      <Anchored sheet={sheet} label={text.title} trigger={card} open={open} onOpenChange={(next) => setOpen(next && !justDragged())}>
        {(close) => <BlockDetail block={block} data={data} owner={owner} sheet={sheet} onClose={close} />}
      </Anchored>
    </>
  )
}

function TodoBlockCard(props: BlockCardProps) {
  const parentId = useTodoPreview(props.block.todoId!).data?.workItem.parentId
  return <BlockCardBody {...props} parentId={parentId ?? undefined} />
}

/** Blocked time: one button, which opens its editor, where it can be deleted. A Block time is also deleted from where it is, by
 *  Delete or Backspace, and comes back by Undo in Recent changes like any other change (nothing else here repeats, so nothing
 *  else is more than one thing to delete). */
function BusyCard({ item, busy, owner, data, sheet, room, now, trailing, className }: ItemCardProps & { busy: BusyWire }) {
  const card = useRef<HTMLButtonElement>(null)
  const editor = useEditor(card)
  const zone = useTimeZone()
  const write = useCalendarWrite()
  const text = cardText(item, data)
  const removable = busy.kind === "block" && !busy.allDay && !busy.repeat
  const remove = () => write.run(() => deleteBusy(busy.id), () => raiseNotice({ level: "success", title: `Deleted ${text.title}`, description: "Undo it from Recent changes." }))
  return (
    <>
      <Face
        ref={card}
        item={item}
        text={text}
        room={room}
        now={now}
        trailing={trailing}
        picked={editor.isOpen}
        className={className}
        onClick={() => editor.open((close) => <BusyEditor busy={busy} owner={owner} zone={zone} sheet={sheet} onClose={close} />)}
        onKeyDown={removable ? (event) => {
          if (event.key !== "Delete" && event.key !== "Backspace") return
          event.preventDefault()
          remove()
        } : undefined}
        data-busy-kind={busy.kind}
      />
      {write.error && (
        <CalendarDialog title="Couldn't delete it" sheet={sheet} onClose={write.clear}>
          <EditorError>{write.error}</EditorError>
          <Button variant="secondary" onClick={write.clear} className="self-end">Close</Button>
        </CalendarDialog>
      )}
    </>
  )
}

function ExternalCard({ item, external, owner, data, sheet, room, now, trailing, className }: ItemCardProps & { external: ExternalWire }) {
  const [open, setOpen] = useState(false)
  const text = cardText(item, data)
  const swipe = useCardSwipe(external.todoId, swipes({ sheet, room }) ? eventToMark(external) : null, text.title)
  const card = <Face {...swipe.props} item={item} text={text} room={room} now={now} trailing={trailing} picked={open} className={className} />
  return (
    <>
      {swipe.reveal}
      <Anchored sheet={sheet} label={text.title} trigger={card} open={open} onOpenChange={setOpen}>
        {(close) => <EventDetail event={external} owner={owner} calendarZone={data.timeZone} sheet={sheet} onClose={close} />}
      </Anchored>
    </>
  )
}

/** A repeat's next occurrence at a fixed time: dashed, and it opens the repeat, not a Todo. */
function PreviewCard({ item, preview, owner, sheet, data, room, now, trailing, className }: ItemCardProps & { preview: PreviewWire }) {
  const card = useRef<HTMLButtonElement>(null)
  const { open, disabled } = useOpenRepeat(owner, sheet, preview.seriesId, card)
  return <Face ref={card} item={item} text={cardText(item, data)} room={room} now={now} trailing={trailing} className={className} disabled={disabled} onClick={open} />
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
