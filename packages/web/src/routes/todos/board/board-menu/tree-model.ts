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

interface Search extends Pick<TreeInput, "projects" | "expanded" | "folded"> {
  needle: string
  current: string
}

const has = (needle: string, text: string | null | undefined) => !!text && text.toLowerCase().includes(needle)

/** A department with a colon in its name has no link of its own: it is reached through Everything. */
const targetOf = (slug: string): BoardId => (slug.includes(":") ? { kind: "everything" } : { kind: "department", slug })

/** What a department shows of its projects: those listed, those the search finds, and whether it is unfolded.
 *  Null where a search finds neither it nor any of them. */
function unfolded(search: Search, dept: DepartmentRowWire | undefined, title: string) {
  const { needle, current, projects, expanded, folded } = search
  const listed = dept ? listedProjects(projects, dept.slug, current) : []
  const slug = dept?.slug ?? ""
  if (!needle) return { found: listed, open: expanded.has(slug) }
  const found = listed.filter((project) => has(needle, project.name))
  if (found.length === 0 && !has(needle, title) && !has(needle, dept?.prefix)) return null
  // While searching, a department with a match is open unless it was folded again.
  return { found, open: found.length > 0 ? !folded.has(slug) : expanded.has(slug) }
}

/** The personal board before it is made: a row with no department behind it yet. */
const NOT_MADE = { key: "personal", target: null, current: false }

const made = (dept: DepartmentRowWire, current: string) => ({ key: dept.slug, target: targetOf(dept.slug), current: current === dept.slug })

/** One department's row, then its projects' when unfolded. */
function departmentRows(search: Search, dept: DepartmentRowWire | undefined, personal = false): TreeRow[] {
  const title = personal ? "Personal" : departmentTitleOf(dept, dept?.slug ?? "")
  const shown = unfolded(search, dept, title)
  if (!shown) return []
  const { found, open } = shown
  const place = dept ? made(dept, search.current) : NOT_MADE
  const row: TreeRow = { kind: "board", ...place, title, dept, personal, unfolds: found.length, expanded: found.length > 0 && open }
  if (!row.expanded) return [row]
  return [row, ...found.map((project): TreeRow => ({
    kind: "project", key: project.ref, parent: place.key, target: { kind: "project", ref: project.ref },
    title: project.name, project, current: search.current === project.ref,
  }))]
}

export function treeRows({ board, listed, projects, lenses, expanded, query, folded }: TreeInput): TreeRow[] {
  const needle = query.trim().toLowerCase()
  const current = boardKey(board)
  const search: Search = { needle, current, projects, expanded, folded }
  const { personal, yours, others } = menuGroups(listed ?? [])

  const lensRows = (["attention", "everything"] as const).flatMap((lens): TreeRow[] => {
    const title = lens === "attention" ? "Attention" : "Everything"
    if (!lenses || (needle && !has(needle, title))) return []
    return [{ kind: "board", key: lens, target: { kind: lens }, title, lens, current: current === lens, unfolds: 0, expanded: false }]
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
