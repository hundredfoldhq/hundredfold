/* Every filter behind one button: a list of the fields, a row opening its panel in place with a way back. The folded
 * toolbar draws it in a popover and the phone in a sheet. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, ChevronRight } from "@/components/ui/icon"
import type { FilterField } from "./filter-fields"

export interface MenuRow {
  id: string
  label: string
  value: string
  set: boolean
  panel: (done: () => void, touch: boolean) => ReactNode
}

export const menuRows = (fields: readonly FilterField[]): MenuRow[] =>
  fields.map((field) => ({ id: field.id, label: field.label, value: field.value ?? field.unset, set: field.value !== null, panel: field.panel }))

export function FilterMenu({ rows, touch = false, footer }: {
  rows: readonly MenuRow[]
  touch?: boolean
  /** Under the list, and under a row's panel, which says which row it is. */
  footer?: (open: string | null) => ReactNode
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [last, setLast] = useState<string | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const row = rows.find((candidate) => candidate.id === open)
  const back = () => { setLast(open); setOpen(null) }
  // Back on the list, the row that was opened takes the focus its panel had.
  useLayoutEffect(() => {
    if (open === null && last !== null) list.current?.querySelector<HTMLElement>(`[data-row="${last}"]`)?.focus()
  }, [open, last])
  if (row) {
    return (
      <div className="mem-menu">
        <button type="button" className="mem-menu__back" onClick={back}>
          <ArrowLeft size={16} aria-hidden />
          <span className="sr-only">Back to filters from </span>{row.label}
        </button>
        {row.panel(back, touch)}
        {footer?.(row.id)}
      </div>
    )
  }
  return (
    <div className="mem-menu">
      <ul ref={list}>
        {rows.map((each) => (
          <li key={each.id}>
            <button type="button" className="mem-menu__row" data-row={each.id} onClick={() => setOpen(each.id)}>
              <span>{each.label}</span>
              <span className={`mem-menu__value ${each.set ? "is-set" : ""}`}>{each.value}</span>
              <ChevronRight size={15} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {footer?.(null)}
    </div>
  )
}
