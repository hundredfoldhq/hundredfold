import { useState } from "react"
import { useNavigate } from "react-router-dom"
import type { BlockWire, CalendarWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { ArrowRight, Ban, Check, Clock, ExternalLink, Pin, PinOff, RefreshCw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { DEADLINE_STATE, WITHHELD, when } from "../labels"
import { chunkOf, isDone, isMovable } from "../model"
import { todayIn, zoned } from "../time"
import { ActionList, type BlockAction } from "./action-list"
import { BlockFacts, useBlockSchedule } from "./block-facts"
import { MoveFields } from "./move-fields"
import { QuickFixes } from "./quick-fixes"
import { useOccurrences } from "../use-series"
import { PART_MIN, useBlockActions, type BlockActions } from "./use-block-actions"

export interface BlockDetailProps {
  block: BlockWire
  data: CalendarWire
  owner: string | undefined
  /** A phone's sheet: the move controls are open, and rows are thumb sized. */
  sheet?: boolean
  onClose: () => void
}

function Header({ block, data, left }: Pick<BlockDetailProps, "block" | "data"> & { left?: string }) {
  const zone = useTimeZone()
  const chunk = chunkOf(data.blocks, block)
  return (
    <div className="min-w-0">
      {(block.todoId || block.private) && (
        <p className="text-[11.5px] text-[var(--text-secondary)]">
          {[block.todoId, block.private && "Private board", left].filter(Boolean).join(" · ")}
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

/** What a sheet's heading says is left to do; the popover shows the whole progress instead. */
function SheetHeader({ block, data }: Pick<BlockDetailProps, "block" | "data">) {
  const remaining = useBlockSchedule(block.todoId!).data?.remainingMin
  return <Header block={block} data={data} left={remaining === null || remaining === undefined ? undefined : `${formatMinutes(remaining)} left`} />
}

/** Done, part done, pin and re-plan, as this block allows them (FR-008). */
function actionsFor(block: BlockWire, actions: BlockActions, skippable: boolean): BlockAction[] {
  const open = !isDone(block)
  const list: Array<BlockAction | false> = [
    open && { icon: Check, label: "Mark done", hint: `Counts the full ${formatMinutes(actions.length)}`, run: actions.markDone },
    open && actions.length - block.doneMin > PART_MIN &&
      { icon: Clock, label: `Mark ${PART_MIN}m done`, hint: "The rest stays scheduled", run: actions.markPart },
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

function Move({ block, actions, sheet, onClose }: { block: BlockWire; actions: BlockActions; sheet: boolean; onClose: () => void }) {
  const zone = useTimeZone()
  const [open, setOpen] = useState(sheet)
  const at = zoned(block.start, zone)
  if (!isMovable(block)) return null
  if (!open) {
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)} className="w-full">
        <ArrowRight aria-hidden />
        Move…
      </Button>
    )
  }
  return (
    <section aria-label="Move to" className="flex flex-col gap-2 rounded-[var(--radius-lg)] bg-surface-secondary p-2.5">
      <h4 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]"><ArrowRight size={13} aria-hidden />Move to</h4>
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

function Actions({ block, sheet = false, onClose, actions, owner }: BlockDetailProps & { actions: BlockActions }) {
  const navigate = useNavigate()
  // An occurrence that is still open can be skipped by hand.
  const found = useOccurrences(owner).get(block.todoId ?? "")
  const skippable = found !== undefined && found.occurrence.closedAt === null
  const openTodo = () => { onClose(); void navigate(`/todos/${encodeURIComponent(block.todoId!)}`) }
  return (
    <div className="flex flex-col gap-2">
      {isDone(block) && <p className="text-[12px] text-[var(--text-secondary)]">Done: {formatMinutes(actions.length)} counted</p>}
      <ActionList actions={actionsFor(block, actions, skippable)} sheet={sheet} disabled={actions.pending} />
      <Move block={block} actions={actions} sheet={sheet} onClose={onClose} />
      <Button variant="secondary" onClick={openTodo} className="w-full max-[700px]:!h-11">
        <ExternalLink aria-hidden />
        Open Todo
      </Button>
      {actions.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{actions.error}</p>}
    </div>
  )
}

/** The reason stored with it, or that there is one the reader may not have. */
function WhyHere({ block }: { block: BlockWire }) {
  const why = block.reasonWithheld ? WITHHELD : block.reason
  if (!why) return null
  return (
    <p className="text-[12px] text-[var(--text-secondary)]">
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
  return (
    <div className="flex flex-col gap-2.5" data-testid="block-detail">
      {props.sheet && block.todoId ? <SheetHeader block={block} data={props.data} /> : <Header block={block} data={props.data} />}
      {block.todoId && !props.sheet && <BlockFacts todoId={block.todoId} data={props.data} actions={actions} />}
      <WhyHere block={block} />
      {block.todoId && late && <QuickFixes todoId={block.todoId} />}
      {block.todoId && <Actions {...props} actions={actions} />}
    </div>
  )
}
