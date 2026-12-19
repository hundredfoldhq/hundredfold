import type { ViewMode } from "./model"

/* Day | Week | Month | Agenda: native radios in the toolbar's own segments, as the board's view switch is. A phone has Day, Agenda and
 * Month: its Agenda is the list a week of it used to be. */

export const VIEWS: readonly { id: ViewMode; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "agenda", label: "Agenda" },
]

/** What a phone's view menu offers, and in this order. */
export const PHONE_VIEWS: readonly { id: PhoneView; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "agenda", label: "Agenda" },
  { id: "month", label: "Month" },
]

export type PhoneView = Exclude<ViewMode, "week">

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
