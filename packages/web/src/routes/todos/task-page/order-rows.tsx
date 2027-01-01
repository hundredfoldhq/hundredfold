import { Link } from "react-router-dom"
import { X } from "@/components/ui/icon"
import {
  BEFORE_WORDS, beforeNote, canSetAside, endName, KIND_WORDS, stateNote,
  type AfterOrderWire, type HeldChooser, type OrderDraft, type OrdersWire,
} from "@/lib/orders"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import { OrderEndName } from "@/routes/calendar/orders/order-end"
import type { TodoOrders } from "./use-todo-orders"

/* The orders among a Todo's links (specs/024-calendar-order): what it comes after and before, and what a "Blocked by"
 * link says of itself on the calendar. */

export const ROW = "group/rel -mx-2.5 flex min-h-9 flex-wrap items-center gap-x-2.5 rounded-[10px] px-2.5 py-[5px] text-[13.5px] hover:bg-[var(--fill-quaternary)]"
export const ROW_LABEL = "w-[146px] flex-none pl-[30px] max-sm:w-[112px] max-sm:pl-0"
/** Shown when the row is pointed at or focused, and always where there is no pointer. */
export const ROW_CONTROL = "opacity-0 transition-opacity focus-visible:opacity-100 group-hover/rel:opacity-100 pointer-coarse:opacity-100"
const TEXT_ACTION = "focus-outline min-h-6 rounded-md px-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)] pointer-coarse:min-h-11"

/** The column of what a row names, with what the calendar says of it under it. */
export const ROW_ENTITY = "flex min-w-[140px] flex-1 flex-col"

export const RowLine = ({ children }: { children: React.ReactNode }) => (
  <span className="text-[11.5px] leading-snug text-[var(--text-tertiary)]">{children}</span>
)

/** A change made on a row, which keeps the focus once the row is drawn again. */
export type Act = (entry: AfterOrderWire, drafts: OrderDraft[]) => void

/** "Set aside" while it counts, and "Count again" once a person has set it aside. */
export function AsideAction({ entry, label, act }: { entry: AfterOrderWire; label: string; act: Act }) {
  const named = `${label} ${endName(entry.earlier)}`
  if (entry.state === "set_aside") {
    return <button type="button" className={TEXT_ACTION} aria-label={`Count ${named} again`} onClick={() => act(entry, [{ do: "count", order: entry.id }])}>Count again</button>
  }
  if (!canSetAside(entry.state)) return null
  return <button type="button" className={`${TEXT_ACTION} ${ROW_CONTROL}`} aria-label={`Set aside ${named}`} onClick={() => act(entry, [{ do: "set_aside", order: entry.id }])}>Set aside</button>
}

/** What a "Blocked by" row says of the calendar. Of one that counts, is done with or is not on the calendar there is nothing to say. */
export function linkNote(entry: AfterOrderWire, chooser: HeldChooser): string | null {
  if (entry.state === "done" || entry.state === "before_orders" || entry.state === "not_planned") return null
  if (entry.state === "set_aside") return "Set aside on the calendar"
  return stateNote(entry.state, chooser)
}

export function heldChooser(todo: TodoOrders): HeldChooser {
  if (!todo.orders.held) return "nobody"
  return todo.apply ? "reader" : "another"
}

export function RemoveControl({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={`focus-outline grid size-6 flex-none place-items-center rounded-md text-[var(--text-quaternary)] outline-none hover:text-[var(--text-secondary)] pointer-coarse:size-11 ${ROW_CONTROL}`}
    >
      <X size={12} aria-hidden />
    </button>
  )
}

/** An order set on this Todo, or on the repeat it is a day of, which is changed there. */
export function AfterRow({ entry, todo, act, onRemove }: { entry: AfterOrderWire; todo: TodoOrders; act: Act; onRemove: () => void }) {
  const label = KIND_WORDS[entry.kind]
  const fromRepeat = entry.from === "series"
  const chooser = heldChooser(todo)
  const note = entry.kind === "blocked_by" ? linkNote(entry, chooser) : stateNote(entry.state, chooser, todo.closed)
  return (
    <div className={ROW} data-testid={`order-row-${entry.id}`} data-order-row={entry.earlier?.id ?? entry.id}>
      <span className={`${ROW_LABEL} text-[var(--text-tertiary)]`}>{label}</span>
      <span className={ROW_ENTITY}>
        <OrderEndName end={entry.earlier} />
        {note && <RowLine>{note}</RowLine>}
        {fromRepeat && (
          <RowLine>
            Set on its repeat.
            {todo.openRepeat && (
              <>
                {" "}
                <Link to={CALENDAR_TAB_HREF} onClick={todo.openRepeat} className="focus-outline rounded-sm font-semibold text-[var(--accent)] outline-none">Open the repeat</Link>
              </>
            )}
          </RowLine>
        )}
      </span>
      {!fromRepeat && todo.apply && (
        <span className="ml-auto flex flex-none items-center gap-1">
          <AsideAction entry={entry} label={label} act={act} />
          {entry.kind !== "blocked_by" && <RemoveControl label={`Remove ${label} ${endName(entry.earlier)}`} onClick={onRemove} />}
        </span>
      )}
    </div>
  )
}

export function BeforeRow({ entry }: { entry: OrdersWire["before"][number] }) {
  const note = beforeNote(entry.state, entry.later)
  return (
    <div className={ROW} data-testid={`order-before-${entry.id}`}>
      <span className={`${ROW_LABEL} text-[var(--text-tertiary)]`}>{BEFORE_WORDS}</span>
      <span className={ROW_ENTITY}>
        <OrderEndName end={entry.later} />
        {note && <RowLine>{note}</RowLine>}
      </span>
    </div>
  )
}
