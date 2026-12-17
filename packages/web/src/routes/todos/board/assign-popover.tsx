import { createPortal } from "react-dom"
import type { MenuPoint } from "@/components/ui/context-menu"
import type { WorkItemCompactWire } from "@/lib/api"
import type { AssignSlot } from "../assignee-circles"
import { AssigneePickerContent } from "../pickers/picker-contents"
import { PersonPickerContent } from "../pickers/person-picker-content"
import { PickerPopover, PickerSheet } from "../pickers/picker-shell"
import { asDetail, type CardAssign } from "./assign-menu"

/* The picker a card's assignee circle opens, straight from the press: the person circle the person picker, the employee circle the
 * employee picker, the same pickers the Todo page uses (and the same choice as the card menu's "Assign to" flyouts). On desktop a popover
 * under the circle; on a phone the same list as a bottom sheet. Choosing writes through the board's assign lane and starts nothing. */

export function AssignPopover({ item, slot, assign, point, onClose }: { item: WorkItemCompactWire; slot: AssignSlot; assign: CardAssign; point: MenuPoint; onClose: () => void }) {
  const detail = asDetail(item)
  const sheet = assign.sheet
  const content =
    slot === "employee"
      ? <AssigneePickerContent detail={detail} employees={assign.employees} sheet={sheet} onDone={onClose} commit={(employee) => assign.onEmployee(item, employee)} />
      : <PersonPickerContent detail={detail} sheet={sheet} onDone={onClose} commit={(person) => assign.onPerson(item, person)} board={item.department} />
  const label = `Assign ${item.id} to ${slot === "employee" ? "an employee" : "a person"}`
  if (sheet) {
    return <PickerSheet title={label} onClose={onClose} testId={`assign-picker-${slot}`}>{content}</PickerSheet>
  }
  // The popover is drawn against a zero-size anchor at the point, outside the card (and whatever clips it), as the card menu is.
  return createPortal(
    <span className="fixed z-50 size-0" style={{ left: point.x, top: point.y }}>
      <PickerPopover label={label} onClose={onClose} autoFocusFirst={slot === "person"} testId={`assign-picker-${slot}`}>
        {content}
      </PickerPopover>
    </span>,
    document.body,
  )
}
