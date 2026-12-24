import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import type { ProjectWire } from "@/lib/project-api"
import { boardDepartmentOf } from "../board-scope"
import { boardKey, departmentBoard, type BoardId } from "../board-route"
import { menuGroups } from "./groups"

/* The title menu's rows as a tree: boards, and under each department its projects. Pure. */

export type TreeRow =
  | { kind: "heading"; key: string; label: string }
  | {
      kind: "board"
      key: string
      /** Null for the personal board before it has been made. */
      target: BoardId | null
      title: string
      dept?: DepartmentRowWire
      lens?: "attention" | "everything"
      personal?: boolean
      current: boolean
      /** Its projects, when it has any to list. */
      unfolds: number
      expanded: boolean
      /** The search found it by its own name or prefix. */
      match: boolean
    }
  | { kind: "project"; key: string; parent: string; target: BoardId; title: string; project: ProjectWire; current: boolean; match: boolean }
  /** Under an unfolded department the reader manages. */
  | { kind: "new-project"; key: string; parent: string; department: string; title: string }

export type BoardRow = Extract<TreeRow, { kind: "board" }>

export interface TreeInput {
  board: BoardId
  /** The rows listed (archived ones only when asked for); undefined while loading. */
  listed: DepartmentRowWire[] | undefined
  projects: ProjectWire[]
  /** Attention and Everything, the operator's lenses. */
  lenses: boolean
  /** The departments the reader may make projects in. Each that has projects offers it beneath them, and so does the
   *  one being shown, which is how a department gets its first. */
  manageable: ReadonlySet<string>
  /** "Show archived" is on. */
  showArchived: boolean
  /** The departments whose projects show, out of a search. */
  expanded: ReadonlySet<string>
  /** What is typed in the box, and the departments folded or unfolded by hand while it is. */
  query: string
  chosen: ReadonlyMap<string, boolean>
}

/** An archived project takes no new Todos and is out of the list, except while its board is open or archived ones are asked for. */
export const listedProjects = (projects: ProjectWire[], department: string, current: string, showArchived = false): ProjectWire[] =>
  projects.filter((project) => project.department === department && (!project.archived || showArchived || project.ref === current))

interface Search extends Pick<TreeInput, "projects" | "expanded" | "chosen" | "manageable" | "showArchived"> {
  /** The department whose board, or whose project's board, is open. */
  shown: string | null
  needle: string
  current: string
}

const has = (needle: string, text: string | null | undefined) => !!text && text.toLowerCase().includes(needle)

/** A department while something is typed: its matching projects, or all of them when the search finds the
 *  department itself (by name or prefix). Null where it finds neither. */
function searched(search: Search, slug: string, listed: ProjectWire[], names: (string | null | undefined)[]) {
  const { needle, expanded, chosen } = search
  const match = names.some((name) => has(needle, name))
  const matched = listed.filter((project) => has(needle, project.name))
  if (!match && matched.length === 0) return null
  // A project's match opens its department; a department found by name stays as it was.
  return { found: match ? listed : matched, open: chosen.get(slug) ?? (matched.length > 0 || expanded.has(slug)), match }
}

/** What a department shows of its projects, whether it is unfolded, and whether a search found it by its own name. */
function unfolded(search: Search, dept: DepartmentRowWire | undefined, title: string) {
  const listed = dept ? listedProjects(search.projects, dept.slug, search.current, search.showArchived) : []
  const slug = dept?.slug ?? ""
  if (search.needle) return searched(search, slug, listed, [title, dept?.prefix])
  return { found: listed, open: search.expanded.has(slug), match: false }
}

/** The personal board before it is made: a row with no department behind it yet. */
const NOT_MADE = { key: "personal", target: null, current: false }

const made = (dept: DepartmentRowWire, current: string) => ({ key: dept.slug, target: departmentBoard(dept.slug), current: current === dept.slug })

/** The department a "New project" row is for, where there is to be one. While something is typed the rows are what was
 *  found, and nothing to make. */
function offersNew(search: Search, dept: DepartmentRowWire | undefined, projects: number): string | null {
  if (!dept || search.needle || !search.manageable.has(dept.slug)) return null
  return projects > 0 || search.shown === dept.slug ? dept.slug : null
}

const projectRow = (search: Search, parent: string, project: ProjectWire): TreeRow => ({
  kind: "project", key: project.ref, parent, target: { kind: "project", ref: project.ref },
  title: project.name, project, current: search.current === project.ref, match: has(search.needle, project.name),
})

const newProjectRows = (department: string | null, parent: string, title: string): TreeRow[] =>
  department === null ? [] : [{ kind: "new-project", key: `new-project:${department}`, parent, department, title: `New project in ${title}` }]

/** One department's row, then its projects' when unfolded. */
function departmentRows(search: Search, dept: DepartmentRowWire | undefined, personal = false): TreeRow[] {
  const title = personal ? "Personal" : departmentTitleOf(dept, dept?.slug ?? "")
  const shown = unfolded(search, dept, title)
  if (!shown) return []
  const { found, open, match } = shown
  const place = dept ? made(dept, search.current) : NOT_MADE
  const makes = offersNew(search, dept, found.length)
  const under = [...found.map((project) => projectRow(search, place.key, project)), ...newProjectRows(makes, place.key, title)]
  const row: TreeRow = { kind: "board", ...place, title, dept, personal, unfolds: under.length, expanded: under.length > 0 && open, match }
  return row.expanded ? [row, ...under] : [row]
}

export function treeRows({ board, listed, projects, lenses, manageable, showArchived, expanded, query, chosen }: TreeInput): TreeRow[] {
  const needle = query.trim().toLowerCase()
  const current = boardKey(board)
  const search: Search = { needle, current, projects, expanded, chosen, manageable, showArchived, shown: boardDepartmentOf(board) }
  const { personal, yours, others } = menuGroups(listed ?? [])

  const lensRows = (["attention", "everything"] as const).flatMap((lens): TreeRow[] => {
    const title = lens === "attention" ? "Attention" : "Everything"
    if (!lenses || (needle && !has(needle, title))) return []
    return [{ kind: "board", key: lens, target: { kind: lens }, title, lens, current: current === lens, unfolds: 0, expanded: false, match: true }]
  })

  const section = (label: string, rows: TreeRow[]): TreeRow[] => (rows.length > 0 ? [{ kind: "heading", key: `heading:${label}`, label }, ...rows] : [])
  return [
    ...section("Your personal board", listed ? departmentRows(search, personal, true) : []),
    ...section("Boards", [...lensRows, ...others.flatMap((dept) => departmentRows(search, dept))]),
    ...section("Yours", yours.flatMap((dept) => departmentRows(search, dept))),
  ]
}

/** The department being shown starts unfolded, the rest folded. */
export const startExpanded = (board: BoardId): Set<string> => {
  const department = boardDepartmentOf(board)
  return new Set(department === null ? [] : [department])
}
