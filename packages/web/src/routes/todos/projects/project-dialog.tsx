import { useState, type FormEvent } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DIALOG_ACTION_CLASS, DIALOG_CANCEL_CLASS } from "@/components/ui/dialog-actions"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useDepartments } from "@/hooks/use-departments"
import { useProjectList } from "@/hooks/use-projects"
import { ApiError } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import { projectApi, type ProjectWire } from "@/lib/project-api"
import { useManageableDepartments } from "./project-access"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/* Making a project, and renaming, describing, archiving and un-archiving one. It lives in its own module so the board's
 * chunk loads it only once somebody picks the action. */

const NAME_MAX = 80
const DESCRIPTION_MAX = 2000
const LABEL = "text-[length:var(--text-footnote)] font-semibold text-[var(--text-primary)]"
const HINT = "text-[length:var(--text-caption1)] text-[var(--text-secondary)]"
const NOTICE = "rounded-[var(--radius-md)] p-[10px_13px] text-[length:var(--text-footnote)]"
const DIALOG_CLASS = "max-h-[calc(100dvh-24px)] max-w-[460px] overflow-y-auto border-0"

/** Every screen that names a project reads it again: the lists, the Todos' rows and the department counts. */
function useRefresh() {
  const qc = useQueryClient()
  return () => Promise.all(["projects", "work-items", "work-item", "departments"].map((key) => qc.invalidateQueries({ queryKey: [key] })))
}

/** As the gateway compares names: one per department, whatever its case. */
const nameKey = (name: string) => name.trim().normalize("NFKC").toLowerCase()

/** Another project of the department with this name, archived ones included: the name stays theirs. */
const isTaken = (projects: ProjectWire[], department: string, name: string, except?: string) =>
  projects.some((other) => other.department === department && other.id !== except && nameKey(other.name) === nameKey(name))

function Failure({ error }: { error: unknown }) {
  return (
    <Banner level="error">
      {error instanceof ApiError ? error.message : "The project could not be saved."}
    </Banner>
  )
}

function Actions({ label, disabled, onCancel }: { label: string; disabled: boolean; onCancel: () => void }) {
  return (
    <div className="flex justify-end gap-2">
      <button type="button" onClick={onCancel} className={`${DIALOG_CANCEL_CLASS} max-md:h-11`}>Cancel</button>
      <button type="submit" disabled={disabled} data-testid="project-submit" className={`${DIALOG_ACTION_CLASS} max-md:h-11`}>{label}</button>
    </div>
  )
}

interface FieldsProps {
  name: string
  onName: (name: string) => void
  description: string
  onDescription: (description: string) => void
  taken: boolean
  departmentName: string | null
}

function Fields({ name, onName, description, onDescription, taken, departmentName }: FieldsProps) {
  return (
    <>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Name</span>
        <Input autoFocus aria-label="Name" value={name} onChange={(event) => onName(event.target.value)} maxLength={NAME_MAX} className="max-md:h-11" aria-invalid={taken || undefined} />
        <span className={`flex justify-between gap-3 ${HINT}`}>
          {taken
              ? <InlineMessage level="error" size="caption" as="span" data-testid="project-name-hint">{departmentName && `${departmentName} already has a project with this name.`}</InlineMessage>
              : <span data-testid="project-name-hint">{departmentName && `Unique among ${departmentName}'s projects.`}</span>}
          <span className="flex-none tabular-nums">{name.length} / {NAME_MAX}</span>
        </span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>Description <span className="font-normal text-[var(--text-secondary)]">Optional</span></span>
        <Textarea aria-label="Description (optional)" value={description} onChange={(event) => onDescription(event.target.value)} maxLength={DESCRIPTION_MAX} rows={3} />
        <span className={HINT}>An agent started on one of its Todos is told this.</span>
      </label>
    </>
  )
}

function DepartmentField({ value, manageable, rows, onChange, locked }: {
  /** The department is given: the form was opened from a Todo, which only a project there can take. */
  locked: boolean | undefined
  value: string | null
  manageable: DepartmentRowWire[]
  rows: DepartmentRowWire[] | undefined
  onChange: (slug: string) => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className={LABEL} aria-hidden>Department</span>
      <Select value={value ?? ""} onValueChange={onChange} disabled={locked || manageable.length === 0}>
        <SelectTrigger aria-label="Department" data-testid="project-department" className="max-md:min-h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {manageable.map((row) => <SelectItem key={row.slug} value={row.slug}>{departmentNameIn(rows, row.slug)}</SelectItem>)}
        </SelectContent>
      </Select>
      <span className={HINT}>{locked ? "The Todo's department." : "Only departments you manage are listed."} A project stays in its department.</span>
    </div>
  )
}

/** Where the new project goes: what was picked, else what the form was opened for, else the first managed. */
const intoOf = (manageable: DepartmentRowWire[], ...wanted: (string | null | undefined)[]): string | null =>
  [...wanted, manageable[0]?.slug].find((slug) => manageable.some((row) => row.slug === slug)) ?? null

/** What the form sends: trimmed, and no description where none was typed. */
const newProject = (name: string, description: string) => ({ name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}) })

export function NewProjectDialog({ department, locked, onClose, onMade }: {
  /** Preselected, where the reader manages it. */
  department?: string | null
  /** The project can go in no other department than `department`. */
  locked?: boolean
  onClose: () => void
  onMade?: (project: ProjectWire) => void
}) {
  const refresh = useRefresh()
  const managed = useManageableDepartments()
  const manageable = locked ? managed.filter((row) => row.slug === department) : managed
  const rows = useDepartments().data
  const projects = useProjectList()
  const [picked, setPicked] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const into = intoOf(manageable, picked, department)
  const make = useMutation({
    mutationFn: () => projectApi.create(into!, newProject(name, description)),
    onSuccess: async (project) => {
      await refresh()
      onMade?.(project)
      onClose()
    },
  })
  // While it is being made, the list read again has this very project in it.
  const taken = !make.isPending && into !== null && isTaken(projects, into, name)
  const unable = !into || !name.trim() || taken || make.isPending

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className={DIALOG_CLASS} overlayClassName="bg-[var(--scrim)]">
        <DialogTitle>New project</DialogTitle>
        <DialogDescription>A project groups Todos inside one department. Everyone who can see the department can see it.</DialogDescription>
        <form
          className="mt-2 flex flex-col gap-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            if (!unable) make.mutate()
          }}
        >
          <Fields name={name} onName={setName} description={description} onDescription={setDescription} taken={taken} departmentName={into && departmentNameIn(rows, into)} />
          <DepartmentField value={into} manageable={manageable} rows={rows} onChange={setPicked} locked={locked} />
          {make.error != null && <Failure error={make.error} />}
          <Actions label={make.isPending ? "Creating…" : "Create project"} disabled={unable} onCancel={onClose} />
        </form>
      </DialogContent>
    </Dialog>
  )
}

export type ProjectStage = "edit" | "archive" | "unarchive"

function EditProject({ project, onClose }: { project: ProjectWire; onClose: () => void }) {
  const refresh = useRefresh()
  const rows = useDepartments().data
  const projects = useProjectList()
  const [name, setName] = useState(project.name)
  const [description, setDescription] = useState(project.description ?? "")
  const taken = isTaken(projects, project.department, name, project.id)
  const save = useMutation({
    mutationFn: () => projectApi.update(project.id, { name: name.trim(), description: description.trim() || null }),
    onSuccess: async () => {
      await refresh()
      onClose()
    },
  })
  const unable = !name.trim() || taken || save.isPending

  return (
    <DialogContent className={DIALOG_CLASS} overlayClassName="bg-[var(--scrim)]">
      <DialogTitle>Edit project</DialogTitle>
      <DialogDescription>Links to the project keep working when it is renamed.</DialogDescription>
      <form
        className="mt-2 flex flex-col gap-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          if (!unable) save.mutate()
        }}
      >
        <Fields name={name} onName={setName} description={description} onDescription={setDescription} taken={taken} departmentName={departmentNameIn(rows, project.department)} />
        {save.error != null && <Failure error={save.error} />}
        <Actions label={save.isPending ? "Saving…" : "Save"} disabled={unable} onCancel={onClose} />
      </form>
    </DialogContent>
  )
}

/** How many open Todos the gateway said are in it, when that is why it asked again. */
const openTodosOf = (error: unknown): number | null =>
  error instanceof ApiError && error.code === "project_has_open_todos" ? error.openTodos ?? 0 : null

function ArchiveProject({ project, archiving, onClose }: { project: ProjectWire; archiving: boolean; onClose: () => void }) {
  const refresh = useRefresh()
  // Held, not read off the latest error: an "Archive anyway" that fails for another reason must stay confirmed.
  const [open, setOpen] = useState<number | null>(null)
  const change = useMutation({
    mutationFn: () => (archiving ? projectApi.archive(project.id, open !== null) : projectApi.unarchive(project.id)),
    onSuccess: async () => {
      await refresh()
      onClose()
    },
    onError: (error) => setOpen((held) => openTodosOf(error) ?? held),
  })
  const failure = change.error != null && openTodosOf(change.error) === null ? change.error : null
  const label = !archiving ? "Un-archive" : open === null ? "Archive" : "Archive anyway"

  return (
    <DialogContent className="max-w-[400px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false}>
      <DialogTitle>{archiving ? "Archive" : "Un-archive"} {project.name}?</DialogTitle>
      <DialogDescription>
        {archiving
          ? "It leaves the pickers and no new Todo can be filed in it. The Todos in it stay there and keep working. You can un-archive it at any time."
          : "It comes back to the pickers and takes new Todos again."}
      </DialogDescription>
      <form
        className="mt-3 flex flex-col gap-3"
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          if (!change.isPending) change.mutate()
        }}
      >
        {open !== null && (
          <div role="alert" data-testid="project-archive-confirm" className={`${NOTICE} text-[var(--text-primary)]`} style={{ background: "color-mix(in srgb, var(--system-orange) 14%, transparent)" }}>
            It still has {open} open {open === 1 ? "Todo" : "Todos"}.
          </div>
        )}
        {failure != null && <Failure error={failure} />}
        <Actions label={label} disabled={change.isPending} onCancel={onClose} />
      </form>
    </DialogContent>
  )
}

export function ProjectDialog({ project, stage, onClose }: { project: ProjectWire; stage: ProjectStage; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      {stage === "edit"
        ? <EditProject project={project} onClose={onClose} />
        : <ArchiveProject project={project} archiving={stage === "archive"} onClose={onClose} />}
    </Dialog>
  )
}
