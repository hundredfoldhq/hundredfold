import { useRef } from "react"
import { createPortal } from "react-dom"
import type { MenuPoint } from "@/components/ui/context-menu"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { CloseGateNote, useCloseGate } from "../pickers/close-gate"
import { PickerPopover, PickerSheet } from "../pickers/picker-shell"
import { StatusPickerContent } from "../pickers/status-picker-content"
import { asDetail } from "./assign-menu"
import { useCloseOnOuterScroll } from "./assign-popover"
import type { MoveOptions } from "./move-menu"

/* The picker a card's status circle opens: the Todo page's Status picker, so a Todo can be moved (closed, sent back) from the
 * board. On desktop a popover under the circle; on a phone the same list as a bottom sheet. It reads the Todo's own sub-Todos for
 * the close gate, as the board holds counts for only some of its cards. A choice goes through the board's own move, as the card
 * menu's and "Move to…" rows do, so the card moves at once and a refusal says why. */

export function StatusPopover({ item, sheet, point, onClose, onMove }: {
  item: WorkItemCompactWire
  sheet: boolean
  point: MenuPoint
  onClose: () => void
  onMove: (to: WorkItemStatusWire, options?: MoveOptions) => void
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  useCloseOnOuterScroll(anchor, onClose, !sheet)
  const gate = useCloseGate(item.id, true)
  const ready = !gate.pending && !gate.failed
  const content = ready
    ? <StatusPickerContent detail={asDetail(item)} sheet={sheet} onDone={onClose} {...gate.counts} commit={onMove} />
    : <CloseGateNote failed={gate.failed} />
  if (sheet) return <PickerSheet title="Status" onClose={onClose} testId="status-picker">{content}</PickerSheet>
  return createPortal(
    <span ref={anchor} className="fixed z-50 size-0" style={{ left: point.x, top: point.y }}>
      {/* Keyed so that the popover mounts afresh with its rows: it focuses the current one as it mounts. */}
      <PickerPopover key={String(ready)} label={`Status of ${item.id}`} onClose={onClose} testId="status-picker">
        {content}
      </PickerPopover>
    </span>,
    document.body,
  )
}
