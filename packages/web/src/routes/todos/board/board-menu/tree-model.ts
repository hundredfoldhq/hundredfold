import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import type { ProjectWire } from "@/lib/project-api"
import { boardDepartmentOf } from "../board-scope"
import { boardKey, type BoardId } from "../board-route"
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
    }
  | { kind: "project"; key: string; parent: string; target: BoardId; title: string; project: ProjectWire; current: boolean }

export type BoardRow = Extract<TreeRow, { kind: "board" }>

export interface TreeInput {
  board: BoardId
  /** The rows listed (archived ones only when asked for); undefined while loading. */
  listed: DepartmentRowWire[] | undefined
  projects: ProjectWire[]
  /** Attention and Everything, the operator's lenses. */
  lenses: boolean
  /** The departments whose projects show, out of a search. */
  expanded: ReadonlySet<string>
  /** What is typed in the box, and the departments folded again while it is. */
  query: string
  folded: ReadonlySet<string>
}

/** An archived project takes no new Todos and is out of the list, except while its board is open. */
export const listedProjects = (projects: ProjectWire[], department: string, current: string): ProjectWire[] =>
  projects.filter((project) => project.department === department && (!project.archived || project.ref === current))

export function treeRows({ board, listed, projects, lenses, expanded, query, folded }: TreeInput): TreeRow[] {
  const needle = query.trim().toLowerCase()
  const has = (text: string | null | undefined) => !!text && text.toLowerCase().includes(needle)
  const current = boardKey(board)
  const { personal, yours, others } = menuGroups(listed ?? [])

  const lensRows = (["attention", "everything"] as const).flatMap((lens): TreeRow[] => {
    const title = lens === "attention" ? "Attention" : "Everything"
    if (!lenses || (needle && !has(title))) return []
    return [{ kind: "board", key: lens, target: { kind: lens }, title, lens, current: current === lens, unfolds: 0, expanded: false }]
  })

  const departmentRows = (dept: DepartmentRowWire | undefined, isPersonal = false): TreeRow[] => {
    const title = departmentTitleOf(dept, dept?.slug ?? "Personal")
    const shown = dept ? listedProjects(projects, dept.slug, current) : []
    const found = needle ? shown.filter((project) => has(project.name)) : shown
    if (needle && found.length === 0 && !has(isPersonal ? "Personal" : title) && !has(dept?.prefix)) return []
    const slug = dept?.slug ?? ""
    // While searching, a department with a match is open unless it was folded again.
    const open = needle && found.length > 0 ? !folded.has(slug) : expanded.has(slug)
    const unfolds = needle ? found.length : shown.length
    const row: TreeRow = {
      kind: "board",
      key: dept?.slug ?? "personal",
      // A department with a colon in its name has no link of its own: it is reached through Everything.
      target: !dept ? null : dept.slug.includes(":") ? { kind: "everything" } : { kind: "department", slug: dept.slug },
      title: isPersonal ? "Personal" : title,
      dept,
      personal: isPersonal,
      current: !!dept && current === dept.slug,
      unfolds,
      expanded: unfolds > 0 && open,
    }
    if (!row.expanded) return [row]
    return [row, ...found.map((project): TreeRow => ({
      kind: "project", key: project.ref, parent: row.key, target: { kind: "project", ref: project.ref },
      title: project.name, project, current: current === project.ref,
    }))]
  }

  const section = (label: string, rows: TreeRow[]): TreeRow[] => (rows.length > 0 ? [{ kind: "heading", key: `heading:${label}`, label }, ...rows] : [])
  return [
    ...section("Your personal board", listed ? departmentRows(personal, true) : []),
    ...section("Boards", [...lensRows, ...others.flatMap((dept) => departmentRows(dept))]),
    ...section("Yours", yours.flatMap((dept) => departmentRows(dept))),
  ]
}

/** The department being shown starts unfolded, the rest folded. */
export const startExpanded = (board: BoardId): Set<string> => {
  const department = boardDepartmentOf(board)
  return new Set(department === null ? [] : [department])
}
