import type { Employee } from "@/lib/api"
import type { DetachedRootWire, SessionTreeNodeWire, SessionTreeWire } from "@/lib/session-tree-api"

/** A session the `~` picker can offer: one of the Todo's (linked, detached or spawned) or one found by search. */
export interface SessionTagCandidate {
  id: string
  employee: string | null
  /** The employee's display name, or the raw handle when the roster does not know it. */
  employeeName: string
  title: string | null
  status: string | null
  /** The operator detached it from this Todo. */
  detached: boolean
  /** From the Todo's own sessions rather than a search. */
  ofTodo: boolean
}

export const SESSION_TAG_PICKER_LIMIT = 8

function nameOf(employee: string | null, byName: ReadonlyMap<string, Employee>): string {
  if (!employee) return "Session"
  return byName.get(employee)?.displayName ?? employee
}

function walk(node: SessionTreeNodeWire, detached: boolean, byName: ReadonlyMap<string, Employee>, out: SessionTagCandidate[]): void {
  if (!node.archived) {
    out.push({ id: node.id, employee: node.employee, employeeName: nameOf(node.employee, byName), title: node.title, status: node.status, detached, ofTodo: true })
  }
  for (const child of node.children) walk(child, detached, byName, out)
}

/** Every session in a Todo's tree, detached roots and their descendants included, each once. */
export function todoSessionCandidates(tree: SessionTreeWire | undefined, byName: ReadonlyMap<string, Employee>): SessionTagCandidate[] {
  if (!tree) return []
  const out: SessionTagCandidate[] = []
  for (const root of tree.roots) walk(root, false, byName, out)
  for (const { node } of (tree.detached ?? []) as DetachedRootWire[]) walk(node, true, byName, out)
  const seen = new Set<string>()
  return out.filter((candidate) => (seen.has(candidate.id) ? false : (seen.add(candidate.id), true)))
}

/** The session records a search returns, as candidates. Archived ones and terminals take no message and are left out. */
export function searchedSessionCandidates(records: Record<string, unknown>[], byName: ReadonlyMap<string, Employee>): SessionTagCandidate[] {
  return records.flatMap((record) => {
    const id = typeof record.id === "string" ? record.id : ""
    if (!id || record.archivedAt || record.source === "terminal") return []
    const employee = typeof record.employee === "string" && record.employee ? record.employee : null
    return [{
      id,
      employee,
      employeeName: nameOf(employee, byName),
      title: typeof record.title === "string" ? record.title : null,
      status: typeof record.status === "string" ? record.status : null,
      detached: false,
      ofTodo: false,
    }]
  })
}

/** The candidates a typed query keeps: an id that starts with it, an employee or display name that does, or a title that contains it. */
export function filterSessionTagCandidates(candidates: SessionTagCandidate[], query: string): SessionTagCandidate[] {
  const q = query.toLowerCase()
  if (!q) return candidates
  return candidates.filter(
    (c) => c.id.toLowerCase().startsWith(q) || c.employee?.toLowerCase().startsWith(q) || c.employeeName.toLowerCase().startsWith(q) || c.title?.toLowerCase().includes(q),
  )
}

/** The Todo's sessions that match, then the searched ones that do not repeat them, up to the picker's limit. */
export function mergeSessionTagCandidates(ofTodo: SessionTagCandidate[], searched: SessionTagCandidate[]): SessionTagCandidate[] {
  const seen = new Set(ofTodo.map((c) => c.id))
  return [...ofTodo, ...searched.filter((c) => !seen.has(c.id))].slice(0, SESSION_TAG_PICKER_LIMIT)
}
