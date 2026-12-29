import { createContext, useCallback, useContext } from "react"
import { Folder } from "@/components/ui/icon"
import type { WorkItemCompactWire } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import { refDepartment } from "@/lib/project-ref"
import type { BoardId } from "../board/board-route"

/* Which project a card or a list row is in, in words, on a board wider than one project. */

export type ProjectLineOf = (item: WorkItemCompactWire) => string | null

export const ProjectLineContext = createContext<ProjectLineOf>(() => null)

/** A project's board and a Todo's sub-Todos are one project; a department's board is one department. */
export function useProjectLineOf(kind: BoardId["kind"], departments: DepartmentRowWire[] | undefined): ProjectLineOf {
  return useCallback(
    (item) => {
      const project = item.project
      if (!project || kind === "project" || kind === "subtree") return null
      return kind === "department" ? project.name : `${departmentNameIn(departments, refDepartment(project.ref))} · ${project.name}`
    },
    [kind, departments],
  )
}

export function ProjectLine({ item, className = "" }: { item: WorkItemCompactWire; className?: string }) {
  const text = useContext(ProjectLineContext)(item)
  if (!text) return null
  return (
    <span data-testid={`project-line-${item.id}`} title={text} className={`flex min-w-0 items-center gap-1.5 text-[calc(12px*var(--text-scale))] leading-4 text-[var(--text-secondary)] ${className}`}>
      <Folder size={12} aria-hidden className="flex-none" />
      <span className="truncate">{text}</span>
    </span>
  )
}
