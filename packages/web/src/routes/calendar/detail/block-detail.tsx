import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { ArrowRight, Ban, Check, Clock, Pin, PinOff, RefreshCw, X } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { boardLook, boardProps } from "../board"
import { WITHHELD } from "../labels"
import { blockMinutes, blockToMark, isDone, isMovable } from "../model"
import { todayIn, zoned } from "../time"
import { ActionList, type BlockAction } from "./action-list"
import { AutoSchedule, BlockFacts, DroppedFor, OutOfOrder, useBlockSchedule } from "./block-facts"
import { MoveFields } from "./move-fields"
import { QuickFixes } from "./quick-fixes"
import { useMayOrder } from "../use-may-order"
import { useOccurrences } from "../use-series"
import { useBlockActions, type BlockActions } from "./use-block-actions"
import { InlineMessage } from "@/components/ui/inline-message"

export interface BlockDetailProps {
  block: BlockWire
  data: CalendarWire
  owner: string | undefined
  /** A phone's sheet: the move controls are open, and rows are thumb sized. */
  sheet?: boolean
  onClose: () => void
}

/** Whose it is, first of all: its board in its colour, and the Todo's number. */
function Whose({ block, data }: Pick<BlockDetailProps, "block" | "data">) {
  const board = boardLook(data, block.board, block.project)
  return (
    <p className="cal-whose">
      <b className="cal-sw" {...boardProps(board)} aria-hidden />
      {board.said && <b>{board.said}</b>}
      <span>{[block.todoId, block.private && "Private board"].filter(Boolean).join(" · ")}</span>
    </p>
  )
}

function Header({ block, data, onClose }: Pick<BlockDetailProps, "block" | "data" | "onClose">) {
  return (
    <>
      <div className="cal-pop__h">
        <h3>{block.title ?? "Busy"}</h3>
        <button type="button" aria-label="Close" onClick={onClose} className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon max-[700px]:!size-11"><X size={14} aria-hidden /></button>
      </div>
      {block.todoId && <Whose block={block} data={data} />}
    </>
  )
}

/** The one part of a block that may be counted alone: its Todo's own minimum chunk. With none (the calendar's default
 *  size, or a Todo kept in one block) there is no part, and nor while the Todo is unread. */
function usePieceMin(todoId: string): number | null {
  const schedule = useBlockSchedule(todoId).data
  return schedule && !schedule.noChunks ? schedule.minChunkMin : null
}

/** Marks one minimum chunk done, while more than that is left to do. */
function partAction(block: BlockWire, actions: BlockActions, pieceMin: number | null): BlockAction | false {
  if (isDone(block) || pieceMin === null || actions.length - block.doneMin <= pieceMin) return false
  return { icon: Clock, label: `Mark ${formatMinutes(pieceMin)} done`, hint: "The rest stays scheduled", run: () => actions.markPart(pieceMin) }
}

/** Done, part done, pin and re-plan, as this block allows them (FR-008). */
function actionsFor(block: BlockWire, actions: BlockActions, skippable: boolean, pieceMin: number | null): BlockAction[] {
  const open = !isDone(block)
  const list: Array<BlockAction | false> = [
    blockToMark(block) !== null && { icon: Check, label: "Mark done", hint: `Counts the full ${formatMinutes(actions.length)}`, run: actions.markDone },
    partAction(block, actions, pieceMin),
    open && block.source !== "fixed" && {
      icon: block.pinned ? PinOff : Pin,
      label: block.pinned ? "Unpin" : "Pin here",
      hint: block.pinned ? "The scheduler may move it again" : "It stays here on every re-plan",
      run: () => actions.setPinned(!block.pinned),
    },
    skippable && { icon: Ban, label: "Skip this one", hint: "Closes it as skipped; the repeat carries on", run: actions.skip },
    { icon: RefreshCw, label: "Re-plan from now", hint: "Unfinished blocks before now are placed again", run: actions.replan },
  ]
  return list.filter((action) => action !== false)
}

function Move({ block, actions, onClose }: { block: BlockWire; actions: BlockActions; onClose: () => void }) {
  const zone = useTimeZone()
  const at = zoned(block.start, zone)
  return (
    <section aria-label="Move to" className="flex flex-col gap-2 border-t border-[var(--separator)] pt-2.5">
      <h4 className="text-[12px] font-medium text-[var(--text-secondary)]">Move to</h4>
      <MoveFields
        today={todayIn(zone, Date.now())}
        day={at.day}
        minute={at.minute}
        action="Move"
        disabled={actions.pending}
        onMove={(day, minute) => actions.move(day, minute, onClose)}
      />
    </section>
  )
}

/** What a done block says of itself: the time counted on it, or, where less than all of it was, that its Todo is done. */
const doneText = (block: BlockWire): string => (block.doneMin >= blockMinutes(block) ? `${formatMinutes(block.doneMin)} counted` : "its Todo is done")

function Actions({ block, sheet = false, onClose, actions, owner }: BlockDetailProps & { actions: BlockActions }) {
  const navigate = useNavigate()
  // A sheet has the room to have it open.
  const [moving, setMoving] = useState(sheet)
  const movable = isMovable(block)
  // An occurrence that is still open can be skipped by hand.
  const found = useOccurrences(owner).get(block.todoId ?? "")
  const skippable = found !== undefined && found.occurrence.closedAt === null
  const pieceMin = usePieceMin(block.todoId!)
  const openTodo = () => { onClose(); void navigate(`/todos/${encodeURIComponent(block.todoId!)}`) }
  return (
    <>
      {isDone(block) && <p className="cal-said2">Done: {doneText(block)}</p>}
      <ActionList actions={actionsFor(block, actions, skippable, pieceMin)} sheet={sheet} disabled={actions.pending} />
      {movable && moving && <Move block={block} actions={actions} onClose={onClose} />}
      <div className="cal-pop__f">
        {movable && !moving && <button type="button" className="cal-bt cal-bt--soft" onClick={() => setMoving(true)}><ArrowRight size={14} aria-hidden />Move…</button>}
        <span className="cal-grow max-[700px]:hidden" />
        <button type="button" className="cal-bt cal-bt--quiet max-[700px]:!h-11 max-[700px]:flex-1" onClick={openTodo}>Open Todo</button>
      </div>
      {actions.error && <InlineMessage level="warning" role="alert" className="text-[12.5px] leading-[17px]">{actions.error}</InlineMessage>}
    </>
  )
}

/** The reason stored with it, or that there is one the reader may not have. */
function WhyHere({ block }: { block: BlockWire }) {
  const why = block.reasonWithheld ? WITHHELD : block.reason
  if (!why) return null
  return (
    <p className="cal-said2">
      <span className="font-semibold text-[var(--text-primary)]">Why here: </span>
      {why}
    </p>
  )
}

/** One block: what it is, why it is here (FR-039), and what can be done with it. */
export function BlockDetail(props: BlockDetailProps) {
  const { block } = props
  const actions = useBlockActions(block, props.owner, useTimeZone())
  const late = block.deadlineState && block.deadlineState !== "on_track"
  const mayOrder = useMayOrder(block.board)
  return (
    <div className="cal cal-pop" data-testid="block-detail">
      <Header block={block} data={props.data} onClose={props.onClose} />
      <OutOfOrder block={block} data={props.data} />
      {block.todoId && <DroppedFor todoId={block.todoId} owner={props.owner} />}
      <BlockFacts block={block} data={props.data} />
      <WhyHere block={block} />
      {block.todoId && late && <QuickFixes todoId={block.todoId} mayOrder={mayOrder} />}
      {block.todoId && <Actions {...props} actions={actions} />}
      {block.todoId && <AutoSchedule todoId={block.todoId} actions={actions} />}
    </div>
  )
}
