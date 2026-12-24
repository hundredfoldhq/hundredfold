import { useState } from "react"
import { useProjects } from "@/hooks/use-projects"
import type { ProjectWire } from "@/lib/project-api"
import { refDepartment } from "@/lib/project-ref"
import { offeredProjects } from "./project-access"

/* The project a draft Todo is bound for. It is one of the chosen department's open projects or none, so moving the draft
 * to another department lets it go by itself, and a sub-Todo, which follows its root, has none to choose. */

const NONE: ProjectWire[] = []

const inDepartment = (ref: string | null, department: string | null) => (ref !== null && refDepartment(ref) === department ? ref : null)

export function useDraftProject(department: string | null, hasParent: boolean, seeded: string | null) {
  const [ref, setRef] = useState(seeded)
  const list = useProjects()
  const offered = hasParent ? NONE : offeredProjects(list.data ?? NONE, department)
  const chosen = offered.find((project) => project.ref === ref) ?? null
  // Sent before the list has answered, a board's project still goes: the gateway says if it cannot take a Todo.
  const unread = list.data || hasParent ? null : inDepartment(ref, department)
  return {
    offered,
    chosen,
    /** What to send as `department`: the project's ref, or the department alone. */
    place: chosen?.ref ?? unread ?? department,
    choose: (project: ProjectWire | null) => setRef(project?.ref ?? null),
    changed: ref !== seeded,
    reset: () => setRef(seeded),
  }
}
