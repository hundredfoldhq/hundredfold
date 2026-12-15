import type { ViewMode } from "./model"

/* Day | Week | 7 days: native radios in HeroUI's tabs classes, as the board's view switch is. */

const VIEWS: readonly { id: ViewMode; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "7days", label: "7 days" },
]

export function ViewSwitch({ value, onChange }: { value: ViewMode; onChange: (view: ViewMode) => void }) {
  return (
    <div className="tabs" data-orientation="horizontal">
      <div className="tabs__list-container">
        <div role="radiogroup" aria-label="Calendar view" className="tabs__list" data-orientation="horizontal">
          {VIEWS.map((view) => (
            <label key={view.id} className="tabs__tab h-9 min-w-14 cursor-pointer whitespace-nowrap has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--accent)] max-[700px]:h-11" data-selected={value === view.id}>
              <input type="radio" name="calendar-view" value={view.id} checked={value === view.id} onChange={() => onChange(view.id)} className="sr-only" />
              {view.label}
            </label>
          ))}
        </div>
      </div>
    </div>
  )
}
