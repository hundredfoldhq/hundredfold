import type { ViewMode } from "./model"

/* Day | Week | Month: native radios in the toolbar's own segments, as the board's view switch is. */

export const VIEWS: readonly { id: ViewMode; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
]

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
