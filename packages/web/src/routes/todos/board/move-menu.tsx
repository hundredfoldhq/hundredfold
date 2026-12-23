import { useEffect } from "react"
import { ArrowRightLeft, Layers } from "@/components/ui/icon"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { STATUS_LABEL } from "@/lib/todos"
import { isCloseGated, legalTargets, type CloseGateCounts } from "@/lib/legal-targets"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useCardCloseGate } from "../pickers/close-gate"
import { StatusCircle } from "../state-glyph"
import { preloadSubBoardDialog } from "./sub-board-dialog-lazy"
import { CLOSED_STATUSES, OPEN_COLUMN_ORDER } from "./status-scope"

/** The columns left to right, as the board shows them. */
const COLUMN_ORDER = [...OPEN_COLUMN_ORDER, ...CLOSED_STATUSES]

/* "Move to…" on a card, the phone's way to change a card's column (the desktop
 * drags). The menu lists the current column, marked, and every column the card
 * can legally go to: the same legalTargets() map the drag, the pickers and the
 * Needs-you menu read. A gated move shows with its reason and cannot be chosen.
 * Done and Cancelled wait for the card's sub-task counts: an unread tree is not an empty one.
 * A Done over open sub-tasks is live, as it is in the task page's status picker:
 * the row says what else it closes ("also closes N open sub-tasks") and choosing
 * it sends the cascade close. A drag is the one place that stays out of it: there
 * is no row to say so (canDropOn). */

/** What a move asks of the commit beyond the status: a close that takes the open sub-tasks with it. */
export interface MoveOptions {
  cascade?: boolean
}

export interface MoveToMenuProps {
  item: WorkItemCompactWire
  /** The close gate's counts, where the board holds the card's tree. Absent = the menu reads the Todo's own when it opens. */
  held?: CloseGateCounts
  onMove: (item: WorkItemCompactWire, to: WorkItemStatusWire, options?: MoveOptions) => void
  /** Offers "View as board" for a Todo that has sub-Todos, the phone's way to the card's context-menu row. Absent = no row. */
  onViewAsBoard?: (id: string) => void
}

/** The menu's rows: the current column, then each column the card can go to. The card's context menu reads
 *  the same rows, so a move is offered, gated and explained identically wherever it is made. Without counts, the moves the
 *  close gate weighs are listed but cannot be chosen, and say why. */
export function moveRows(item: WorkItemCompactWire, gate: { counts: CloseGateCounts | undefined; failed: boolean }) {
  const targets = legalTargets(item.status, gate.counts)
  const unread = gate.failed ? "Sub-tasks could not be read" : "Checking sub-tasks…"
  return COLUMN_ORDER.flatMap((status) => {
    if (status === item.status) return [{ status, disabled: false, reason: undefined, cascade: false }]
    const target = targets.find((t) => t.status === status)
    if (!target) return []
    if (!gate.counts && isCloseGated(status)) return [{ status, disabled: true, reason: unread, cascade: false }]
    return [{ status, disabled: target.gated, reason: target.reason, cascade: target.cascade === true }]
  })
}

/** The commit options a row carries: the cascade close sends `cascade`, every other move sends nothing extra. */
export const moveOptionsOf = (row: { cascade: boolean }): MoveOptions | undefined => (row.cascade ? { cascade: true } : undefined)

function ViewAsBoardItem({ id, onViewAsBoard }: { id: string; onViewAsBoard: (id: string) => void }) {
  // The pop-up is a chunk of its own: fetch it while the menu is open, so the tap that chooses the row finds it loaded.
  useEffect(preloadSubBoardDialog, [])
  return (
    <>
      <DropdownMenuItem
        data-testid={`board-view-board-${id}`}
        onSelect={() => onViewAsBoard(id)}
        className="min-h-11 gap-2 rounded-[9px] px-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)]"
      >
        <Layers size={16} aria-hidden />
        View as board
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}

/** The columns, mounted only while the menu is open, so a card's tree is read only for a menu someone is looking at. */
function MoveRows({ item, held, onMove }: Pick<MoveToMenuProps, "item" | "held" | "onMove">) {
  const rows = moveRows(item, useCardCloseGate(item.id, held))
  return (
    <DropdownMenuRadioGroup value={item.status} aria-label="Move to" onValueChange={(to) => {
      if (to === item.status) return
      const row = rows.find((candidate) => candidate.status === to)
      onMove(item, to as WorkItemStatusWire, row ? moveOptionsOf(row) : undefined)
    }}>
      {rows.map((row) => (
        <DropdownMenuRadioItem
          key={row.status}
          value={row.status}
          disabled={row.disabled}
          data-testid={`board-move-${item.id}-${row.status}`}
          className="min-h-11 rounded-[9px] pl-8 pr-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)]"
        >
          <span className="flex flex-col items-start">
            <span className="flex items-center gap-2">
              <StatusCircle status={row.status} size={18} decorative />
              {STATUS_LABEL[row.status]}
            </span>
            {row.reason && <span className="pl-[26px] text-[11px] font-normal text-[var(--text-tertiary)]">{row.reason}</span>}
          </span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

export function MoveToMenu({ item, held, onMove, onViewAsBoard }: MoveToMenuProps) {
  // A tap here is not a tap on the card: the menu is portalled, but React events still bubble
  // through it to the card's own click, which opens the Todo.
  return (
    <span className="contents" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid={`board-move-${item.id}`}
            aria-label={`Move ${item.id} to…`}
            className="focus-outline relative z-[1] -my-3 -mr-1 grid h-[38px] w-11 flex-none place-items-center rounded-full text-[var(--text-tertiary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)] data-[menu-open]:bg-[var(--fill-tertiary)]"
          >
            <ArrowRightLeft size={15} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[220px] rounded-[var(--radius-lg)] p-1.5">
          {onViewAsBoard && <ViewAsBoardItem id={item.id} onViewAsBoard={onViewAsBoard} />}
          <DropdownMenuLabel className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[.04em] text-[var(--text-tertiary)]">
            Move to
          </DropdownMenuLabel>
          <MoveRows item={item} held={held} onMove={onMove} />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
