import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Folder } from "@/components/ui/icon"
import { api, type WorkItemDetailWire } from "@/lib/api"
import { todoPath } from "@/lib/todo-id"
import { useProjectList } from "@/hooks/use-projects"
import { offeredProjects } from "../projects/project-access"
import { RailRow } from "./rail-rows"
import type { RailPickers } from "./props-rail"

/* The rail's Project row. A top-level Todo's is chosen among its department's projects; a sub-Todo's is its root's,
 * which the row names and leads to. Where the department has no project and the Todo is in none there is no row. */

/** The department of the Todo's root, whose projects a sub-Todo's row is about. */
function useRootDepartment(item: WorkItemDetailWire["workItem"]): string | null {
  const rootId = item.rootId ?? item.id
  const tree = useQuery({ queryKey: ["work-item-tree", rootId], queryFn: () => api.getWorkItemTree(rootId), staleTime: 10_000, enabled: !!item.parentId })
  return item.parentId ? tree.data?.tree.root.department ?? item.department : item.department
}

function ProjectName({ project }: { project: WorkItemDetailWire["workItem"]["project"] }) {
  return (
    <>
      <Folder size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
      {project ? <span className="min-w-0 truncate">{project.name}</span> : <span className="text-[var(--text-tertiary)]">No project</span>}
      {project?.archived && <span className="flex-none text-[12px] font-normal text-[var(--text-tertiary)]">Archived</span>}
    </>
  )
}

export function ProjectRailRow({ detail, pick, onOpenTodo }: {
  detail: WorkItemDetailWire
  pick: ReturnType<NonNullable<RailPickers["rowFor"]>>
  onOpenTodo?: (id: string) => void
}) {
  const item = detail.workItem
  const department = useRootDepartment(item)
  const projects = useProjectList()
  const rootId = item.parentId ? item.rootId ?? item.parentId : null
  if (!item.project && offeredProjects(projects, department).length === 0) return null
  if (rootId) {
    return (
      <RailRow quiet testId="rail-project">
        <ProjectName project={item.project} />
        <span className="flex-none text-[12px] font-normal text-[var(--text-tertiary)]">
          · follows{" "}
          <Link
            to={todoPath(rootId)}
            onClick={(event) => {
              if (!onOpenTodo || event.metaKey || event.ctrlKey || event.shiftKey) return
              event.preventDefault()
              onOpenTodo(rootId)
            }}
            className="focus-outline rounded-sm text-[var(--accent-soft-foreground)] underline-offset-2 hover:underline"
          >
            {rootId}
          </Link>
        </span>
      </RailRow>
    )
  }
  return (
    <div className="relative">
      <RailRow quiet testId="rail-project" label="Project" onOpen={pick?.onOpen} open={pick?.open}>
        <ProjectName project={item.project} />
      </RailRow>
      {pick?.picker}
    </div>
  )
}
