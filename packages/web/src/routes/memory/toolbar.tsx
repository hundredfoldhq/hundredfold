/* The list's own controls: the search, the order and the filters. */
import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { ChevronDown, Filter, Search, X } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select"
import { ChoiceButtons } from "./choice-list"
import type { FilterField } from "./filter-fields"
import { FilterMenu, menuRows, type MenuRow } from "./filter-menu"
import { cleared, filterCount, isNarrowed, MAX_QUERY, searchText, sortOf, type MemoryFilters, type MemorySort, type MemoryState } from "./filters"
import { entriesWords } from "./labels"
import { Sheet } from "./sheet"

/** How long the typing has to pause before the search is asked. */
const PAUSE_MS = 300

const SORT_WORD: Record<MemorySort, string> = { relevance: "Best match", newest: "Newest", strength: "Strongest" }

/** The search box. What is in it is the operator's until the address says something else: a link or the back button. */
function SearchBox({ filters, onQuery, onTyping, inputRef }: Pick<ToolbarProps, "filters" | "onQuery" | "onTyping"> & { inputRef: React.RefObject<HTMLInputElement | null> }) {
  const [text, setText] = useState(filters.q)
  const sent = useRef(filters.q)
  const latest = useRef(onQuery)
  latest.current = onQuery
  useEffect(() => {
    if (filters.q === sent.current) return
    sent.current = filters.q
    setText(filters.q)
  }, [filters.q])
  useEffect(() => {
    if (text === sent.current) return
    onTyping(text)
    const timer = window.setTimeout(() => {
      sent.current = text
      onTyping(null)
      latest.current(text)
    }, PAUSE_MS)
    return () => { window.clearTimeout(timer); onTyping(null) }
  }, [text, onTyping])
  return (
    <div className="mem-search">
      <Search size={16} aria-hidden />
      <input
        ref={inputRef} type="search" aria-label="Search memory" placeholder="Search memory" maxLength={MAX_QUERY}
        value={text} onChange={(event) => setText(event.target.value)}
      />
    </div>
  )
}

const sortChoices = (filters: MemoryFilters): MemorySort[] => (searchText(filters) ? ["relevance", "newest", "strength"] : ["newest", "strength"])

const sorted = (filters: MemoryFilters, sort: string): MemoryFilters => ({ ...filters, sort: sort === "relevance" ? null : (sort as MemorySort) })

function SortSelect({ filters, onChange }: { filters: MemoryFilters; onChange: (next: MemoryFilters) => void }) {
  const sort = sortOf(filters)
  return (
    <div className="mem-sort">
      <Select value={sort} onValueChange={(next) => onChange(sorted(filters, next))}>
        <SelectTrigger aria-label="Sort" className="mem-chip">
          <span><span className="mem-chip__k">Sort</span> {SORT_WORD[sort]}</span>
        </SelectTrigger>
        <SelectContent>
          {sortChoices(filters).map((value) => <SelectItem key={value} value={value}>{SORT_WORD[value]}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

function ChipPopover({ label, trigger, children }: { label: string; trigger: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent aria-label={label} sideOffset={6} className="mem-pop">{children(() => setOpen(false))}</PopoverContent>
    </Popover>
  )
}

function FieldChips({ fields, onClearAll }: { fields: readonly FilterField[]; onClearAll: (() => void) | null }) {
  return (
    <div className="mem-chips">
      {fields.map((field) => (
        <ChipPopover
          key={field.id}
          label={`${field.label} filter`}
          trigger={(
            <button type="button" className={`mem-chip ${field.value !== null ? "is-set" : ""}`}>
              <span className="mem-chip__k">{field.label}</span>
              <span className="mem-chip__v">{field.value ?? field.unset}</span>
              <ChevronDown size={12} aria-hidden />
            </button>
          )}
        >
          {(close) => field.panel(close, false)}
        </ChipPopover>
      ))}
      {onClearAll && <button type="button" className="mem-link" onClick={onClearAll}>Clear all</button>}
    </div>
  )
}

/** The six chips as one button, for a column too narrow for them (the stylesheet says when). */
function FoldedFilters({ fields, count }: { fields: readonly FilterField[]; count: number }) {
  return (
    <div className="mem-folded">
      <ChipPopover
        label="Filters"
        trigger={(
          <button type="button" className={`mem-chip ${count > 0 ? "is-set" : ""}`}>
            <Filter size={14} aria-hidden />
            <span>{count > 0 ? `Filters (${count})` : "Filters"}</span>
          </button>
        )}
      >
        {() => <FilterMenu rows={menuRows(fields)} />}
      </ChipPopover>
    </div>
  )
}

export interface ToolbarProps {
  filters: MemoryFilters
  onChange: (next: MemoryFilters) => void
  /** The search alone, written over whatever else has just been picked. */
  onQuery: (q: string) => void
  /** The words still waiting for the typing to pause, or null. */
  onTyping: (q: string | null) => void
  fields: readonly FilterField[]
  /** A list's true count, which a narrowed list says. A search has none. */
  total: number | null
  degraded: boolean
  /** Which entries are listed: an archive's count is always said, and its search is by words alone. */
  state: MemoryState
}

/** What the rows are, said when they change. A search is never said to have so many matches: it ranks near ones too. */
function countLine({ filters, total, degraded, state }: ToolbarProps): string {
  if (searchText(filters)) {
    if (degraded || state === "archived") return "Matched by words."
    return sortOf(filters) === "relevance" ? "Closest first. Some may not hold every word." : "Near matches are included."
  }
  if (total === null) return ""
  if (state === "archived") return `${total.toLocaleString("en-GB")} archived ${total === 1 ? "entry" : "entries"}`
  return filterCount(filters) > 0 ? entriesWords(total) : ""
}

export function DesktopToolbar(props: ToolbarProps) {
  const { filters, onChange, onQuery, onTyping, fields } = props
  const search = useRef<HTMLInputElement>(null)
  // The button goes with the last thing it clears, so the focus moves to the search first.
  const clearAll = () => { search.current?.focus(); onChange(cleared(filters)) }
  return (
    <div className="mem-tools" role="search" aria-label="Search and filters">
      <div className="mem-tools__row">
        <SearchBox filters={filters} onQuery={onQuery} onTyping={onTyping} inputRef={search} />
        <FoldedFilters fields={fields} count={filterCount(filters)} />
        <SortSelect filters={filters} onChange={onChange} />
      </div>
      <FieldChips fields={fields} onClearAll={isNarrowed(filters) ? clearAll : null} />
      <p className="mem-count" role="status">{countLine(props)}</p>
    </div>
  )
}

function AppliedChips({ fields, onClear }: { fields: readonly FilterField[]; onClear: (field: FilterField) => void }) {
  const set = fields.filter((field) => field.value !== null)
  if (set.length === 0) return null
  return (
    <ul className="mem-applied" aria-label="Filters set">
      {set.map((field) => (
        <li key={field.id}>
          <button type="button" aria-label={`Remove filter ${field.label}: ${field.value}`} onClick={() => onClear(field)}>
            <span>{field.label}: <strong>{field.value}</strong></span>
            <X size={14} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

function FilterSheet({ filters, onChange, fields, total, onClose }: ToolbarProps & { onClose: () => void }) {
  const sort: MenuRow = {
    id: "sort", label: "Sort", value: SORT_WORD[sortOf(filters)], set: false,
    panel: (done) => (
      <ChoiceButtons
        label="Sort" selected={sortOf(filters)} choices={sortChoices(filters).map((value) => ({ value, label: SORT_WORD[value] }))}
        onPick={(value) => { onChange(sorted(filters, value)); done() }}
      />
    ),
  }
  // Under the list it clears everything; under one field's panel, that field.
  const footer = (open: string | null) => {
    const field = fields.find((each) => each.id === open)
    const clear = field ? field.value !== null && { label: "Clear", to: field.clear } : { label: "Clear all", to: cleared(filters) }
    return (
      <div className="mem-sheet__acts">
        {clear && <Button variant="secondary" onClick={() => onChange(clear.to)}>{clear.label}</Button>}
        <Button onClick={onClose}>{total === null ? "Show results" : `Show ${entriesWords(total)}`}</Button>
      </div>
    )
  }
  return (
    <Sheet title="Filters" onClose={onClose}>
      <FilterMenu rows={[...menuRows(fields), sort]} touch footer={footer} />
    </Sheet>
  )
}

/** The phone's controls: the search, one filter button and, beside them, whatever the page adds. */
export function PhoneToolbar(props: ToolbarProps & { action: ReactNode }) {
  const { filters, onChange, onQuery, onTyping, fields, action } = props
  const [open, setOpen] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const filter = useRef<HTMLButtonElement>(null)
  const count = filterCount(filters)
  return (
    <div className="mem-tools" role="search" aria-label="Search and filters">
      <div className="mem-tools__row">
        <SearchBox filters={filters} onQuery={onQuery} onTyping={onTyping} inputRef={search} />
        <button ref={filter} type="button" className="mem-filterbtn" aria-haspopup="dialog" aria-label={count ? `Filters, ${count} set` : "Filters"} onClick={() => setOpen(true)}>
          <Filter size={18} aria-hidden />
          {count > 0 && <span className="mem-badge" aria-hidden>{count}</span>}
        </button>
        {action}
      </div>
      {/* A chip goes as it is pressed, so the focus moves to the filter button first. */}
      <AppliedChips fields={fields} onClear={(field) => { filter.current?.focus(); onChange(field.clear) }} />
      <p className="mem-count" role="status">{countLine(props)}</p>
      {open && <FilterSheet {...props} onClose={() => setOpen(false)} />}
    </div>
  )
}
