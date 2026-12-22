import { useRef } from "react"
import { createPortal } from "react-dom"
import type { MenuPoint } from "@/components/ui/context-menu"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { PickerPopover, PickerSheet } from "../pickers/picker-shell"
import { StatusPickerContent } from "../pickers/status-picker-content"
import { asDetail } from "./assign-menu"
import { useCloseOnOuterScroll } from "./assign-popover"
import type { MoveOptions } from "./move-menu"

/* The picker a card's status circle opens: the Todo page's Status picker, so a Todo can be moved (closed, sent back) from the
 * board. On desktop a popover under the circle; on a phone the same list as a bottom sheet. A choice goes through the board's
 * own move, as the card menu's and "Move to…" rows do, so the card moves at once and a refusal says why. */

export function StatusPopover({ item, sheet, openChildren, point, onClose, onMove }: {
  item: WorkItemCompactWire
  sheet: boolean
  /** Sub-Todos not yet done or cancelled, at every level (the close gate's pre-check, as the board's other move menus count it). */
  openChildren: number
  point: MenuPoint
  onClose: () => void
  onMove: (to: WorkItemStatusWire, options?: MoveOptions) => void
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  useCloseOnOuterScroll(anchor, onClose, !sheet)
  const content = <StatusPickerContent detail={asDetail(item)} sheet={sheet} onDone={onClose} openChildren={openChildren} openDescendants={openChildren} commit={onMove} />
  if (sheet) return <PickerSheet title="Status" onClose={onClose} testId="status-picker">{content}</PickerSheet>
  return createPortal(
    <span ref={anchor} className="fixed z-50 size-0" style={{ left: point.x, top: point.y }}>
      <PickerPopover label={`Status of ${item.id}`} onClose={onClose} testId="status-picker">
        {content}
      </PickerPopover>
    </span>,
    document.body,
  )
}
