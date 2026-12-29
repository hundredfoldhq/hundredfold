import { useRef } from "react"
import { createPortal } from "react-dom"
import type { MenuPoint } from "@/components/ui/context-menu"
import type { WorkItemCompactWire } from "@/lib/api"
import { PickerPopover, PickerSheet } from "../pickers/picker-shell"
import { ParentMover } from "../task-page/parent-rail-row"
import { useCloseOnOuterScroll } from "./assign-popover"

/* The picker a card's parent chip opens: the Todo page's Parent picker, so a sub-Todo can be moved to top level or under another
 * Todo from the board. On desktop a popover over the chip; on a phone the same list as a bottom sheet. */

export function ParentPopover({ item, sheet, point, onClose, onMoved }: { item: WorkItemCompactWire; sheet: boolean; point: MenuPoint; onClose: () => void; onMoved: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null)
  useCloseOnOuterScroll(anchor, onClose, !sheet)
  const content = <ParentMover itemId={item.id} parentId={item.parentId ?? null} rootId={item.rootId ?? item.id} sheet={sheet} onMoved={onMoved} />
  if (sheet) return <PickerSheet title="Parent" onClose={onClose} testId="parent-picker">{content}</PickerSheet>
  return createPortal(
    <span ref={anchor} className="fixed z-50 size-0" style={{ left: point.x, top: point.y }}>
      <PickerPopover label={`Parent of ${item.id}`} onClose={onClose} autoFocusFirst={false} testId="parent-picker">
        {content}
      </PickerPopover>
    </span>,
    document.body,
  )
}
