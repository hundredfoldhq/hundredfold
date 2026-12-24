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

function ProjectRow({ project, checked, sheet, testId, onSelect }: { project: ProjectWire; checked: boolean; sheet: boolean | undefined; testId: string; onSelect: () => void }) {
  return (
    <PickerRow
      sheet={sheet}
      glyph={<Folder size={14} aria-hidden className="flex-none text-[var(--text-tertiary)]" />}
      label={project.name}
      checked={checked}
      trailing={<OpenCount of={project.openTodos} />}
      onSelect={onSelect}
      testId={testId}
    />
  )
}

function NewProjectRow({ departmentName, sheet, onSelect }: { departmentName: string | undefined; sheet: boolean | undefined; onSelect: () => void }) {
  return (
    <PickerRow
      sheet={sheet}
      glyph={<Plus size={14} aria-hidden className="flex-none text-[var(--accent-soft-foreground)]" />}
      label={<span className="text-[var(--accent-soft-foreground)]">New project{departmentName ? ` in ${departmentName}` : ""}</span>}
      onSelect={onSelect}
      testId="project-new"
    />
  )
}

/** The project the Todo is in, where that takes nothing new (archived). It goes first, so focus lands on it, and
 *  choosing it changes nothing. */
function KeptRow({ current, projects, sheet, testPrefix, onSelect }: {
  current: Pick<WorkItemProjectWire, "ref" | "name" | "archived"> | null
  projects: ProjectWire[]
  sheet: boolean | undefined
  testPrefix: string
  onSelect: () => void
}) {
  if (!current?.ref || projects.some((project) => project.ref === current.ref)) return null
  return <PickerRow sheet={sheet} label={current.name} sub={current.archived ? "Archived" : undefined} checked onSelect={onSelect} testId={`${testPrefix}-${current.ref}`} />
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
      <KeptRow current={current} projects={projects} sheet={sheet} testPrefix={testPrefix} onSelect={onDone} />
      <PickerRow
        sheet={sheet}
        label="No project"
        checked={current === null}
        onSelect={() => choose(null)}
        testId={`${testPrefix}-none`}
      />
      {projects.map((project) => <ProjectRow key={project.ref} project={project} checked={current?.ref === project.ref} sheet={sheet} testId={`${testPrefix}-${project.ref}`} onSelect={() => choose(project)} />)}
      {onNewProject && <NewProjectRow departmentName={departmentName} sheet={sheet} onSelect={() => { onDone(); onNewProject() }} />}
      {subTodos > 0 && <PickerNote>{subTodos === 1 ? "Its sub-Todo follows this Todo." : `Its ${subTodos} sub-Todos follow this Todo.`}</PickerNote>}
    </>
  )
}
