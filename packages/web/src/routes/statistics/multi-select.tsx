import { useEffect, useId, useRef, useState } from "react"
import { ChevronDownIcon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

export interface ChoiceOption {
  value: string
  label: string
  /** What the button and its name say when this is the one chosen, where the list's heading is not beside it ("Claude: Work"). */
  summary?: string
}

/** Options listed under a heading, with, when there is more than one, a choice that picks all of them at once. */
export interface ChoiceGroup {
  id: string
  label: string
  options: ChoiceOption[]
  /** What the choice for the whole group is called ("All Claude accounts"); absent for a group of one. */
  allLabel?: string
}

/** A change to what is chosen, worked out from what is chosen when it is applied: two quick ticks both count, though the
 *  second comes before the first is drawn. */
type Change = (change: (current: string[]) => string[]) => void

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
          "focus-outline inline-flex min-h-11 max-w-full items-center gap-2 rounded-full px-3 text-left text-[length:var(--text-footnote)] font-[var(--weight-medium)] transition-colors",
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

function OptionRow({ option, selected, onToggle }: { option: ChoiceOption; selected: string[]; onToggle: (value: string) => void }) {
  return (
    <li>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-md)] px-2 py-2 text-[length:var(--text-footnote)] text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)]">
        <input type="checkbox" checked={selected.includes(option.value)} onChange={() => onToggle(option.value)} className="size-4 shrink-0 accent-[var(--accent)]" />
        <span className="min-w-0 break-words" title={option.value}>{option.label}</span>
      </label>
    </li>
  )
}

/** The choice that picks every option of a group: ticked when all are, "mixed" when only some are. */
function GroupChoice({ group, selected, onChange }: { group: ChoiceGroup; selected: string[]; onChange: Change }) {
  const box = useRef<HTMLInputElement>(null)
  const values = group.options.map((option) => option.value)
  const chosen = values.filter((value) => selected.includes(value)).length
  const all = chosen === values.length
  useEffect(() => {
    if (box.current) box.current.indeterminate = chosen > 0 && !all
  }, [chosen, all])
  const toggle = () => onChange((current) => (values.every((value) => current.includes(value)) ? current.filter((value) => !values.includes(value)) : [...current, ...values.filter((value) => !current.includes(value))]))
  return (
    <li>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-md)] px-2 py-2 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)]">
        <input ref={box} type="checkbox" data-group-choice={group.id} checked={all} onChange={toggle} className="size-4 shrink-0 accent-[var(--accent)]" />
        <span className="min-w-0 break-words">{group.allLabel}</span>
      </label>
    </li>
  )
}

function GroupedChoices({ groups, searching, selected, onToggle, onChange }: { groups: ChoiceGroup[]; searching: boolean; selected: string[]; onToggle: (value: string) => void; onChange: Change }) {
  const prefix = useId()
  return (
    <ul className="flex flex-col gap-1">
      {groups.map((group) => (
        <li key={group.id} role="group" aria-labelledby={`${prefix}-${group.id}`}>
          <p id={`${prefix}-${group.id}`} className="px-2 pb-0.5 pt-2 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-secondary)]">
            {group.label}
          </p>
          <ul>
            {group.allLabel && !searching ? <GroupChoice group={group} selected={selected} onChange={onChange} /> : null}
            {group.options.map((option) => (
              <OptionRow key={option.value} option={option} selected={selected} onToggle={onToggle} />
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function Choices({ shown, emptyText, selected, onToggle }: { shown: ChoiceOption[]; emptyText: string | null; selected: string[]; onToggle: (value: string) => void }) {
  const hint = "px-2 py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"
  if (emptyText) return <p className={hint}>{emptyText}</p>
  if (shown.length === 0) return <p className={hint}>No match.</p>
  return (
    <ul>
      {shown.map((option) => (
        <OptionRow key={option.value} option={option} selected={selected} onToggle={onToggle} />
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
      <Input id={id} type="search" className="h-11" value={value} onChange={(event) => onChange(event.target.value)} placeholder={`Search ${label.toLowerCase()}`} />
    </div>
  )
}

/** What an option is called on the button: its summary where it has one, else its label; a value nobody lists is itself. */
function labelFor(options: ChoiceOption[], value: string): string {
  const option = options.find((entry) => entry.value === value)
  return option ? (option.summary ?? option.label) : value
}

/** The options a search leaves, flat and under their headings (a heading with none left goes). */
function searched(options: ChoiceOption[], groups: ChoiceGroup[] | undefined, needle: string) {
  const keep = (list: ChoiceOption[]) => (needle ? list.filter((option) => matches(option, needle)) : list)
  return { shown: keep(options), shownGroups: groups?.map((group) => ({ ...group, options: keep(group.options) })).filter((group) => group.options.length > 0) }
}

const matches = (option: ChoiceOption, needle: string) => option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle)

/**
 * A filter that takes several values: a button that says what is chosen, over a popover of checkboxes. The values of
 * one filter are OR-ed, so ticking more widens what is shown. What the address already holds is always listed, even
 * when the date range has none of it, so it can be unticked.
 */
export function MultiSelect({ label, loaded, options, groups, selected, onChange }: {
  label: string
  /** Whether there is an answer to take the options from. */
  loaded: boolean
  /** Every option, flat: what the button and its search read. */
  options: ChoiceOption[]
  /** The same options under headings, each with a choice for the whole group. Without it the list is flat. */
  groups?: ChoiceGroup[]
  selected: string[]
  onChange: Change
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const labelOf = (value: string) => labelFor(options, value)
  const summary = selected.length < 2 ? (selected[0] === undefined ? "All" : labelOf(selected[0])) : `${selected.length} selected`
  const needle = search.trim().toLowerCase()
  const { shown, shownGroups } = searched(options, groups, needle)
  const toggle = (value: string) => onChange((current) => (current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value]))
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch("") }}>
      <Trigger label={label} selected={selected} summary={summary} labelOf={labelOf} />
      <PopoverContent aria-label={`${label} filter`} align="start" sideOffset={6} collisionPadding={16} className="max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[var(--radius-lg)] p-2">
        {options.length > SEARCH_FROM ? <SearchBox label={label} value={search} onChange={setSearch} /> : null}
        {shownGroups && shown.length > 0 && options.length > 0 ? (
          <GroupedChoices groups={shownGroups} searching={needle !== ""} selected={selected} onToggle={toggle} onChange={onChange} />
        ) : (
          <Choices shown={shown} emptyText={options.length > 0 ? null : loaded ? "Nothing in this date range." : "Not loaded yet."} selected={selected} onToggle={toggle} />
        )}
        {selected.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange(() => [])}
            className="focus-outline mt-1 min-h-11 w-full rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-tertiary)]"
          >
            Clear {label.toLowerCase()}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
