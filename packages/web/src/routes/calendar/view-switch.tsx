import type { ViewMode } from "./model"

/* Day | Week | Month | Agenda: native radios in the toolbar's own segments, as the board's view switch is. A phone and the
 * sidebar have Day, Agenda and Month: seven days side by side have no room there, and the row of days over their Day is the week. */

export const VIEWS: readonly { id: ViewMode; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "agenda", label: "Agenda" },
]

/** What the view menu of a phone and of the sidebar offers, and in this order. */
export const NARROW_VIEWS: readonly { id: NarrowView; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "agenda", label: "Agenda" },
  { id: "month", label: "Month" },
]

export type NarrowView = Exclude<ViewMode, "week">

export function ViewSwitch({ value, onChange }: { value: ViewMode; onChange: (view: ViewMode) => void }) {
  return (
    <div role="radiogroup" aria-label="Calendar view" className="cal-seg">
      {VIEWS.map((view) => (
        <label key={view.id} data-selected={value === view.id}>
          <input type="radio" name="calendar-view" value={view.id} checked={value === view.id} onChange={() => onChange(view.id)} className="sr-only" />
          {view.label}
        </label>
      ))}
    </div>
  )
}
