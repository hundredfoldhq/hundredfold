import { useEffect, useRef, useState } from "react"
import type { WorkItemDetailWire } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import type { ProjectWire } from "@/lib/project-api"
import type { MemberCreator } from "@/hooks/use-member-creator-keeps"
import { offeredProjects } from "../projects/project-access"
import { DepartmentPickerContent } from "./picker-contents"
import { PickerNote, PickerRow } from "./picker-shell"
import { ProjectPickerContent } from "./project-picker-content"

/* The Department picker of a Todo that projects have something to say about. A top-level Todo that moves leaves its
 * project, and may land in one of the destination's in the same request: the second step says the one and offers the
 * other. With neither, the choice is the move, as it always was. */

interface Props {
  detail: WorkItemDetailWire
  departments: DepartmentRowWire[]
  projects: ProjectWire[]
  /** `project` is the destination's project the Todo goes into, or null for none. */
  commit: (department: string | null, project: ProjectWire | null) => void
  onDone: () => void
  sheet?: boolean
  memberCreator?: MemberCreator | null
}

/** Whether moving to `next` has something to say or to offer about projects. A sub-Todo stays in its root's. */
function asksAboutProjects(detail: WorkItemDetailWire, projects: ProjectWire[], next: string | null): boolean {
  if (detail.workItem.parentId) return false
  return !!detail.workItem.project || offeredProjects(projects, next).length > 0
}

export function DepartmentMovePicker({ detail, departments, projects, commit, onDone, sheet, memberCreator }: Props) {
  const [to, setTo] = useState<{ department: string | null } | null>(null)
  if (!to) {
    return (
      <DepartmentPickerContent
        detail={detail}
        departments={departments}
        commit={(department) => {
          if (!asksAboutProjects(detail, projects, department)) return commit(department, null)
          setTo({ department })
          return "stay"
        }}
        onDone={onDone}
        sheet={sheet}
        {...(memberCreator ? { memberCreator } : {})}
      />
    )
  }
  return (
    <MoveStep
      leaving={detail.workItem.project?.name ?? null}
      title={to.department === null ? null : departmentTitleOf(departments.find((row) => row.slug === to.department), to.department)}
      projects={offeredProjects(projects, to.department)}
      sheet={sheet}
      onBack={() => setTo(null)}
      onMove={(project) => commit(to.department, project)}
      onDone={onDone}
    />
  )
}

function MoveStep({ leaving, title, projects, sheet, onBack, onMove, onDone }: {
  leaving: string | null
  title: string | null
  projects: ProjectWire[]
  sheet: boolean | undefined
  onBack: () => void
  onMove: (project: ProjectWire | null) => void
  onDone: () => void
}) {
  const step = useRef<HTMLDivElement>(null)
  // The row that was pressed is gone with the first step, so focus lands on the first of these.
  useEffect(() => step.current?.querySelector<HTMLElement>("[data-picker-row]")?.focus(), [])
  return (
    <div ref={step}>
      <div data-testid="department-move-leaving" className="px-2.5 pb-1.5 pt-1 text-[13px] leading-snug text-[var(--text-primary)]">
        {title ? `Moving to ${title}.` : "Moving out of its department."}
        {leaving && <> It leaves {leaving}.</>}
      </div>
      {title ? (
        <ProjectPickerContent
          projects={projects}
          // Nothing in the destination is chosen yet, "No project" included: every row is a choice to make.
          current={{ ref: "", name: "", archived: false }}
          onPick={onMove}
          onDone={onDone}
          sheet={sheet}
          testPrefix="move-project"
        />
      ) : (
        <PickerRow sheet={sheet} label="Move to no department" onSelect={() => { onMove(null); onDone() }} testId="move-project-none" />
      )}
      <PickerRow sheet={sheet} label={<span className="text-[var(--text-tertiary)]">Back</span>} onSelect={onBack} testId="department-move-back" />
      {title && projects.length === 0 && <PickerNote>{title} has no projects.</PickerNote>}
    </div>
  )
}
