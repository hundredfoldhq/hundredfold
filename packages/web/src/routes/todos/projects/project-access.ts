import { useMemo } from "react"
import { useDepartments } from "@/hooks/use-departments"
import { useMemberGrants } from "@/hooks/use-principal"
import type { BoardRole } from "@/lib/accounts-api"
import type { DepartmentRowWire } from "@/lib/department-api"
import type { ProjectWire } from "@/lib/project-api"

/* What a reader is offered of projects. The gateway is what enforces: these only keep a control from somebody it
 * would refuse (specs/018-todo-projects FR-007 to FR-010). */

/** The projects a picker offers in a department: an archived one takes nothing new. */
export function offeredProjects(projects: ProjectWire[], department: string | null | undefined): ProjectWire[] {
  return projects.filter((project) => project.department === department && !project.archived)
}

/** Where the reader may make and manage projects. The operator (`grants` null): every department but an archived one
 *  and a private one that is not theirs. A member: the ones they own. */
export function manageableDepartments(rows: DepartmentRowWire[], grants: readonly { department: string; role: BoardRole }[] | null): DepartmentRowWire[] {
  return rows.filter((row) => {
    if (row.archived) return false
    if (grants) return grants.some((grant) => grant.department === row.slug && grant.role === "owner")
    return !(row.private && !row.owned)
  })
}

const NO_ROWS: DepartmentRowWire[] = []

export function useManageableDepartments(): DepartmentRowWire[] {
  const departments = useDepartments().data ?? NO_ROWS
  const grants = useMemberGrants()
  return useMemo(() => manageableDepartments(departments, grants), [departments, grants])
}
