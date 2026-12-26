import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu"
import { Folder } from "@/components/ui/icon"
import type { WorkItemCompactWire } from "@/lib/api"
import type { ProjectWire } from "@/lib/project-api"
import { MenuCheck } from "../filter-chips"
import { PickerSheet } from "../pickers/picker-shell"
import { ProjectPickerContent } from "../pickers/project-picker-content"
import { offeredProjects } from "../projects/project-access"
import { MENU_ITEM_CLASS } from "../sprints/sprint-card-menu"

/* "Move to project" in a card's or a list row's menu: a flyout on a desktop, a sheet on a phone. Only a top-level Todo
 * has a project of its own, and only one whose department has a project to offer, or that is in one, has anything to
 * choose here. */

export interface CardProjects {
  /** Every project the reader may read. Read by the board, never by a menu row: a query mounted inside the menu can
   *  refetch and rebuild it under the pointer. */
  list: ProjectWire[]
  /** `project` null takes the Todo out of its project. */
  move: (item: WorkItemCompactWire, project: ProjectWire | null) => void
  /** A phone: the choice is a sheet, not a flyout. */
  sheet: boolean
}

/** The projects a card's Todo may be moved between; null where the menu has nothing to offer about projects. */
function cardProjects(projects: ProjectWire[], item: WorkItemCompactWire): ProjectWire[] | null {
  if (item.parentId || !item.department) return null
  const offered = offeredProjects(projects, item.department)
  return offered.length > 0 || item.project ? offered : null
}

/** The menu's rows. `separated` puts a rule above them, where they follow rows of another kind. */
export function ProjectMenuItems({ item, projects, onSheet }: { item: WorkItemCompactWire; projects: CardProjects | undefined; onSheet: () => void }) {
  const offered = projects && cardProjects(projects.list, item)
  if (!offered) return null
  if (projects.sheet) {
    return (
      <>
        <ContextMenuSeparator />
        <ContextMenuItem
          className={MENU_ITEM_CLASS}
          data-testid="card-project-sheet-open"
          onSelect={(event) => {
            // The menu gives way to the sheet; the close that follows the choice would take the sheet down with it.
            event.preventDefault()
            onSheet()
          }}
        >
          Move to project…
        </ContextMenuItem>
      </>
    )
  }
  return <ProjectFlyout item={item} offered={offered} move={projects.move} />
}

/** The desktop's choice, beside the menu. */
function ProjectFlyout({ item, offered, move }: { item: WorkItemCompactWire; offered: ProjectWire[]; move: CardProjects["move"] }) {
  const current = item.project?.ref ?? null
  const choose = (project: ProjectWire | null) => {
    if ((project?.ref ?? null) !== current) move(item, project)
  }
  // The one it is in, where that takes nothing new (archived). First, so it is where the keyboard lands.
  const kept = item.project && !offered.some((project) => project.ref === current) ? item.project : null
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger className={MENU_ITEM_CLASS} data-testid="card-project">
          <Folder size={14} aria-hidden />
          Move to project
        </ContextMenuSubTrigger>
        <ContextMenuSubContent data-testid="card-project-flyout" className="max-h-[min(420px,70vh)] w-[240px] overflow-y-auto rounded-[var(--radius-xl)] p-1.5">
          {kept && <KeptItem project={kept} />}
          <ContextMenuItem className={MENU_ITEM_CLASS} data-testid="card-project-none" aria-current={current === null || undefined} onSelect={() => choose(null)}>
            No project
            <MenuCheck on={current === null} />
          </ContextMenuItem>
          {offered.map((project) => (
            <ContextMenuItem key={project.ref} className={MENU_ITEM_CLASS} data-testid={`card-project-${project.ref}`} aria-current={current === project.ref || undefined} onSelect={() => choose(project)}>
              <span className="min-w-0 truncate">{project.name}</span>
              <MenuCheck on={current === project.ref} />
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  )
}

/** Where the Todo is, checked: choosing it closes the menu and writes nothing. */
function KeptItem({ project }: { project: NonNullable<WorkItemCompactWire["project"]> }) {
  return (
    <ContextMenuItem className={MENU_ITEM_CLASS} data-testid={`card-project-${project.ref}`} aria-current>
      <span className="min-w-0 truncate">{project.name}</span>
      {project.archived && <span className="flex-none text-[11px] text-[var(--text-tertiary)]">Archived</span>}
      <MenuCheck on />
    </ContextMenuItem>
  )
}

export function ProjectSheet({ item, projects, onClose }: { item: WorkItemCompactWire; projects: CardProjects | undefined; onClose: () => void }) {
  if (!projects) return null
  const offered = cardProjects(projects.list, item)
  return (
    <PickerSheet title={`Project for ${item.id}`} onClose={onClose} testId="card-project-sheet">
      <ProjectPickerContent
        projects={offered ?? []}
        current={item.project ?? null}
        onPick={(project) => projects.move(item, project)}
        onDone={onClose}
        sheet
        testPrefix="card-project"
      />
    </PickerSheet>
  )
}
