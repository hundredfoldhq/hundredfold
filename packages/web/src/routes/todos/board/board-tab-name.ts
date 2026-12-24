import { useCallback } from "react"
import { useDepartments } from "@/hooks/use-departments"
import { useProjects } from "@/hooks/use-projects"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import type { ProjectWire } from "@/lib/project-api"
import { isBoardTabId } from "@/routes/chat/layout/core-tab-ids"
import { fieldOf, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter } from "@/lib/todo-filter-params"
import { refDepartment } from "@/lib/project-ref"
import type { BoardId } from "./board-route"
import { boardOfTabId } from "./board-tab-key"

/* What a `board:` tab is called: what it shows. Its projects, else its departments, by name; a count once there are
 * too many to read. A project the reader may not read is named as one that does not exist is. */

const MOST_NAMES = 3

interface Names {
  departments: readonly DepartmentRowWire[] | undefined
  /** Undefined until the list is read. */
  projects: readonly ProjectWire[] | undefined
}

function projectName(ref: string, { departments, projects }: Names): string {
  if (ref.endsWith(":-")) return `${departmentNameIn(departments, refDepartment(ref))}: no project`
  if (!projects) return "Project"
  return projects.find((project) => project.ref === ref)?.name ?? "Not available"
}

function listed(filter: FieldFilter, name: (value: string) => string, many: string): string {
  return filter.values.length > MOST_NAMES ? `${filter.values.length} ${many}` : filter.values.map(name).join(", ")
}

/** The departments a tab of Everything is filtered to. */
function departmentList(filters: TodoFilters, names: Names): string | undefined {
  const entry = fieldOf(filters, "department")
  if (!entry) return undefined
  const list = listed(entry, (slug) => departmentNameIn(names.departments, slug), "departments")
  return entry.not ? `Not ${list}` : list
}

/** A department's board or Everything, which a Project filter may narrow. */
function scopeName(board: BoardId, filters: TodoFilters, names: Names): string {
  const entry = fieldOf(filters, "project")
  const projects = entry && listed(entry, (ref) => projectName(ref, names), "projects")
  if (projects && !entry.not) return projects
  const base = board.kind === "department" ? departmentNameIn(names.departments, board.slug)
    : departmentList(filters, names) ?? "Everything"
  return projects ? `${base}, not ${projects}` : base
}

export function boardTabName(tabId: string, names: Names): string {
  const at = boardOfTabId(tabId)
  if (!at) return "Board"
  if (at.board.kind === "attention") return "Attention"
  return at.board.kind === "project" ? projectName(at.board.ref, names) : scopeName(at.board, at.filters, names)
}

interface NamedItem {
  id: string
  title: string
}

/** Puts its name on each `board:` tab of a strip. The lists are read only while such a tab is open. */
export function useBoardTabNames(tabIds: readonly string[]) {
  const open = tabIds.some(isBoardTabId)
  const departments = useDepartments(open).data
  const projects = useProjects(open).data
  return useCallback(
    <Item extends NamedItem>(item: Item): Item => (isBoardTabId(item.id) ? { ...item, title: boardTabName(item.id, { departments, projects }) } : item),
    [departments, projects],
  )
}
