import { useId, useState } from "react"
import { ChevronDownIcon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

export interface ChoiceOption {
  value: string
  label: string
}

/** A list this long gets a search box above it. */
const SEARCH_FROM = 8

function Trigger({ label, selected, summary, labelOf }: { label: string; selected: string[]; summary: string; labelOf: (value: string) => string }) {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        data-filter={label}
        aria-label={`${label}: ${selected.length === 0 ? "all" : selected.map(labelOf).join(", ")}`}
        className={cn(
          "focus-outline inline-flex min-h-[40px] max-w-full items-center gap-2 rounded-full px-3 text-left text-[length:var(--text-footnote)] font-[var(--weight-medium)] transition-colors",
          selected.length > 0 ? "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]" : "bg-[var(--fill-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]",
        )}
      >
        <span className="shrink-0">{label}</span>
        <span className="min-w-0 truncate font-[var(--weight-regular)]">{summary}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
      </button>
    </PopoverTrigger>
  )
}

function Choices({ shown, emptyText, selected, onToggle }: { shown: ChoiceOption[]; emptyText: string | null; selected: string[]; onToggle: (value: string) => void }) {
  const hint = "px-2 py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"
  if (emptyText) return <p className={hint}>{emptyText}</p>
  if (shown.length === 0) return <p className={hint}>No match.</p>
  return (
    <ul>
      {shown.map((option) => (
        <li key={option.value}>
          <label className="flex min-h-[40px] cursor-pointer items-start gap-3 rounded-[var(--radius-md)] px-2 py-2 text-[length:var(--text-footnote)] text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)]">
            <input type="checkbox" checked={selected.includes(option.value)} onChange={() => onToggle(option.value)} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
            <span className="min-w-0 break-words" title={option.value}>{option.label}</span>
          </label>
        </li>
      ))}
    </ul>
  )
}

function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId()
  return (
    <div className="p-1">
      <label htmlFor={id} className="sr-only">
        Search {label.toLowerCase()}
      </label>
      <Input id={id} type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={`Search ${label.toLowerCase()}`} />
    </div>
  )
}

const matches = (option: ChoiceOption, needle: string) => option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle)

/**
 * A filter that takes several values: a button that says what is chosen, over a popover of checkboxes. The values of
 * one filter are OR-ed, so ticking more widens what is shown. What the address already holds is always listed, even
 * when the date range has none of it, so it can be unticked.
 */
export function MultiSelect({ label, loaded, options, selected, onChange }: {
  label: string
  /** Whether there is an answer to take the options from. */
  loaded: boolean
  options: ChoiceOption[]
  selected: string[]
  onChange: (values: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const labelOf = (value: string) => options.find((option) => option.value === value)?.label ?? value
  const summary = selected.length < 2 ? (selected[0] === undefined ? "All" : labelOf(selected[0])) : `${selected.length} selected`
  const needle = search.trim().toLowerCase()
  const shown = needle ? options.filter((option) => matches(option, needle)) : options
  const toggle = (value: string) => onChange(selected.includes(value) ? selected.filter((entry) => entry !== value) : [...selected, value])
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch("") }}>
      <Trigger label={label} selected={selected} summary={summary} labelOf={labelOf} />
      <PopoverContent aria-label={`${label} filter`} align="start" sideOffset={6} collisionPadding={16} className="max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[var(--radius-lg)] p-2">
        {options.length > SEARCH_FROM ? <SearchBox label={label} value={search} onChange={setSearch} /> : null}
        <Choices shown={shown} emptyText={options.length > 0 ? null : loaded ? "Nothing in this date range." : "Not loaded yet."} selected={selected} onToggle={toggle} />
        {selected.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange([])}
            className="focus-outline mt-1 min-h-[36px] w-full rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-tertiary)]"
          >
            Clear {label.toLowerCase()}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
