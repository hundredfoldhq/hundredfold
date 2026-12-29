import { useCallback, useState } from "react"
import type { DepartmentRowWire } from "@/lib/department-api"
import { ArrowLeft, ChevronRight, X } from "@/components/ui/icon"
import type { Employee } from "@/lib/api"
import { activeFilterCount, dateOf, fieldOf, withDate, withField, type DateName, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter, FilterField } from "@/lib/todo-filter-params"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { DUE_CHOICES, START_CHOICES, UPDATED_CHOICES } from "./filter-options"
import { DATE_FIELD_LABEL, dateValueText, fieldValueText, hiddenFields, useDepartmentValue, useFilterFields, type BoardDepartment, type BoardProject } from "./filter-fields"
import { LazyDatePanel, LazyFieldPanel } from "./filter-panels-lazy"

/* The phone's filter sheet: every field the desktop row has, as a list of rows; a row opens the same panel the desktop chip's
 * popover draws, with 44px targets. A panel stays open while values are ticked; the back arrow returns to the list. */

type Panel = "root" | FilterField | DateName

const ROW_CLASS =
  "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[12px] px-3 text-left text-[length:var(--text-subheadline)] text-[var(--text-primary)] transition-[background-color,transform] active:scale-[0.96] hover:bg-[var(--fill-tertiary)]"

const DATE_CHOICES = { start: START_CHOICES, due: DUE_CHOICES, updated: UPDATED_CHOICES } as const
const DATE_PANELS: readonly DateName[] = ["start", "due", "updated"]

/** The sheet's rows in order: the desktop row's chips, then what lives behind ⋯ there. */
const ROWS: readonly Panel[] = ["department", "project", "person", "agent", "label", "sprint", "start", "due", "priority", "source", "updated"]

export function TodoFilterSheet({
  filters,
  onChange,
  employees,
  departments,
  departmentRows,
  byName,
  onClose,
  boardDepartment,
  boardProject,
  personBoard,
  onManageSprints,
}: {
  filters: TodoFilters
  onChange: (next: TodoFilters) => void
  employees: Employee[]
  departments: string[]
  /** The department rows, for the display names the department filter shows; a slug without a row shows its slug read as words. */
  departmentRows?: DepartmentRowWire[]
  byName: Map<string, Employee>
  onClose: () => void
  /** Set on a department board; anywhere else Department is a filter like the others. */
  boardDepartment?: BoardDepartment
  /** As on the desktop row: the board's own Project field, `null` for none. */
  boardProject?: BoardProject | null
  /** The department whose people the Person panel offers; none (Everything) offers every active person. */
  personBoard?: string | null
  /** Opens the sprint planner from the Sprint panel. */
  onManageSprints?: () => void
}) {
  const [panel, setPanel] = useState<Panel>("root")
  // Every way out runs through the sheet's own exit first; the board is told to
  // drop it once the animation is over.
  const [leaving, setLeaving] = useState(false)
  const leave = useCallback(() => setLeaving(true), [])
  const back = useCallback(() => setPanel("root"), [])
  const departmentValue = useDepartmentValue(filters, boardDepartment)
  const { specs, hasProjects } = useFilterFields({ employees, byName, departments, departmentRows, personBoard, projectDepartments: departmentValue })
  const isDate = (value: Panel): value is DateName => (DATE_PANELS as readonly string[]).includes(value)
  const entryOf = (field: FilterField) => {
    if (field === "department") return departmentValue
    return field === "project" && boardProject ? boardProject.value : fieldOf(filters, field)
  }
  const pick = (field: FilterField) => {
    const own = field === "department" ? boardDepartment?.onPick : field === "project" ? boardProject?.onPick : undefined
    return own ?? ((next: FieldFilter | undefined) => onChange(withField(filters, field, next)))
  }
  const rows = ROWS.filter((row) => row !== "project" || (boardProject !== null && (hasProjects || entryOf("project") !== undefined)))
  const titleOf = (value: Panel) => (value === "root" ? "Filter" : isDate(value) ? DATE_FIELD_LABEL[value] : specs[value].label)
  const summary = (value: Panel): string | undefined => {
    if (isDate(value)) {
      const date = dateOf(filters, value)
      return date ? dateValueText(value, date) : undefined
    }
    if (value === "root") return undefined
    const entry = entryOf(value)
    return entry ? fieldValueText(specs[value], entry) : undefined
  }

  return (
    <Dialog open={!leaving} onOpenChange={(next) => { if (!next) leave() }}>
      <DialogContent
        aria-label="Filter todos"
        data-testid="todo-filter-sheet"
        placement="sheet-bottom"
        showCloseButton={false}
        overlayClassName="md:bg-transparent"
        onExited={onClose}
        // The sheet itself takes focus, as it did; its rows are a tap away.
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="gap-0 overflow-hidden px-2 pb-[max(8px,env(safe-area-inset-bottom))]"
      >
        <div className="flex min-h-11 items-center gap-1 px-1">
          {panel !== "root" ? (
            <button type="button" aria-label="Back to filters" onClick={back} className="focus-outline grid min-h-11 min-w-11 place-items-center rounded-full text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-tertiary)]">
              <ArrowLeft size={18} aria-hidden />
            </button>
          ) : <span className="min-w-11" aria-hidden />}
          <h2 className="min-w-0 flex-1 text-center text-[length:var(--text-headline)] font-semibold text-[var(--text-primary)]">{titleOf(panel)}</h2>
          <button type="button" aria-label="Close filters" onClick={leave} className="focus-outline grid min-h-11 min-w-11 place-items-center rounded-full bg-[var(--fill-tertiary)] text-[var(--text-secondary)] outline-none hover:bg-[var(--fill-secondary)]">
            <X size={14} aria-hidden />
          </button>
        </div>

        <div className="flex min-h-0 flex-col overflow-y-auto px-1 pb-2" data-scrollable>
          {panel === "root" && (
            <div className="flex flex-col gap-1">
              {rows.map((value) => (
                <button key={value} type="button" aria-label={titleOf(value)} data-testid={`filter-sheet-${value}`} onClick={() => setPanel(value)} className={ROW_CLASS}>
                  <span>{titleOf(value)}</span>
                  <span className="ml-auto min-w-0 truncate text-[var(--text-tertiary)]">{summary(value) ?? "Any"}</span>
                  <ChevronRight size={15} className="flex-none text-[var(--text-quaternary)]" aria-hidden />
                </button>
              ))}
              {activeFilterCount(filters, hiddenFields(boardDepartment, boardProject)) > 0 && (
                <button type="button" data-testid="filter-clear-all" onClick={() => onChange({ status: "open" })} className={`${ROW_CLASS} mt-1 justify-center text-[var(--text-secondary)]`}>
                  Clear all filters
                </button>
              )}
            </div>
          )}
          {panel !== "root" && isDate(panel) && (
            <LazyDatePanel
              label={DATE_FIELD_LABEL[panel]}
              choices={DATE_CHOICES[panel]}
              value={dateOf(filters, panel)}
              range={panel !== "updated"}
              touch
              onChange={(next) => onChange(withDate(filters, panel, next))}
              onDone={back}
              onFailed={back}
            />
          )}
          {panel !== "root" && !isDate(panel) && (
            <LazyFieldPanel
              spec={specs[panel]}
              value={entryOf(panel)}
              touch
              onChange={pick(panel)}
              onManage={panel === "sprint" && onManageSprints ? () => { leave(); onManageSprints() } : undefined}
              onFailed={back}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
