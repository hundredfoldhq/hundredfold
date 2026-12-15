import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { ArrowRight, Check, Clock, ExternalLink, Pin, PinOff, RefreshCw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { DEADLINE_STATE, when } from "../labels"
import { chunkOf, isDone, isMovable } from "../model"
import { todayIn, zoned } from "../time"
import { BlockFacts } from "./block-facts"
import { MoveFields } from "./move-fields"
import { QuickFixes } from "./quick-fixes"
import { PART_MIN, useBlockActions, type BlockActions } from "./use-block-actions"

export interface BlockDetailProps {
  block: BlockWire
  data: CalendarWire
  owner: string | undefined
  /** A phone's sheet: the move controls are open, and rows are thumb sized. */
  sheet?: boolean
  onClose: () => void
}

const TALL = "w-full justify-start max-[700px]:!h-11"

function Header({ block, data }: Pick<BlockDetailProps, "block" | "data">) {
  const zone = useTimeZone()
  const chunk = chunkOf(data.blocks, block)
  return (
    <div className="min-w-0">
      {(block.todoId || block.private) && (
        <p className="text-[11.5px] text-[var(--text-secondary)]">
          {[block.todoId, block.private && "Private board"].filter(Boolean).join(" · ")}
        </p>
      )}
      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">{block.title ?? "Busy"}</h3>
      <p className="text-[12px] tabular-nums text-[var(--text-secondary)]">
        {when(block, zone)}
        {chunk && ` · chunk ${chunk.index} of ${chunk.of}`}
        {block.pinned && " · pinned"}
        {block.deadlineState && block.deadlineState !== "on_track" && ` · ${DEADLINE_STATE[block.deadlineState].toLowerCase()}`}
      </p>
    </div>
  )
}

function Progressing({ block, actions }: { block: BlockWire; actions: BlockActions }) {
  if (isDone(block)) return <p className="text-[12px] text-[var(--text-secondary)]">Done: {formatMinutes(actions.length)} counted</p>
  return (
    <>
      <Button variant="secondary" disabled={actions.pending} onClick={actions.markDone} className={TALL}>
        <Check aria-hidden />
        Mark done
      </Button>
      {actions.length - block.doneMin > PART_MIN && (
        <Button variant="secondary" disabled={actions.pending} onClick={actions.markPart} className={TALL}>
          <Clock aria-hidden />
          Mark {PART_MIN}m done
        </Button>
      )}
    </>
  )
}

function Move({ block, actions, sheet, onClose }: { block: BlockWire; actions: BlockActions; sheet?: boolean; onClose: () => void }) {
  const zone = useTimeZone()
  const [open, setOpen] = useState(Boolean(sheet))
  const at = zoned(block.start, zone)
  if (!isMovable(block)) return null
  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)} className={TALL}>
        <ArrowRight aria-hidden />
        Move…
      </Button>
    )
  }
  return (
    <MoveFields
      today={todayIn(zone, Date.now())}
      day={at.day}
      minute={at.minute}
      action="Move"
      disabled={actions.pending}
      onMove={(day, minute) => { actions.move(day, minute); onClose() }}
    />
  )
}

function Actions({ block, sheet, onClose, actions }: BlockDetailProps & { actions: BlockActions }) {
  const navigate = useNavigate()
  const todoId = block.todoId!
  return (
    <div className="flex flex-col gap-1.5">
      <Progressing block={block} actions={actions} />
      {block.source !== "fixed" && !isDone(block) && (
        <Button variant="secondary" disabled={actions.pending} onClick={() => actions.setPinned(!block.pinned)} className={TALL}>
          {block.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          {block.pinned ? "Unpin" : "Pin here"}
        </Button>
      )}
      <Button variant="secondary" disabled={actions.pending} onClick={actions.replan} className={TALL}>
        <RefreshCw aria-hidden />
        Re-plan from now
      </Button>
      <Move block={block} actions={actions} sheet={sheet} onClose={onClose} />
      <Button variant="secondary" onClick={() => { onClose(); void navigate(`/todos/${encodeURIComponent(todoId)}`) }} className={TALL}>
        <ExternalLink aria-hidden />
        Open Todo
      </Button>
      {actions.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{actions.error}</p>}
    </div>
  )
}

/** One block: what it is, why it is here (FR-039), and what can be done with it. */
export function BlockDetail(props: BlockDetailProps) {
  const { block } = props
  const actions = useBlockActions(block, props.owner, useTimeZone())
  const late = block.deadlineState && block.deadlineState !== "on_track"
  return (
    <div className="flex flex-col gap-2.5" data-testid="block-detail">
      <Header block={block} data={props.data} />
      {block.todoId && !props.sheet && <BlockFacts todoId={block.todoId} data={props.data} actions={actions} />}
      {block.reason && (
        <p className="text-[12px] text-[var(--text-secondary)]">
          <span className="font-semibold text-[var(--text-primary)]">Why here: </span>
          {block.reason}
        </p>
      )}
      {block.todoId && late && <QuickFixes todoId={block.todoId} />}
      {block.todoId && <Actions {...props} actions={actions} />}
    </div>
  )
}
