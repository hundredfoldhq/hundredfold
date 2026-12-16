import { useState, useRef, useEffect, useCallback, useMemo, useId, type ReactNode } from 'react'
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
function isFilterChar(e: React.KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false
  return e.key.length === 1 && /[a-z0-9]/i.test(e.key)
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
  const baseId = useId()
  const [search, setSearch] = useState('')
  const departmentName = useDepartmentName()
  const [searchOpen, setSearchOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const didMount = useRef(false)
  const addedSet = useMemo(() => new Set(added), [added])

  // Filter employees by search query
  const filtered = useMemo(() => {
    if (!search.trim()) return employees
    const q = search.toLowerCase()
    return employees.filter(
      e =>
        e.name?.toLowerCase().includes(q) ||
        e.displayName?.toLowerCase().includes(q) ||
        e.department?.toLowerCase().includes(q) ||
        (e.department ? departmentName(e.department).toLowerCase().includes(q) : false)
    )
  }, [employees, search, departmentName])

  // Group filtered employees by department (preserving insertion order)
  const groups = useMemo(() => {
    const map = new Map<string, PickerEmployee[]>()
    for (const emp of filtered) {
      const dept = emp.department || ''
      if (!map.has(dept)) map.set(dept, [])
      map.get(dept)!.push(emp)
    }
    return map
  }, [filtered])

  // Flat list of filtered employees for keyboard navigation: added rows are skipped.
  const flatList = useMemo(() => {
    const result: PickerEmployee[] = []
    for (const emps of groups.values()) {
      result.push(...emps)
    }
    return result
  }, [groups])

  const navigable = useMemo(() => {
    const rows: Array<{ kind: 'lead' } | { kind: 'employee'; employee: PickerEmployee }> = []
    if (lead) rows.push({ kind: 'lead' })
    for (const employee of flatList) {
      if (!addedSet.has(employee.name)) rows.push({ kind: 'employee', employee })
    }
    return rows
  }, [flatList, lead, addedSet])

  const navIndexByEmployee = useMemo(() => {
    const map = new Map<string, number>()
    navigable.forEach((row, index) => {
      if (row.kind === 'employee') map.set(row.employee.name, index)
    })
    return map
  }, [navigable])

  const activeIndex = navigable.length === 0 ? -1 : Math.min(Math.max(highlight, 0), navigable.length - 1)
  const leadId = `${baseId}-option-lead`
  const optionIds = useMemo(() => {
    const ids = new Map<string, string>()
    flatList.forEach((employee, index) => {
      ids.set(employee.name, `${baseId}-option-${index + (lead ? 1 : 0)}`)
    })
    return ids
  }, [flatList, baseId, lead])

  const activeRow = activeIndex >= 0 ? navigable[activeIndex] : null
  const activeId = activeRow === null
    ? undefined
    : activeRow.kind === 'lead'
      ? leadId
      : optionIds.get(activeRow.employee.name)

  // Reset highlight when search changes
  useEffect(() => {
    setHighlight(0)
  }, [search])

  // Move focus when the search field is revealed (→ input) or collapsed (→ list),
  // but never on the initial mount (avoid stealing focus / scroll jump on open).
  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true
      return
    }
    if (searchOpen) searchRef.current?.focus()
    else listRef.current?.focus()
  }, [searchOpen])

  // Scroll highlighted item into view
  useEffect(() => {
    if (!activeId) return
    const item = document.getElementById(activeId)
    if (item && typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const selectHighlighted = useCallback(() => {
    if (activeIndex < 0) return
    const row = navigable[activeIndex]
    if (row.kind === 'lead') onSelect(null)
    else onSelect(row.employee.name)
  }, [activeIndex, navigable, onSelect])

  // Shared list navigation (arrows + enter). Returns true if it handled the key.
  const handleNavKeys = useCallback(
    (e: React.KeyboardEvent): boolean => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (navigable.length === 0) return true
        setHighlight(Math.min(activeIndex + 1, navigable.length - 1))
        return true
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (navigable.length === 0) return true
        setHighlight(Math.max(activeIndex - 1, 0))
        return true
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        selectHighlighted()
        return true
      }
      return false
    },
    [navigable.length, activeIndex, selectHighlighted]
  )

  const openSearch = useCallback((seed?: string) => {
    if (seed !== undefined) setSearch(seed)
    setSearchOpen(true)
  }, [])

  const closeSearch = useCallback(() => {
    setSearch('')
    setSearchOpen(false)
  }, [])

  // Keys while the clean list is focused (search collapsed)
  const handleListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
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
    },
    [handleNavKeys, openSearch]
  )

  // Keys while the search field is focused (search open)
  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (handleNavKeys(e)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeSearch()
      }
    },
    [handleNavKeys, closeSearch]
  )

  return (
    <div className="flex flex-col gap-3 w-full">
      {/* Header row: a quiet label + magnifier, OR the slim search field when revealed.
          This reads as a PICKER toolbar, never a chat composer. */}
      <div className="w-full min-h-[34px]">
        {searchOpen ? (
          <div className="flex items-center gap-1.5 w-full">
            <div className="relative flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
              />
              <input
                ref={searchRef}
                type="text"
                placeholder="Filter people…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                className="w-full h-[34px] pl-8 pr-3 text-[length:var(--text-footnote)] rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] text-[var(--text-primary)] outline-none font-[inherit] placeholder:text-[var(--text-tertiary)]"
              />
            </div>
            <button
              type="button"
              aria-label="Close search"
              onClick={closeSearch}
              className="flex items-center justify-center h-[34px] w-[34px] shrink-0 rounded-[var(--radius-md)] text-[var(--text-tertiary)] bg-transparent hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)] transition-colors outline-none"
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between w-full pl-1">
            <span className="text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-tertiary)] uppercase tracking-wider">
              Team
            </span>
            <button
              type="button"
              aria-label="Search employees"
              onClick={() => openSearch()}
              className="flex items-center justify-center h-[34px] w-[34px] shrink-0 rounded-[var(--radius-md)] text-[var(--text-tertiary)] bg-transparent hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)] transition-colors outline-none"
            >
              <Search size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Scrollable list — a well on the pane, its rows inset from its edge (separation via fill + spacing) */}
      <div
        ref={listRef}
        role="listbox"
        aria-label={label}
        aria-describedby={describedBy}
        aria-activedescendant={activeId}
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        className="w-full max-h-[max(10rem,min(360px,calc(100dvh-20rem)))] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--surface-secondary)] p-2 outline-none"
      >
        {/* Optional first row — always visible, used only by chat for the COO */}
        {lead && (
          <div
            id={leadId}
            role="option"
            aria-selected={selected === null}
            aria-label={lead.label}
            data-picker-option
            onClick={() => onSelect(null)}
            onMouseEnter={() => setHighlight(0)}
            className={cn(
              'flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2.5 cursor-pointer transition-colors',
              activeIndex === 0 && 'bg-[var(--fill-secondary)]',
              selected === null && 'bg-[var(--fill-primary)]'
            )}
          >
            {lead.content}
          </div>
        )}

        {/* Department groups */}
        {Array.from(groups.entries()).map(([dept, emps]) => (
          <div key={dept || '\u0000none'}>
            {/* Department header */}
            <div className="px-3 pt-3 pb-1 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-tertiary)] uppercase tracking-wider">
              {dept ? departmentName(dept) : 'other'}
            </div>

            {/* Employee rows */}
            {emps.map(emp => {
              const isAdded = addedSet.has(emp.name)
              const navIndex = navIndexByEmployee.get(emp.name)
              const isSelected = !isAdded && selected === emp.name
              const isHighlighted = navIndex !== undefined && activeIndex === navIndex

              return (
                <div
                  key={emp.name}
                  id={optionIds.get(emp.name)}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={isAdded ? true : undefined}
                  data-picker-option
                  onClick={isAdded ? undefined : () => onSelect(emp.name)}
                  onMouseEnter={isAdded ? undefined : () => { if (navIndex !== undefined) setHighlight(navIndex) }}
                  className={cn(
                    'flex items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors',
                    isAdded ? 'cursor-default' : 'cursor-pointer',
                    isHighlighted && 'bg-[var(--fill-secondary)]',
                    isSelected && 'bg-[var(--fill-primary)]'
                  )}
                >
                  <EmployeeAvatar name={emp.name} size={28} />
                  <div className="flex-1 min-w-0">
                    <span className={cn('text-[length:var(--text-footnote)] text-[var(--text-primary)] overflow-hidden text-ellipsis whitespace-nowrap block', isSelected ? 'font-[var(--weight-semibold)]' : 'font-[var(--weight-medium)]')}>
                      {emp.displayName}
                    </span>
                  </div>
                  {RANK_LABELS[emp.rank] && (
                    <span className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)] bg-[var(--fill-tertiary)] rounded px-1.5 py-0.5 shrink-0">
                      {RANK_LABELS[emp.rank]}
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
                </div>
              )
            })}
          </div>
        ))}

        {/* Empty state */}
        {filtered.length === 0 && (
          <div className="p-4 text-center text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
            No employees match &ldquo;{search}&rdquo;
          </div>
        )}
      </div>
    </div>
  )
}
