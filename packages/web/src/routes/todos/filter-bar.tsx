import { useCallback, useEffect, useState } from "react"
import type { DepartmentRowWire } from "@/lib/department-api"
import { ChevronRight, MoreHorizontal } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useSearchOverlay } from "@/components/search-overlay-context"
import type { Employee } from "@/lib/api"
import { activeFilterCount, dateOf, fieldOf, withDate, withField, type DateName, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter, FilterField } from "@/lib/todo-filter-params"
import { DUE_CHOICES, START_CHOICES, UPDATED_CHOICES } from "./filter-options"
import { DATE_FIELD_LABEL, dateChipText, dateValueText, fieldChipName, fieldChipText, fieldValueText, hiddenFields, useDepartmentValue, useFilterFields, type BoardDepartment, type BoardProject, type FieldSpec } from "./filter-fields"
import { LazyDatePanel, LazyFieldPanel, preloadFilterPanels } from "./filter-panels-lazy"
import { SearchLauncher } from "./search-launcher"
import { ShowSubTodosToggle } from "./board/show-sub-todos"
import { BoardActiveChip, FilterChip } from "./filter-chips"

const DATE_CHOICES = { start: START_CHOICES, due: DUE_CHOICES, updated: UPDATED_CHOICES } as const

function FieldChip({ spec, value: entry, onPick, onManage }: { spec: FieldSpec; value: FieldFilter | undefined; onPick: (next: FieldFilter | undefined) => void; onManage?: () => void }) {
  return (
    <FilterChip
      label={spec.label}
      set={!!entry}
      text={entry && fieldChipText(spec, entry)}
      name={entry && fieldChipName(spec, entry)}
      testId={`filter-chip-${spec.field}`}
    >
      {(close) => (
        <LazyFieldPanel
          spec={spec}
          value={entry}
          onChange={onPick}
          onManage={onManage && (() => { close(); onManage() })}
          autoFocus
          onFailed={close}
        />
      )}
    </FilterChip>
  )
}

function DateChip({ name, filters, onChange }: { name: DateName; filters: TodoFilters; onChange: (next: TodoFilters) => void }) {
  const value = dateOf(filters, name)
  const label = DATE_FIELD_LABEL[name]
  return (
    <FilterChip
      label={label}
      set={value !== undefined}
      text={value && dateChipText(name, value)}
      name={value && `${label}: ${dateValueText(name, value)}`}
      testId={`filter-chip-${name === "updated" ? "date" : name}`}
    >
      {(close) => (
        <LazyDatePanel
          label={label}
          choices={DATE_CHOICES[name]}
          value={value}
          range={name !== "updated"}
          onChange={(next) => onChange(withDate(filters, name, next))}
          onDone={close}
          onFailed={close}
        />
      )}
    </FilterChip>
  )
}

const MORE_FIELDS: readonly (FilterField | "updated")[] = ["priority", "source", "updated"]

/** ⋯: the fields the row has no chip for until one is set. Choosing one opens its panel in place, with a way back. */
function MoreFilters({ specs, filters, onChange }: {
  specs: Record<FilterField, FieldSpec>
  filters: TodoFilters
  onChange: (next: TodoFilters) => void
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<FilterField | "updated" | null>(null)
  const summary = (field: FilterField | "updated"): string | undefined => {
    if (field === "updated") return filters.date ? dateValueText("updated", filters.date) : undefined
    const entry = fieldOf(filters, field)
    return entry ? fieldValueText(specs[field], entry) : undefined
  }
  const close = () => { setOpen(false); setView(null) }
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setView(null) }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="More filters"
          data-testid="filter-chip-more"
          onPointerEnter={preloadFilterPanels}
          onFocus={preloadFilterPanels}
          className="focus-outline grid h-[30px] w-[34px] flex-none place-items-center rounded-[15px] bg-[var(--fill-tertiary)] text-[var(--text-tertiary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)]"
        >
          <MoreHorizontal size={14} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="More filters" align="start" sideOffset={6} className="flex max-h-[min(480px,calc(100vh-96px))] w-[min(320px,calc(100vw-16px))] flex-col rounded-[var(--radius-xl)]">
        {view === null ? (
          <div className="flex flex-col p-1.5">
            {MORE_FIELDS.map((field) => (
              <button
                key={field}
                type="button"
                data-testid={`filter-more-${field}`}
                onClick={() => setView(field)}
                className="focus-outline flex min-h-9 w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)]"
              >
                <span>{field === "updated" ? "Updated" : specs[field].label}</span>
                <span className="ml-auto min-w-0 truncate text-[var(--text-tertiary)]">{summary(field)}</span>
                <ChevronRight size={14} className="flex-none text-[var(--text-quaternary)]" aria-hidden />
              </button>
            ))}
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setView(null)}
              className="focus-outline mx-1.5 mt-1.5 flex min-h-9 items-center gap-1.5 rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] font-medium text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)]"
            >
              <ChevronRight size={14} className="rotate-180" aria-hidden />
              More filters
            </button>
            {view === "updated" ? (
              <LazyDatePanel
                label="Updated"
                choices={UPDATED_CHOICES}
                value={filters.date}
                range={false}
                onChange={(next) => onChange(withDate(filters, "updated", next))}
                onDone={close}
                onFailed={close}
              />
            ) : (
              <LazyFieldPanel spec={specs[view]} value={fieldOf(filters, view)} onChange={(next) => onChange(withField(filters, view, next))} autoFocus onFailed={close} />
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function FilterBar({
  filters,
  onChange,
  employees,
  departments,
  departmentRows,
  byName,
  boardDepartment,
  boardProject,
  personBoard,
  onManageSprints,
  showSubTodos,
  onShowSubTodos,
}: {
  filters: TodoFilters
  onChange: (next: TodoFilters) => void
  employees: Employee[]
  departments: string[]
  /** The department rows, for the display names the department filter shows; a slug without a row shows its slug read as words. */
  departmentRows?: DepartmentRowWire[]
  byName: Map<string, Employee>
  /** Set on a department board; anywhere else the Department chip is a filter like the others. */
  boardDepartment?: BoardDepartment
  /** The Project chip as the board has it; `null` where the board offers none (a sub-board), absent where it is a
   *  filter like the others. */
  boardProject?: BoardProject | null
  /** The department whose people the Person filter offers; none (Everything) offers every active person. */
  personBoard?: string | null
  /** Opens the sprint planner; the Sprint panel's last row. */
  onManageSprints?: () => void
  /** The board's "Show sub-Todos" switch: both absent where the board has none (a sub-board). */
  showSubTodos?: boolean
  onShowSubTodos?: (on: boolean) => void
}) {
  const departmentValue = useDepartmentValue(filters, boardDepartment)
  const { specs, hasProjects } = useFilterFields({ employees, byName, departments, departmentRows, personBoard, projectDepartments: departmentValue })
  const { openSearch } = useSearchOverlay()
  const openTodoSearch = useCallback((query?: string) => openSearch({ scope: "todo", query }), [openSearch])

  // `/` is the board's search shortcut, but only when nothing is being typed
  // into — inside a field it is just a slash.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return
      e.preventDefault()
      openTodoSearch()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [openTodoSearch])

  // A department board does not apply a held department filter, so it neither counts it nor shows it.
  // (The filters handed in are the ones the board applies, so a project it does not apply is not counted either.)
  const active = activeFilterCount(filters, hiddenFields(boardDepartment, boardProject))
  // A field that lives behind ⋯ shows as a chip of its own once it is set.
  const extra = (["priority", "source"] as const).filter((field) => fieldOf(filters, field))
  const field = (name: FilterField) => ({
    spec: specs[name],
    value: fieldOf(filters, name),
    onPick: (next: FieldFilter | undefined) => onChange(withField(filters, name, next)),
  })
  const department = boardDepartment
    ? { spec: specs.department, value: departmentValue, onPick: boardDepartment.onPick }
    : field("department")
  const project = boardProject ? { spec: specs.project, ...boardProject } : field("project")
  const offersProject = boardProject !== null && (hasProjects || project.value !== undefined)

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="todos-filters">
      {/* First, as it is the board's scope; it stays mounted across a board change so its open panel does too. */}
      <FieldChip {...department} />
      {offersProject && <FieldChip {...project} />}
      <FieldChip {...field("person")} />
      <FieldChip {...field("agent")} />
      <FieldChip {...field("label")} />
      <FieldChip {...field("sprint")} onManage={onManageSprints} />
      <DateChip name="start" filters={filters} onChange={onChange} />
      <DateChip name="due" filters={filters} onChange={onChange} />
      {extra.map((name) => <FieldChip key={name} {...field(name)} />)}
      {filters.date && <DateChip name="updated" filters={filters} onChange={onChange} />}

      <MoreFilters specs={specs} filters={filters} onChange={onChange} />

      {active > 0 && (
        <button
          type="button"
          data-testid="filter-clear-all"
          onClick={() => onChange({ status: "open" })}
          className="focus-outline h-[30px] flex-none rounded-[15px] px-2.5 text-[13px] font-medium text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)]"
        >
          Clear all
        </button>
      )}

      {onShowSubTodos && <ShowSubTodosToggle compact on={showSubTodos === true} onChange={onShowSubTodos} />}

      {/* A link can carry `?q=`. Without the old field there is nothing else
          on the board that shows it is set, or clears it. */}
      {filters.q && <BoardActiveChip label={`Matching "${filters.q}"`} onRemove={() => onChange({ ...filters, q: undefined })} />}

      <SearchLauncher
        className="ml-auto flex h-[30px] max-w-[190px] flex-[1_1_7rem] items-center gap-[7px] rounded-[15px] bg-[var(--fill-tertiary)] px-3"
        iconSize={13}
        labelClassName="min-w-0 flex-1 truncate text-left text-[13px] text-[var(--text-quaternary)]"
        onOpen={openTodoSearch}
      />
    </div>
  )
}
