import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import type { ProjectWire } from "@/lib/project-api"
import { noProjectRef, refDepartment } from "@/lib/project-ref"
import type { FieldFilter } from "@/lib/todo-filter-params"
import type { FieldChoice, FieldSpec } from "../filter-fields"

/* The Project filter's choices and names: its values are refs, grouped by department, each group ending in
 * "No project". With departments chosen (or on a department's board) it offers only theirs. */

const same = (values: readonly string[], value: string) => values.includes(value)
const flip = (values: readonly string[], value: string) => (values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value])

const allows = (scope: FieldFilter | undefined, department: string): boolean =>
  !scope || scope.values.includes(department) !== (scope.not === true)

/** The departments the choices are grouped by: those with a project, and any the Department choice names. */
function groupsOf(projects: ProjectWire[], rows: DepartmentRowWire[] | undefined, scope: FieldFilter | undefined): string[] {
  const holding = new Set(projects.map((project) => project.department))
  if (scope && !scope.not) for (const department of scope.values) holding.add(department)
  const ordered = [...(rows ?? []).map((row) => row.slug).filter((slug) => holding.has(slug)), ...holding]
  return [...new Set(ordered)].filter((department) => allows(scope, department))
}

export function projectSpec(projects: ProjectWire[] | undefined, rows: DepartmentRowWire[] | undefined, scope: FieldFilter | undefined): FieldSpec {
  const list = projects ?? []
  const groups = groupsOf(list, rows, scope)
  const several = groups.length > 1
  const title = (department: string) => departmentNameIn(rows, department)
  const choices = groups.flatMap((department): FieldChoice[] => [
    ...list
      .filter((project) => project.department === department && !project.archived)
      .map((project) => ({ value: project.ref, label: project.name, group: title(department) })),
    { value: noProjectRef(department), label: "No project", group: title(department), quiet: true },
  ])
  // Two projects may share a name in different departments: there the department is named too.
  const nameOf = (project: ProjectWire): string =>
    list.some((other) => other.ref !== project.ref && other.name.toLowerCase() === project.name.toLowerCase())
      ? `${project.name} (${title(project.department)})`
      : project.name
  const labelOf = (value: string): string => {
    const project = list.find((entry) => entry.ref === value)
    if (project) return nameOf(project)
    const department = refDepartment(value)
    const known = rows === undefined || rows.some((row) => row.slug === department)
    if (value === noProjectRef(department) && known) return several ? `No project in ${title(department)}` : "No project"
    return projects === undefined ? value : "Not available"
  }
  return { field: "project", label: "Project", plural: "projects", choices, labelOf, isOn: same, toggle: flip }
}
