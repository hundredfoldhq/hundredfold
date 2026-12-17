import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  useId,
  type ReactNode,
  type RefObject,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Search, X } from '@/components/ui/icon'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { cn } from '@/lib/utils'
import type { Employee } from '@/lib/api'
import { useDepartmentName } from '@/hooks/use-department-name'

type PickerEmployee = Pick<Employee, 'name' | 'displayName' | 'department' | 'rank'>

export interface EmployeePickerLead {
  /** The row's accessible name. */
  label: string
  content: ReactNode
}

export interface EmployeePickerProps {
  employees: readonly PickerEmployee[]
  selected: string | null
  onSelect: (name: string | null) => void
  /** An optional first row, used only by chat for the COO. */
  lead?: EmployeePickerLead
  /** Rows shown as already added: they cannot be picked, and the arrow keys skip them. */
  added?: readonly string[]
  /** The listbox's accessible name. */
  label: string
  describedBy?: string
}

const RANK_LABELS: Record<string, string> = {
  executive: 'Exec',
  manager: 'Mgr',
  senior: 'Sr',
  employee: '',
}

/** Does this key press a single printable character that should auto-open search? */
function isFilterChar(e: ReactKeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false
  return e.key.length === 1 && /[a-z0-9]/i.test(e.key)
}

function filterEmployees(employees: readonly PickerEmployee[], search: string, departmentName: (slug: string) => string): PickerEmployee[] {
  if (!search.trim()) return [...employees]
  const q = search.toLowerCase()
  return employees.filter(
    e =>
      e.name?.toLowerCase().includes(q) ||
      e.displayName?.toLowerCase().includes(q) ||
      e.department?.toLowerCase().includes(q) ||
      (e.department ? departmentName(e.department).toLowerCase().includes(q) : false)
  )
}

function groupEmployees(filtered: readonly PickerEmployee[]): Map<string, PickerEmployee[]> {
  const map = new Map<string, PickerEmployee[]>()
  for (const emp of filtered) {
    const dept = emp.department || ''
    if (!map.has(dept)) map.set(dept, [])
    map.get(dept)!.push(emp)
  }
  return map
}

function flatEmployees(groups: Map<string, PickerEmployee[]>): PickerEmployee[] {
  const result: PickerEmployee[] = []
  for (const emps of groups.values()) result.push(...emps)
  return result
}

type NavRow = { kind: 'lead' } | { kind: 'employee'; employee: PickerEmployee }

function navigableRows(flatList: readonly PickerEmployee[], lead: EmployeePickerLead | undefined, addedSet: Set<string>): NavRow[] {
  const rows: NavRow[] = []
  if (lead) rows.push({ kind: 'lead' })
  for (const employee of flatList) {
    if (!addedSet.has(employee.name)) rows.push({ kind: 'employee', employee })
  }
  return rows
}

function navIndexMap(navigable: readonly NavRow[]): Map<string, number> {
  const map = new Map<string, number>()
  navigable.forEach((row, index) => {
    if (row.kind === 'employee') map.set(row.employee.name, index)
  })
  return map
}

function optionIdMap(baseId: string, flatList: readonly PickerEmployee[], lead: EmployeePickerLead | undefined): Map<string, string> {
  const ids = new Map<string, string>()
  flatList.forEach((employee, index) => {
    ids.set(employee.name, `${baseId}-option-${index + (lead ? 1 : 0)}`)
  })
  return ids
}

function usePickerModel(employees: readonly PickerEmployee[], lead: EmployeePickerLead | undefined, added: readonly string[]) {
  const baseId = useId()
  const departmentName = useDepartmentName()
  const [search, setSearch] = useState('')
  const addedSet = useMemo(() => new Set(added), [added])
  const filtered = useMemo(() => filterEmployees(employees, search, departmentName), [employees, search, departmentName])
  const groups = useMemo(() => groupEmployees(filtered), [filtered])
  const flatList = useMemo(() => flatEmployees(groups), [groups])
  const navigable = useMemo(() => navigableRows(flatList, lead, addedSet), [flatList, lead, addedSet])
  const navIndex = useMemo(() => navIndexMap(navigable), [navigable])
  const optionIds = useMemo(() => optionIdMap(baseId, flatList, lead), [baseId, flatList, lead])
  return { baseId, leadId: `${baseId}-option-lead`, search, setSearch, departmentName, addedSet, filtered, groups, navigable, navIndex, optionIds }
}

function usePickerFocus(searchOpen: boolean, listRef: RefObject<HTMLDivElement | null>, searchRef: RefObject<HTMLInputElement | null>) {
  const didMount = useRef(false)
  // Move focus when the search field is revealed (→ input) or collapsed (→ list),
  // but never on the initial mount (avoid stealing focus / scroll jump on open).
  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true
      return
    }
    if (searchOpen) searchRef.current?.focus()
    else listRef.current?.focus()
  }, [searchOpen, listRef, searchRef])
}

function useActiveScroll(activeId: string | undefined) {
  useEffect(() => {
    if (!activeId) return
    const item = document.getElementById(activeId)
    if (item && typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'nearest' })
  }, [activeId])
}

function useActiveRow(model: ReturnType<typeof usePickerModel>, highlight: number, onSelect: (name: string | null) => void) {
  const activeIndex = model.navigable.length === 0 ? -1 : Math.min(Math.max(highlight, 0), model.navigable.length - 1)
  const activeRow = activeIndex >= 0 ? model.navigable[activeIndex] : null
  const activeId = activeRow === null
    ? undefined
    : activeRow.kind === 'lead'
      ? model.leadId
      : model.optionIds.get(activeRow.employee.name)
  const selectHighlighted = useCallback(() => {
    if (activeIndex < 0) return
    const row = model.navigable[activeIndex]
    if (row.kind === 'lead') onSelect(null)
    else onSelect(row.employee.name)
  }, [activeIndex, model.navigable, onSelect])
  return { activeIndex, activeId, selectHighlighted }
}

interface PickerKeysArgs {
  setSearch: (value: string) => void
  setSearchOpen: (open: boolean) => void
  navigable: readonly NavRow[]
  activeIndex: number
  setHighlight: (index: number) => void
  selectHighlighted: () => void
}

function useNavKeys(navigable: readonly NavRow[], activeIndex: number, setHighlight: (index: number) => void, selectHighlighted: () => void) {
  return useCallback((e: ReactKeyboardEvent): boolean => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (navigable.length > 0) setHighlight(Math.min(activeIndex + 1, navigable.length - 1))
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (navigable.length > 0) setHighlight(Math.max(activeIndex - 1, 0))
      return true
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      selectHighlighted()
      return true
    }
    return false
  }, [navigable.length, activeIndex, setHighlight, selectHighlighted])
}

function usePickerKeys({ setSearch, setSearchOpen, navigable, activeIndex, setHighlight, selectHighlighted }: PickerKeysArgs) {
  const openSearch = useCallback((seed?: string) => {
    if (seed !== undefined) setSearch(seed)
    setSearchOpen(true)
  }, [setSearch, setSearchOpen])
  const closeSearch = useCallback(() => {
    setSearch('')
    setSearchOpen(false)
  }, [setSearch, setSearchOpen])
  const handleNavKeys = useNavKeys(navigable, activeIndex, setHighlight, selectHighlighted)

  // Keys while the clean list is focused (search collapsed)
  const handleListKeyDown = useCallback((e: ReactKeyboardEvent) => {
    if (handleNavKeys(e)) return
    if (e.key === '/') {
      // Reveal search without seeding the slash.
      e.preventDefault()
      openSearch()
    } else if (isFilterChar(e)) {
      // Type-to-filter: reveal the field seeded with this character.
      e.preventDefault()
      openSearch(e.key)
    }
  }, [handleNavKeys, openSearch])

  // Keys while the search field is focused (search open)
  const handleSearchKeyDown = useCallback((e: ReactKeyboardEvent) => {
    if (handleNavKeys(e)) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeSearch()
    }
  }, [handleNavKeys, closeSearch])

  return { openSearch, closeSearch, handleListKeyDown, handleSearchKeyDown }
}

function OpenSearch({ search, setSearch, inputRef, onKeyDown, onClose }: {
  search: string
  setSearch: (value: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  onKeyDown: (e: ReactKeyboardEvent) => void
  onClose: () => void
}) {
  return (
    <div className="flex items-center gap-1.5 w-full">
      <div className="relative flex-1">
        <Search
          size={15}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
        />
        <input
          ref={inputRef}
          type="text"
          placeholder="Filter people…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={onKeyDown}
          className="w-full h-[34px] max-md:h-11 pl-8 pr-3 text-[length:var(--text-footnote)] rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] text-[var(--text-primary)] outline-none font-[inherit] placeholder:text-[var(--text-tertiary)]"
        />
      </div>
      <button
        type="button"
        aria-label="Close search"
        onClick={onClose}
        className="flex items-center justify-center h-[34px] w-[34px] max-md:h-11 max-md:w-11 shrink-0 rounded-[var(--radius-md)] text-[var(--text-tertiary)] bg-transparent hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)] transition-colors outline-none"
      >
        <X size={16} />
      </button>
    </div>
  )
}

function ClosedSearch({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex items-center justify-between w-full pl-1">
      <span className="text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-tertiary)] uppercase tracking-wider">
        Team
      </span>
      <button
        type="button"
        aria-label="Search employees"
        onClick={onOpen}
        className="flex items-center justify-center h-[34px] w-[34px] max-md:h-11 max-md:w-11 shrink-0 rounded-[var(--radius-md)] text-[var(--text-tertiary)] bg-transparent hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)] transition-colors outline-none"
      >
        <Search size={16} />
      </button>
    </div>
  )
}

function SearchHeader({ searchOpen, search, setSearch, inputRef, onKeyDown, onOpen, onClose }: {
  searchOpen: boolean
  search: string
  setSearch: (value: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  onKeyDown: (e: ReactKeyboardEvent) => void
  onOpen: () => void
  onClose: () => void
}) {
  return (
    <div className="w-full min-h-[34px]">
      {/* Header row: a quiet label + magnifier, OR the slim search field when revealed.
          This reads as a PICKER toolbar, never a chat composer. */}
      {searchOpen ? (
        <OpenSearch search={search} setSearch={setSearch} inputRef={inputRef} onKeyDown={onKeyDown} onClose={onClose} />
      ) : (
        <ClosedSearch onOpen={onOpen} />
      )}
    </div>
  )
}

function LeadOption({ lead, id, selected, highlighted, onSelect, onHighlight }: {
  lead: EmployeePickerLead
  id: string
  selected: boolean
  highlighted: boolean
  onSelect: () => void
  onHighlight: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-label={lead.label}
      data-picker-option
      onClick={onSelect}
      onMouseEnter={onHighlight}
      className={cn(
        'flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 cursor-pointer transition-colors',
        highlighted && 'bg-[var(--fill-secondary)]',
        selected && 'bg-[var(--fill-primary)]'
      )}
    >
      {lead.content}
    </div>
  )
}

function OptionBadges({ rank, isAdded, isSelected }: { rank: Employee['rank']; isAdded: boolean; isSelected: boolean }) {
  return (
    <>
      {RANK_LABELS[rank] && (
        <span className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)] bg-[var(--fill-tertiary)] rounded px-1.5 py-0.5 shrink-0">
          {RANK_LABELS[rank]}
        </span>
      )}
      {isAdded && (
        <span className="text-[length:var(--text-caption2)] text-[var(--text-secondary)] bg-[var(--fill-tertiary)] rounded px-1.5 py-0.5 shrink-0">
          Added
        </span>
      )}
      {isSelected && (
        <span className="text-[var(--accent)] text-footnote shrink-0">&#10003;</span>
      )}
    </>
  )
}

function EmployeeOption({ id, employee, isAdded, isSelected, isHighlighted, onSelect, onHighlight }: {
  id: string | undefined
  employee: PickerEmployee
  isAdded: boolean
  isSelected: boolean
  isHighlighted: boolean
  onSelect: () => void
  onHighlight: () => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={isSelected}
      aria-disabled={isAdded ? true : undefined}
      data-picker-option
      onClick={isAdded ? undefined : onSelect}
      onMouseEnter={isAdded ? undefined : onHighlight}
      className={cn(
        'flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors',
        isAdded ? 'cursor-default' : 'cursor-pointer',
        isHighlighted && 'bg-[var(--fill-secondary)]',
        isSelected && 'bg-[var(--fill-primary)]'
      )}
    >
      <EmployeeAvatar name={employee.name} size={28} />
      <div className="flex-1 min-w-0">
        <span className={cn('text-[length:var(--text-footnote)] text-[var(--text-primary)] overflow-hidden text-ellipsis whitespace-nowrap block', isSelected ? 'font-[var(--weight-semibold)]' : 'font-[var(--weight-medium)]')}>
          {employee.displayName}
        </span>
      </div>
      <OptionBadges rank={employee.rank} isAdded={isAdded} isSelected={isSelected} />
    </div>
  )
}

function DepartmentGroup({ dept, emps, departmentName, addedSet, selected, activeIndex, navIndex, optionIds, onSelect, onHighlight }: {
  dept: string
  emps: PickerEmployee[]
  departmentName: (slug: string) => string
  addedSet: Set<string>
  selected: string | null
  activeIndex: number
  navIndex: Map<string, number>
  optionIds: Map<string, string>
  onSelect: (name: string) => void
  onHighlight: (index: number) => void
}) {
  return (
    <div>
      <div className="px-3 pt-3 pb-1 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-tertiary)] uppercase tracking-wider">
        {dept ? departmentName(dept) : 'other'}
      </div>
      {emps.map(emp => {
        const isAdded = addedSet.has(emp.name)
        const index = navIndex.get(emp.name)
        return (
          <EmployeeOption
            key={emp.name}
            id={optionIds.get(emp.name)}
            employee={emp}
            isAdded={isAdded}
            isSelected={!isAdded && selected === emp.name}
            isHighlighted={index !== undefined && activeIndex === index}
            onSelect={() => onSelect(emp.name)}
            onHighlight={() => { if (index !== undefined) onHighlight(index) }}
          />
        )
      })}
    </div>
  )
}

interface ListboxProps {
  model: ReturnType<typeof usePickerModel>
  search: string
  activeIndex: number
  onSelect: (name: string | null) => void
  onHighlight: (index: number) => void
  selected: string | null
  lead: EmployeePickerLead | undefined
}

function ListboxContents({ model, search, activeIndex, onSelect, onHighlight, selected, lead }: ListboxProps) {
  return (
    <>
      {lead && (
        <LeadOption
          lead={lead}
          id={model.leadId}
          selected={selected === null}
          highlighted={activeIndex === 0}
          onSelect={() => onSelect(null)}
          onHighlight={() => onHighlight(0)}
        />
      )}
      {Array.from(model.groups.entries()).map(([dept, emps]) => (
        <DepartmentGroup
          key={dept || '\u0000none'}
          dept={dept}
          emps={emps}
          departmentName={model.departmentName}
          addedSet={model.addedSet}
          selected={selected}
          activeIndex={activeIndex}
          navIndex={model.navIndex}
          optionIds={model.optionIds}
          onSelect={name => onSelect(name)}
          onHighlight={onHighlight}
        />
      ))}
      {model.filtered.length === 0 && (
        <div className="p-4 text-center text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
          No employees match &ldquo;{search}&rdquo;
        </div>
      )}
    </>
  )
}

function PickerListbox({ model, search, activeIndex, activeId, listRef, onKeyDown, onSelect, onHighlight, selected, lead, label, describedBy }: ListboxProps & {
  activeId: string | undefined
  listRef: RefObject<HTMLDivElement | null>
  onKeyDown: (e: ReactKeyboardEvent) => void
  label: string
  describedBy: string | undefined
}) {
  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={label}
      aria-describedby={describedBy}
      aria-activedescendant={activeId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="w-full max-h-[max(10rem,min(360px,calc(100dvh-20rem)))] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--surface-secondary)] p-2 outline-none"
    >
      <ListboxContents model={model} search={search} activeIndex={activeIndex} onSelect={onSelect} onHighlight={onHighlight} selected={selected} lead={lead} />
    </div>
  )
}

function usePickerControls(model: ReturnType<typeof usePickerModel>, onSelect: (name: string | null) => void) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // Reset highlight when search changes
  useEffect(() => {
    setHighlight(0)
  }, [model.search])

  usePickerFocus(searchOpen, listRef, searchRef)
  const { activeIndex, activeId, selectHighlighted } = useActiveRow(model, highlight, onSelect)
  useActiveScroll(activeId)
  const keys = usePickerKeys({
    setSearch: model.setSearch,
    setSearchOpen,
    navigable: model.navigable,
    activeIndex,
    setHighlight,
    selectHighlighted,
  })
  return { searchOpen, setHighlight, listRef, searchRef, activeIndex, activeId, keys }
}

export function EmployeePicker({
  employees,
  selected,
  onSelect,
  lead,
  added = [],
  label,
  describedBy,
}: EmployeePickerProps) {
  const model = usePickerModel(employees, lead, added)
  const controls = usePickerControls(model, onSelect)

  return (
    <div className="flex flex-col gap-3 w-full">
      <SearchHeader
        searchOpen={controls.searchOpen}
        search={model.search}
        setSearch={model.setSearch}
        inputRef={controls.searchRef}
        onKeyDown={controls.keys.handleSearchKeyDown}
        onOpen={() => controls.keys.openSearch()}
        onClose={controls.keys.closeSearch}
      />
      <PickerListbox
        model={model}
        search={model.search}
        activeIndex={controls.activeIndex}
        activeId={controls.activeId}
        listRef={controls.listRef}
        onKeyDown={controls.keys.handleListKeyDown}
        onSelect={onSelect}
        onHighlight={controls.setHighlight}
        selected={selected}
        lead={lead}
        label={label}
        describedBy={describedBy}
      />
    </div>
  )
}
