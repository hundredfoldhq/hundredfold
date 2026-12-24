import { Folder, Plus } from "@/components/ui/icon"
import type { ProjectWire } from "@/lib/project-api"
import type { WorkItemProjectWire } from "@/lib/api"
import { PickerNote, PickerRow } from "./picker-shell"

/* A department's projects as option rows, with "No project" first. The Todo page, the New Todo form, a card's menu
 * sheet and a department move all choose from these. */

/** How many open Todos a project holds, at the end of its row. */
function OpenCount({ of }: { of: number | undefined }) {
  return of === undefined ? null : <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">{of}</span>
}

export function ProjectPickerContent({
  projects,
  current,
  onPick,
  onDone,
  sheet,
  testPrefix = "project-option",
  onNewProject,
  departmentName,
  subTodos = 0,
}: {
  /** The department's projects that can take a Todo. */
  projects: ProjectWire[]
  /** What the Todo (or the draft) is in now. */
  current: Pick<WorkItemProjectWire, "ref" | "name" | "archived"> | null
  /** Told the choice; null is no project. Picking what is already chosen says nothing. */
  onPick: (project: ProjectWire | null) => void
  onDone: () => void
  sheet?: boolean
  testPrefix?: string
  /** Offered only to somebody who may make projects here. */
  onNewProject?: () => void
  departmentName?: string
  /** Sub-Todos that go where this Todo goes. */
  subTodos?: number
}) {
  const choose = (project: ProjectWire | null) => {
    if (current?.ref === "" || (project?.ref ?? null) !== (current?.ref ?? null)) onPick(project)
    onDone()
  }
  return (
    <>
      <PickerRow
        sheet={sheet}
        label="No project"
        checked={current === null}
        onSelect={() => choose(null)}
        testId={`${testPrefix}-none`}
      />
      {/* An archived one the Todo is still in reads here, and takes nothing new. */}
      {current?.archived && <PickerRow sheet={sheet} label={current.name} sub="Archived" checked disabled testId={`${testPrefix}-${current.ref}`} />}
      {projects.map((project) => (
        <PickerRow
          key={project.ref}
          sheet={sheet}
          glyph={<Folder size={14} aria-hidden className="flex-none text-[var(--text-tertiary)]" />}
          label={project.name}
          checked={current?.ref === project.ref}
          trailing={<OpenCount of={project.openTodos} />}
          onSelect={() => choose(project)}
          testId={`${testPrefix}-${project.ref}`}
        />
      ))}
      {onNewProject && (
        <PickerRow
          sheet={sheet}
          glyph={<Plus size={14} aria-hidden className="flex-none text-[var(--accent-soft-foreground)]" />}
          label={<span className="text-[var(--accent-soft-foreground)]">New project{departmentName ? ` in ${departmentName}` : ""}</span>}
          onSelect={() => {
            onDone()
            onNewProject()
          }}
          testId="project-new"
        />
      )}
      {subTodos > 0 && <PickerNote>{subTodos === 1 ? "Its sub-Todo follows this Todo." : `Its ${subTodos} sub-Todos follow this Todo.`}</PickerNote>}
    </>
  )
}
