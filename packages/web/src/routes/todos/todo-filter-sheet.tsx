import { useCallback, useState } from "react"
import { departmentNameIn } from "@/lib/department-name"
import type { DepartmentRowWire } from "@/lib/department-api"
import { ArrowLeft, Check, ChevronRight, X } from "@/components/ui/icon"
import type { Employee } from "@/lib/api"
import { activeFilterCount, type TodoFilters } from "@/lib/todos"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { DATE_OPTIONS, DUE_OPTIONS, SOURCE_OPTIONS, START_OPTIONS, STATUS_OPTIONS } from "./filter-options"
import { useLabelRegistry } from "./use-todos"
import { sprintChoices, sprintEntryLabel, sprintFilterLabel, sprintSelected, toggleSprintFilter, unlistedSprintEntries, useSprints } from "./sprints/use-sprints"
import { agentFilterLabel, OPERATOR_ASSIGNEE, UNASSIGNED_FILTER } from "./util"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { memberIdentity } from "@/lib/accounts-api"
import { personFilterLabel, usePersonFilterChoices } from "./person-filter"

type FilterPanel = "root" | "status" | "person" | "agent" | "department" | "source" | "date" | "label" | "sprint" | "start" | "due"

const ROW_CLASS =
  "flex min-h-11 w-full min-w-0 items-center gap-3 rounded-[12px] px-3 text-left text-[length:var(--text-subheadline)] text-[var(--text-primary)] transition-[background-color,transform] active:scale-[0.96] hover:bg-[var(--fill-tertiary)]"

function Selection({ selected }: { selected: boolean }) {
  return <Check size={15} className={`ml-auto flex-none text-[var(--accent)] ${selected ? "opacity-100" : "opacity-0"}`} aria-hidden />
}

export function TodoFilterSheet({
  filters,
  onChange,
  employees,
  departments,
  departmentRows,
  byName,
  onClose,
  hideStatus,
  hideDepartment,
  showLabelDue,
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
  /** Board scopes own these dimensions (columns/segments = status, a
   *  department board = its department) — same scoping as FilterBar. */
  hideStatus?: boolean
  hideDepartment?: boolean
  /** Board contexts add the Label + Due dimensions (stage-A review F1/F5). */
  showLabelDue?: boolean
  /** The department whose people the Person panel offers; none (Everything) offers every active person. */
  personBoard?: string | null
  /** Opens the sprint planner from the Sprint panel. */
  onManageSprints?: () => void
}) {
  const [panel, setPanel] = useState<FilterPanel>("root")
  // Every way out runs through the sheet's own exit first; the board is told to
  // drop it once the animation is over.
  const [leaving, setLeaving] = useState(false)
  const leave = useCallback(() => setLeaving(true), [])
  const labelRegistry = useLabelRegistry(!!showLabelDue)
  const sprints = useSprints(!!showLabelDue)
  const personChoices = usePersonFilterChoices(personBoard)
  const title = panel === "root" ? "Filter" : panel.charAt(0).toUpperCase() + panel.slice(1)
  const choose = (next: TodoFilters) => {
    onChange(next)
    setPanel("root")
  }
  // Sprints combine: a tap ticks or unticks a row and the panel stays open; "All sprints" clears and returns.
  const toggleSprint = (entry: string) => onChange({ ...filters, sprints: toggleSprintFilter(filters.sprints, entry, sprints.data) })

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
            <button type="button" aria-label="Back to filters" onClick={() => setPanel("root")} className="grid min-h-11 min-w-11 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]">
              <ArrowLeft size={18} aria-hidden />
            </button>
          ) : <span className="min-w-11" aria-hidden />}
          <h2 className="min-w-0 flex-1 text-center text-[length:var(--text-headline)] font-semibold text-[var(--text-primary)]">{title}</h2>
          <button type="button" aria-label="Close filters" onClick={leave} className="grid min-h-11 min-w-11 place-items-center rounded-full bg-[var(--fill-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]">
            <X size={14} aria-hidden />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto px-1 pb-2" data-scrollable>
          {panel === "root" && (
            <div className="flex flex-col gap-1">
              {([
                ["status", "Status", STATUS_OPTIONS.find((option) => option.value === filters.status)?.label ?? "Open"],
                ["person", "Person", personFilterLabel(filters.person, personChoices) ?? "Anyone"],
                ["agent", "Agent", agentFilterLabel(filters.agent, byName) ?? "Anyone"],
                ["label", "Label", filters.label ?? "Any"],
                ["sprint", "Sprint", sprintFilterLabel(filters.sprints, sprints.data) ?? "Any"],
                ["start", "Start", START_OPTIONS.find((option) => option.value === !!filters.startable)?.label ?? "Any start date"],
                ["due", "Due", DUE_OPTIONS.find((option) => option.value === filters.due)?.label ?? "Any"],
                ["department", "Department", filters.department ? departmentNameIn(departmentRows, filters.department) : "Any"],
                ["source", "Source", SOURCE_OPTIONS.find((option) => option.value === filters.source)?.label ?? "Any"],
                ["date", "Date", DATE_OPTIONS.find((option) => option.value === filters.date)?.label ?? "Any time"],
              ] as const).filter(([value]) =>
                !(hideStatus && value === "status")
                && !(hideDepartment && value === "department")
                && !(!showLabelDue && (value === "label" || value === "sprint" || value === "start" || value === "due")),
              ).map(([value, label, current]) => (
                <button key={value} type="button" aria-label={label} onClick={() => setPanel(value)} className={ROW_CLASS}>
                  <span>{label}</span>
                  <span className="ml-auto min-w-0 truncate text-[var(--text-tertiary)]">{current}</span>
                  <ChevronRight size={15} className="flex-none text-[var(--text-quaternary)]" aria-hidden />
                </button>
              ))}
              {activeFilterCount(filters) > 0 && (
                <button type="button" onClick={() => choose({ status: "open" })} className={`${ROW_CLASS} mt-1 justify-center text-[var(--text-secondary)]`}>
                  Clear all filters
                </button>
              )}
            </div>
          )}

          {panel === "status" && STATUS_OPTIONS.map((option) => (
            <button key={option.value} type="button" onClick={() => choose({ ...filters, status: option.value })} className={ROW_CLASS}>
              {option.label}<Selection selected={filters.status === option.value} />
            </button>
          ))}
          {panel === "person" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, person: undefined })} className={ROW_CLASS}>
                Anyone<Selection selected={!filters.person} />
              </button>
              <button type="button" onClick={() => choose({ ...filters, person: personChoices.me })} className={ROW_CLASS}>
                {personChoices.meLabel ?? "Me"}<Selection selected={filters.person === personChoices.me} />
              </button>
              <button type="button" onClick={() => choose({ ...filters, person: UNASSIGNED_FILTER })} className={ROW_CLASS}>
                No person<Selection selected={filters.person === UNASSIGNED_FILTER} />
              </button>
              {personChoices.offerOperator && (
                <button type="button" onClick={() => choose({ ...filters, person: OPERATOR_ASSIGNEE })} className={ROW_CLASS}>
                  Operator<Selection selected={filters.person === OPERATOR_ASSIGNEE} />
                </button>
              )}
              {personChoices.people.map((person) => (
                <button key={person.id} type="button" onClick={() => choose({ ...filters, person: memberIdentity(person.id) })} className={ROW_CLASS}>
                  <HumanAvatar name={person.displayName} initials={person.initials} size={22} />
                  {person.displayName}<Selection selected={filters.person === memberIdentity(person.id)} />
                </button>
              ))}
            </>
          )}
          {panel === "agent" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, agent: undefined })} className={ROW_CLASS}>
                Anyone<Selection selected={!filters.agent} />
              </button>
              <button type="button" onClick={() => choose({ ...filters, agent: UNASSIGNED_FILTER })} className={ROW_CLASS}>
                No agent<Selection selected={filters.agent === UNASSIGNED_FILTER} />
              </button>
              {employees.map((employee) => (
                <button key={employee.name} type="button" onClick={() => choose({ ...filters, agent: employee.name })} className={ROW_CLASS}>
                  <EmployeeAvatar name={employee.name} size={22} fontSize={11} className="bg-[var(--fill-secondary)]" />
                  {employee.displayName}<Selection selected={filters.agent === employee.name} />
                </button>
              ))}
            </>
          )}
          {panel === "department" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, department: undefined })} className={ROW_CLASS}>
                Any department<Selection selected={!filters.department} />
              </button>
              {departments.map((department) => (
                <button key={department} type="button" onClick={() => choose({ ...filters, department })} className={ROW_CLASS}>
                  {departmentNameIn(departmentRows, department)}<Selection selected={filters.department === department} />
                </button>
              ))}
            </>
          )}
          {panel === "source" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, source: undefined })} className={ROW_CLASS}>
                Any source<Selection selected={!filters.source} />
              </button>
              {SOURCE_OPTIONS.map((option) => (
                <button key={option.value} type="button" onClick={() => choose({ ...filters, source: option.value })} className={ROW_CLASS}>
                  {option.label}<Selection selected={filters.source === option.value} />
                </button>
              ))}
            </>
          )}
          {panel === "date" && DATE_OPTIONS.map((option) => (
            <button key={option.label} type="button" onClick={() => choose({ ...filters, date: option.value })} className={ROW_CLASS}>
              {option.label}<Selection selected={filters.date === option.value} />
            </button>
          ))}
          {panel === "label" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, label: undefined })} className={ROW_CLASS}>
                Any label<Selection selected={!filters.label} />
              </button>
              {(labelRegistry.data ?? []).map((label) => (
                <button key={label.id} type="button" onClick={() => choose({ ...filters, label: label.name })} className={ROW_CLASS}>
                  <span className="size-[5px] flex-none rounded-full" style={{ background: label.color ?? "var(--text-quaternary)" }} />
                  {label.name}<Selection selected={filters.label === label.name || filters.label === label.id} />
                </button>
              ))}
            </>
          )}
          {panel === "sprint" && (
            <>
              <button type="button" onClick={() => choose({ ...filters, sprints: undefined })} className={ROW_CLASS}>
                All sprints<Selection selected={!filters.sprints?.length} />
              </button>
              <button type="button" onClick={() => toggleSprint("active")} className={ROW_CLASS}>
                Active sprint<Selection selected={sprintSelected(filters.sprints, "active", sprints.data)} />
              </button>
              <button type="button" onClick={() => toggleSprint("none")} className={ROW_CLASS}>
                Backlog (no sprint)<Selection selected={sprintSelected(filters.sprints, "none", sprints.data)} />
              </button>
              {/* Open sprints, then the last five closed, as the desktop chip lists them. */}
              {sprintChoices(sprints.data).map((sprint) => (
                <button key={sprint.id} type="button" onClick={() => toggleSprint(sprint.id)} className={ROW_CLASS}>
                  <span className="min-w-0 truncate">{sprint.name}</span>
                  <span className="flex-none text-[12px] text-[var(--text-quaternary)]">{sprint.status}</span>
                  <Selection selected={sprintSelected(filters.sprints, sprint.id, sprints.data)} />
                </button>
              ))}
              {unlistedSprintEntries(filters.sprints, sprints.data).map((entry) => (
                <button key={entry} type="button" onClick={() => toggleSprint(entry)} className={ROW_CLASS}>
                  <span className="min-w-0 truncate text-[var(--text-secondary)]">{sprintEntryLabel(entry, sprints.data)}</span>
                  <Selection selected />
                </button>
              ))}
              {onManageSprints && (
                <button type="button" onClick={() => { leave(); onManageSprints() }} className={`${ROW_CLASS} text-[var(--accent)]`}>
                  Manage sprints…
                </button>
              )}
            </>
          )}
          {panel === "start" && START_OPTIONS.map((option) => (
            <button key={option.label} type="button" onClick={() => choose({ ...filters, startable: option.value || undefined })} className={ROW_CLASS}>
              {option.label}<Selection selected={!!filters.startable === option.value} />
            </button>
          ))}
          {panel === "due" && DUE_OPTIONS.map((option) => (
            <button key={option.label} type="button" onClick={() => choose({ ...filters, due: option.value })} className={ROW_CLASS}>
              {option.label}<Selection selected={filters.due === option.value} />
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
