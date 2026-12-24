import { useState } from "react"
import { MoreHorizontal } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS } from "@/components/chat/session-row-menu"
import type { ProjectWire } from "@/lib/project-api"
import { useManageableDepartments } from "../projects/project-access"
import { LazyProjectDialog } from "../projects/project-dialog-lazy"
import type { ProjectStage } from "../projects/project-dialog"

/* A project board's `⋯`, for whoever manages the project's department: rename and describe it, archive it, or bring it
 * back. Everyone else has no such button; the gateway refuses them whatever a page shows. */

export function ProjectBoardMenu({ project, openTab = null }: { project: ProjectWire; /** "Open in its own tab", where the header has no room for its button. */ openTab?: (() => void) | null }) {
  const manages = useManageableDepartments().some((row) => row.slug === project.department)
  const [stage, setStage] = useState<ProjectStage | null>(null)
  if (!manages) return null
  const putAway = project.archived ? "unarchive" : "archive"
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" data-testid="project-board-menu" aria-label="Project actions" className="size-10 rounded-full">
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={SESSION_MENU_CONTENT_CLASS}>
          {openTab && (
            <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="board-open-tab" onSelect={openTab}>
              Open in its own tab
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="project-edit" onSelect={() => setStage("edit")}>
            Rename and describe…
          </DropdownMenuItem>
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid={`project-${putAway}`} onSelect={() => setStage(putAway)}>
            {project.archived ? "Un-archive project…" : "Archive project…"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {stage && <LazyProjectDialog key={stage} project={project} stage={stage} onClose={() => setStage(null)} />}
    </>
  )
}
