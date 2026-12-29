import type { WorkItemCompactWire } from "@/lib/api"
import { STATUS_LABEL, stateKeyOf } from "@/lib/todos"
import { StateCircle } from "../state-glyph"

/** A card's status circle. Where the board offers its pickers it is a button that opens the Todo page's Status picker (card-menu.tsx
 *  finds it by `data-status-trigger`); elsewhere it only says the state. */
export function CardStatus({ item, opens }: { item: Pick<WorkItemCompactWire, "id" | "status">; opens: boolean }) {
  const keyOf = stateKeyOf(item.status)
  if (!opens) return <StateCircle keyOf={keyOf} size={16} className="mt-[2px] flex-none" />
  const name = STATUS_LABEL[item.status]
  return (
    <button
      type="button"
      data-status-trigger=""
      data-testid={`status-trigger-${item.id}`}
      aria-haspopup="menu"
      aria-label={`${name}. Change status of ${item.id}`}
      title={name}
      // The press is the circle's own: it neither lifts the card nor opens the Todo. The picker opens from the board's click handler.
      onPointerDown={(event) => event.stopPropagation()}
      // Raised above the card title's stretched hit area (card.tsx). The hit area is larger than the circle, with the margin taking it back, so the layout is the plain circle's.
      className="focus-outline relative z-[1] -mx-1 -mb-1 -mt-0.5 flex-none cursor-pointer rounded-full p-1 outline-none transition-colors duration-150 hover:bg-[var(--fill-secondary)] max-[700px]:-mx-2 max-[700px]:-mb-2 max-[700px]:-mt-1.5 max-[700px]:p-2"
    >
      <StateCircle keyOf={keyOf} size={16} decorative />
    </button>
  )
}
