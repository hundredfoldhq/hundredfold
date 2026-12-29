import { useMemo, type ReactNode } from "react"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { memberIdentity } from "@/lib/accounts-api"
import type { Employee, WorkItemLabelWire } from "@/lib/api"
import type { SprintWire } from "@/lib/sprint-api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import { fieldOf, type DateName, type TodoFilters } from "@/lib/todo-filters"
import { parseDateRange, type FieldFilter, type FilterField } from "@/lib/todo-filter-params"
import { DUE_CHOICES, PRIORITY_OPTIONS, SOURCE_OPTIONS, START_CHOICES, UPDATED_CHOICES } from "./filter-options"
import { agentFilterLabel, OPERATOR_ASSIGNEE, UNASSIGNED_FILTER } from "./util"
import { personFilterLabel, usePersonFilterChoices, type PersonFilterChoices } from "./person-filter"
import { sprintEntryLabel, sprintSelected, splitSprintChoices, toggleSprintFilter, useSprints } from "./sprints/use-sprints"
import { useLabelRegistry } from "./use-todos"
import { useProjects } from "@/hooks/use-projects"
import { projectSpec } from "./projects/project-field"

/* What each filter field offers and how it reads, shared by the desktop chips and the phone sheet: one list of choices per
 * field, one way to tick a value, one wording for what is set. The panels that draw them are in filter-panels.tsx. */

/** One value a field can be filtered on. */
export interface FieldChoice {
  value: string
  label: string
  /** Before the name: an avatar or a colour dot. */
  lead?: ReactNode
  /** After the name, quieter (a sprint's state). */
  hint?: string
  /** A heading the choice sits under, where the list has more than one run. */
  group?: string
  /** How many open Todos it holds, where the list is counted. */
  count?: number
  /** The absence of a value ("No project"), set apart from the values themselves. */
  quiet?: boolean
}

export interface FieldSpec {
  field: FilterField
  /** "Person", "Label": the chip's name. */
  label: string
  /** The lower-case plural the search box names ("people"). */
  plural: string
  choices: FieldChoice[]
  /** What one chosen value reads as, listed or not (a label that was deleted, someone who left). */
  labelOf: (value: string) => string
  /** Whether the chosen values hold `value`, however a link spelled it. */
  isOn: (values: readonly string[], value: string) => boolean
  /** The values with `value` added, or taken out when it is in. */
  toggle: (values: readonly string[], value: string) => string[]
}

const DOT = (color: string | null | undefined) => (
  <span className="size-[6px] flex-none rounded-full" style={{ background: color ?? "var(--text-quaternary)" }} aria-hidden />
)

const same = (values: readonly string[], value: string) => values.includes(value)
const flip = (values: readonly string[], value: string) => (values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value])

export type FilterFieldSpecs = Record<FilterField, FieldSpec>

function personSpec(choices: PersonFilterChoices): FieldSpec {
  return {
    field: "person", label: "Person", plural: "people",
    choices: [
      { value: choices.me, label: choices.meLabel ?? "Me" },
      { value: UNASSIGNED_FILTER, label: "No person" },
      ...(choices.offerOperator ? [{ value: OPERATOR_ASSIGNEE, label: "Operator" }] : []),
      ...choices.people.map((p) => ({
        value: memberIdentity(p.id),
        label: p.displayName,
        lead: <HumanAvatar name={p.displayName} initials={p.initials} size={20} />,
      })),
    ],
    labelOf: (value) => personFilterLabel(value, choices) ?? value,
    isOn: same, toggle: flip,
  }
}

function agentSpec(employees: Employee[], byName: Map<string, Employee>): FieldSpec {
  return {
    field: "agent", label: "Agent", plural: "agents",
    choices: [
      { value: UNASSIGNED_FILTER, label: "No agent" },
      ...employees.map((e) => ({
        value: e.name,
        label: e.displayName,
        lead: <EmployeeAvatar name={e.name} size={20} fontSize={10} className="bg-[var(--fill-secondary)]" />,
      })),
    ],
    labelOf: (value) => agentFilterLabel(value, byName) ?? value,
    isOn: same, toggle: flip,
  }
}

function labelSpec(registry: WorkItemLabelWire[]): FieldSpec {
  // A label is chosen by name; a link may carry its id, which reads the same.
  const matches = (entry: string, value: string) => entry === value || registry.some((l) => l.name === value && l.id === entry)
  return {
    field: "label", label: "Label", plural: "labels",
    choices: [
      { value: "@none", label: "No label" },
      ...registry.map((l) => ({ value: l.name, label: l.name, lead: DOT(l.color) })),
    ],
    labelOf: (value) => (value === "@none" ? "No label" : registry.find((l) => l.id === value)?.name ?? value),
    isOn: (values, value) => values.some((entry) => matches(entry, value)),
    toggle: (values, value) => (values.some((entry) => matches(entry, value)) ? values.filter((entry) => !matches(entry, value)) : [...values, value]),
  }
}

function sprintSpec(sprints: SprintWire[] | undefined): FieldSpec {
  const { open, closed } = splitSprintChoices(sprints)
  return {
    field: "sprint", label: "Sprint", plural: "sprints",
    choices: [
      { value: "active", label: "Active sprint" },
      { value: "none", label: "Backlog (no sprint)" },
      ...open.map((s) => ({ value: s.id, label: s.name, hint: s.status })),
      ...closed.map((s) => ({ value: s.id, label: s.name, group: "Closed" })),
    ],
    labelOf: (value) => sprintEntryLabel(value, sprints),
    isOn: (values, value) => sprintSelected(values, value, sprints),
    toggle: (values, value) => toggleSprintFilter(values, value, sprints) ?? [],
  }
}

function optionSpec(field: "priority" | "source", label: string, plural: string, options: { value: string; label: string }[]): FieldSpec {
  return { field, label, plural, choices: options, labelOf: (value) => options.find((o) => o.value === value)?.label ?? value, isOn: same, toggle: flip }
}

/** A department board's own Department field: it reads as that department, ticked, and any other choice is made on the
 *  Everything board, the one board that can show several. */
export interface BoardDepartment {
  slug: string
  onPick: (next: FieldFilter | undefined) => void
}

/** A board's own Project field: what it reads there, and what a choice does. */
export interface BoardProject {
  /** True where the value is the board itself and not a filter held, so it is not counted or cleared as one. */
  own?: boolean
  value: FieldFilter | undefined
  onPick: (next: FieldFilter | undefined) => void
}

/** Which held filters a board's chips do not apply, so they are not counted. */
export const hiddenFields = (boardDepartment: BoardDepartment | undefined, boardProject: BoardProject | null | undefined) => ({
  hideDepartment: !!boardDepartment,
  hideProject: boardProject === null || (boardProject !== undefined && (boardProject.own === true || !boardProject.value)),
})

/** What the Department chip reads: the board's own department, or the filter held. */
export function useDepartmentValue(filters: TodoFilters, boardDepartment: BoardDepartment | undefined): FieldFilter | undefined {
  const own = boardDepartment?.slug
  const held = fieldOf(filters, "department")
  return useMemo(() => (own === undefined ? held : { values: [own] }), [own, held])
}

/** The departments to choose from: the org's, then any a board exists for without one. */
function departmentSpec(departments: string[], rows: DepartmentRowWire[] | undefined): FieldSpec {
  const slugs = [...new Set([...departments, ...(rows ?? []).map((row) => row.slug)])]
  return {
    field: "department", label: "Department", plural: "departments",
    choices: slugs.map((slug) => ({ value: slug, label: departmentNameIn(rows, slug) })),
    labelOf: (value) => departmentNameIn(rows, value),
    isOn: same, toggle: flip,
  }
}

export function useFilterFields({ employees, byName, departments, departmentRows, personBoard, projectDepartments }: {
  employees: Employee[]
  byName: Map<string, Employee>
  departments: string[]
  departmentRows?: DepartmentRowWire[]
  personBoard?: string | null
  /** The Department choice in force, which the Project filter offers within. */
  projectDepartments?: FieldFilter
}): { specs: FilterFieldSpecs; sprints: ReturnType<typeof useSprints>; hasProjects: boolean } {
  const personChoices = usePersonFilterChoices(personBoard)
  const labels = useLabelRegistry(true)
  const sprints = useSprints(true)
  const labelData = labels.data
  const sprintData = sprints.data
  const projects = useProjects().data
  const specs = useMemo((): FilterFieldSpecs => ({
    person: personSpec(personChoices),
    agent: agentSpec(employees, byName),
    label: labelSpec(labelData ?? []),
    sprint: sprintSpec(sprintData),
    priority: optionSpec("priority", "Priority", "priorities", PRIORITY_OPTIONS),
    source: optionSpec("source", "Source", "sources", SOURCE_OPTIONS),
    department: departmentSpec(departments, departmentRows),
    project: projectSpec(projects, departmentRows, projectDepartments),
  }), [personChoices, employees, byName, labelData, sprintData, departments, departmentRows, projects, projectDepartments])
  return { specs, sprints, hasProjects: (projects?.length ?? 0) > 0 }
}

/** The chosen values the field has no row for, so each can still be unticked. */
export function unlistedValues(spec: FieldSpec, values: readonly string[]): string[] {
  return values.filter((value) => !spec.choices.some((choice) => spec.isOn([value], choice.value)))
}

/** The names a field's chosen values read as: the first, then how many more. */
function namesOf(spec: FieldSpec, entry: FieldFilter): string {
  const first = spec.labelOf(entry.values[0]!)
  return entry.values.length > 1 ? `${first} +${entry.values.length - 1}` : first
}

/** What a set chip reads: `Label: bug`, `Label: bug +2`, `Label is not bug`. */
export function fieldChipText(spec: FieldSpec, entry: FieldFilter): string {
  return entry.not ? `${spec.label} is not ${namesOf(spec, entry)}` : `${spec.label}: ${namesOf(spec, entry)}`
}

/** What a screen reader hears for a set chip: the field, is / is not, and how many. */
export function fieldChipName(spec: FieldSpec, entry: FieldFilter): string {
  const count = entry.values.length
  const first = spec.labelOf(entry.values[0]!)
  const more = count > 1 ? ` and ${count - 1} more` : ""
  return `${spec.label} ${entry.not ? "is not" : "is"} ${first}${more}`
}

/** A row's summary in the phone sheet: the names, with "not" ahead of an is-not. */
export function fieldValueText(spec: FieldSpec, entry: FieldFilter): string {
  return entry.not ? `not ${namesOf(spec, entry)}` : namesOf(spec, entry)
}

// ── Dates ───────────────────────────────────────────────────────────────────

export const DATE_FIELD_LABEL: Record<DateName, string> = { start: "Start", due: "Due", updated: "Updated" }

/** `20 Dec`, or `6 Jan 2027` in another year. */
function dayText(day: string, now: Date): string {
  const sameYear = day.slice(0, 4) === String(now.getFullYear())
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" as const }), timeZone: "UTC" })
}

/** What a date filter's value reads as: a choice's name, or the range's ends. */
export function dateValueText(kind: DateName, value: string, now: Date = new Date()): string {
  const choices = kind === "start" ? START_CHOICES : kind === "due" ? DUE_CHOICES : UPDATED_CHOICES
  const word = choices.find((choice) => choice.value === value)
  if (word) return word.label
  const range = parseDateRange(value)
  if (!range) return value
  if (range.from && range.to) return `${dayText(range.from, now)} to ${dayText(range.to, now)}`
  return range.from ? `from ${dayText(range.from, now)}` : `up to ${dayText(range.to!, now)}`
}

export const dateChipText = (kind: DateName, value: string): string => `${DATE_FIELD_LABEL[kind]}: ${dateValueText(kind, value)}`

