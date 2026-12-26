import { fieldOf, withField, type TodoFilters } from "@/lib/todo-filters"
import type { FieldFilter, FilterField } from "@/lib/todo-filter-params"
import { refDepartment } from "@/lib/project-ref"
import { departmentBoard, type BoardId } from "./board-route"

/* What a board applies of the filters held, and what a choice in the Department or Project chip opens
 * (specs/018-todo-projects/contracts/board-link.md). Pure: a filter the reader cannot see on a board never
 * decides what that board or the next one shows. */

/** The department a board stands in: its own, or its project's. None for Everything, Attention and a sub-board. */
export function boardDepartmentOf(board: BoardId): string | null {
  if (board.kind === "department") return board.slug
  return board.kind === "project" ? refDepartment(board.ref) : null
}

/** One field as `board` applies it. A department's board is its department, so it takes no Department filter, and of
 *  the projects only its own. A project's board takes neither. Attention and sub-Todos take no Project filter. */
export function appliedFilter(board: BoardId, filters: TodoFilters, field: FilterField): FieldFilter | undefined {
  const entry = fieldOf(filters, field)
  if (!entry || (field !== "department" && field !== "project")) return entry
  if (field === "department") return board.kind === "department" || board.kind === "project" ? undefined : entry
  if (board.kind === "everything") return entry
  if (board.kind !== "department") return undefined
  const values = entry.values.filter((ref) => refDepartment(ref) === board.slug)
  return values.length > 0 ? { ...entry, values } : undefined
}

/** The filters as `board` applies them: what it counts, shows as set and sends. */
export function shownFilters(board: BoardId, filters: TodoFilters): TodoFilters {
  const department = appliedFilter(board, filters, "department")
  const project = appliedFilter(board, filters, "project")
  if (department === fieldOf(filters, "department") && project === fieldOf(filters, "project")) return filters
  return withField(withField(filters, "project", project), "department", department)
}

/** The filters for `board` once `chosen` is picked or linked to on it: without a Department filter the board does not
 *  show and that rules one of those projects out, which would empty the next board that applies both. A "not" Project
 *  filter chooses none. */
function freedFor(board: BoardId, filters: TodoFilters, chosen: FieldFilter | undefined): TodoFilters {
  const department = fieldOf(filters, "department")
  if (!department || !chosen || chosen.not || appliedFilter(board, filters, "department")) return filters
  const ruledOut = chosen.values.some((ref) => department.values.includes(refDepartment(ref)) === (department.not === true))
  return ruledOut ? withField(filters, "department", undefined) : filters
}

const SCOPE_FIELDS = ["department", "project"] as const

const sameChoice = (a: FieldFilter | undefined, b: FieldFilter | undefined): boolean =>
  !!a?.not === !!b?.not && [...(a?.values ?? [])].sort().join("\n") === [...(b?.values ?? [])].sort().join("\n")

/** The part of a remembered choice the board does not apply, so its link never held it. */
function unapplied(board: BoardId, remembered: TodoFilters, field: FilterField): FieldFilter | undefined {
  const entry = fieldOf(remembered, field)
  const applied = new Set(appliedFilter(board, remembered, field)?.values)
  const values = entry?.values.filter((value) => !applied.has(value)) ?? []
  return values.length > 0 ? { ...entry, values } : undefined
}

/** The filters of a board's link with the remembered Department and Project choices it leaves out put back, so they are
 *  there for the next board that applies them. A link that says what `board` applies of a remembered choice stands for
 *  the whole of it; one that says something else replaces it, and one that says nothing keeps what it could not. A
 *  Department filter that rules out a project the link names does not come back (`freedFor`). */
export function withRemembered(board: BoardId, linked: TodoFilters, remembered: TodoFilters | null): TodoFilters {
  if (!remembered) return linked
  let out = linked
  for (const field of SCOPE_FIELDS) {
    const held = fieldOf(linked, field)
    const kept = sameChoice(held, appliedFilter(board, remembered, field)) ? fieldOf(remembered, field)
      : held ?? unapplied(board, remembered, field)
    if (kept !== held) out = { ...out, fields: { ...out.fields, [field]: kept } }
  }
  return freedFor(board, out, fieldOf(linked, "project"))
}

/** Where a choice in a chip goes: the board that then shows, and the filters that replace the remembered ones. */
export interface ScopeMove {
  board: BoardId
  filters: TodoFilters
}

const isOnly = (next: FieldFilter | undefined, value: string): boolean =>
  !!next && !next.not && next.values.length === 1 && next.values[0] === value

/** A choice in the Department chip; null when it says what the board already is. Only Everything can show another
 *  department, or several, so from any other board the choice opens it. */
export function pickDepartment(board: BoardId, filters: TodoFilters, next: FieldFilter | undefined): ScopeMove | null {
  const own = boardDepartmentOf(board)
  if (own !== null && isOnly(next, own)) return null
  const carried = own === null ? filters : withField(filters, "project", appliedFilter(board, filters, "project"))
  return { board: own === null ? board : { kind: "everything" }, filters: withField(carried, "department", next) }
}

/** A choice in the Project chip. A project's board shows one project, so another choice opens its department's, or
 *  Everything filtered to the department where that has no board of its own. */
export function pickProject(board: BoardId, filters: TodoFilters, next: FieldFilter | undefined): ScopeMove | null {
  const picked = withField(filters, "project", next)
  if (board.kind !== "project") return { board, filters: freedFor(board, picked, next) }
  if (isOnly(next, board.ref)) return null
  const own = refDepartment(board.ref)
  const to = departmentBoard(own)
  return { board: to, filters: to.kind === "everything" ? withField(picked, "department", { values: [own] }) : freedFor(to, picked, next) }
}
