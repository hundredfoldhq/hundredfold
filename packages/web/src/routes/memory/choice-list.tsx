import { useId, useState, type ReactNode } from "react"
import { Check } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"

export interface Choice {
  value: string
  label: string
  hint?: string
  /** A mark before the name: a lock, the strength bars. */
  lead?: ReactNode
  /** A short word after it: a role, "No new entries". */
  note?: string
  count?: number
  /** Shown, and not to be picked. */
  disabled?: boolean
}

export function ChoiceBody({ choice }: { choice: Choice }) {
  return (
    <>
      <span className="mem-opt__t">
        <span className="mem-opt__n">{choice.lead}{choice.label}</span>
        {choice.hint && <span className="mem-opt__s">{choice.hint}</span>}
      </span>
      {choice.note && <span className="mem-opt__note">{choice.note}</span>}
      {choice.count !== undefined && <span className="mem-opt__num">{choice.count.toLocaleString("en-GB")}</span>}
    </>
  )
}

/** A list where pressing one is the whole act, and closes what it is in. Buttons, not radios: an arrow key on a radio
 *  picks as it moves, which would close the list on the way to the choice. */
export function ChoiceButtons({ label, choices, selected, onPick }: {
  label: string
  choices: readonly Choice[]
  selected: string
  onPick: (value: string) => void
}) {
  return (
    <ul className="mem-pick__list" aria-label={label}>
      {choices.map((choice) => (
        <li key={choice.value}>
          <button type="button" className="mem-opt" disabled={choice.disabled} aria-pressed={choice.value === selected} autoFocus={choice.value === selected} onClick={() => onPick(choice.value)}>
            <span className="mem-opt__check" aria-hidden>{choice.value === selected && <Check size={16} />}</span>
            <ChoiceBody choice={choice} />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** One of several, as native radios: the arrow keys move between them and a screen reader counts them. */
export function ChoiceList({ label, choices, selected, onPick, search, autoFocus }: {
  label: string
  choices: readonly Choice[]
  selected: string
  onPick: (value: string) => void
  /** The placeholder of a box that narrows the list by name; no box without it. */
  search?: string
  autoFocus?: boolean
}) {
  const name = useId()
  const [text, setText] = useState("")
  const needle = text.trim().toLowerCase()
  const shown = needle ? choices.filter((choice) => choice.label.toLowerCase().includes(needle)) : choices
  const focusable = shown.find((choice) => choice.value === selected) ?? shown[0]
  return (
    <div className="mem-pick">
      {search && <Input type="search" aria-label={search} placeholder={search} autoFocus={autoFocus} value={text} onChange={(event) => setText(event.target.value)} />}
      <div role="radiogroup" aria-label={label} className="mem-pick__list">
        {shown.map((choice) => (
          <label key={choice.value} className="mem-opt">
            <input
              type="radio"
              className="mem-radio"
              name={name}
              checked={choice.value === selected}
              disabled={choice.disabled}
              autoFocus={!search && autoFocus && choice === focusable}
              onChange={() => onPick(choice.value)}
            />
            <ChoiceBody choice={choice} />
          </label>
        ))}
        {shown.length === 0 && <p className="mem-pick__none">No match.</p>}
      </div>
    </div>
  )
}
