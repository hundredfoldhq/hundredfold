import { useCallback, useMemo, useRef, useState } from "react"
import {
  Building2,
  CalendarDays,
  Flag,
  Folder,
  GitBranch,
  Tags,
  UserRound,
} from "@/components/ui/icon"
import {
  api,
  type Employee,
} from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentNameIn } from "@/lib/department-name"
import { operatorSafeTodoError, priorityLabel } from "@/lib/todos"
import { detectShortcutPlatform } from "@/lib/shortcut-platform"
import { createMoreHint, isCreateChord } from "./new-todo-keys"
import { createDetail } from "./new-todo-preview"
import { DatePickerContent } from "./pickers/date-picker-content"
import { formatDateValue, instantOf, wireDate, type TodoDateValue } from "@/lib/todo-dates"
import { useTimeZone } from "@/hooks/use-time-zone"
import { PropertyChip, useIsCreateMobile } from "./new-todo-chips"
import { AssignOnCreateError, assignOnCreate } from "./new-todo-assign"
import { useOperatorSelf } from "@/hooks/use-operator-self"
import { MemberName } from "./attribution"
import { OPERATOR_ASSIGNEE } from "./util"
import { useTodoById } from "./use-todos"
import { isTodoId } from "@/lib/todo-id"
import { TodoDialog } from "./todo-dialog"
import {
  AssigneePickerContent,
  DepartmentPickerContent,
  PriorityPickerContent,
} from "./pickers/picker-contents"
import { LabelsPickerContent } from "./pickers/labels-picker-content"
import { useDraftLabels } from "./use-draft-labels"
import { PersonPickerContent } from "./pickers/person-picker-content"
import { PickerPopover, PickerSheet } from "./pickers/picker-shell"
import { SprintPickerContent } from "./pickers/sprint-picker-content"
import { useSprints } from "./sprints/use-sprints"
import { creatableDepartment, offeredDepartments } from "./pickers/department-filters"
import { ProjectPickerContent } from "./pickers/project-picker-content"
import { useDraftProject } from "./projects/use-draft-project"
import { InlineMessage } from "@/components/ui/inline-message"

type CreatePicker = "assignee" | "person" | "department" | "project" | "priority" | "due" | "labels" | "sprint"

/** Whether the draft is for a personal board, whose Todos are never given to an agent: its parent's board, or the one chosen. */
function useForPersonalBoard(parentId: string, department: string | null, departments: DepartmentRowWire[] | undefined): boolean {
  const parent = useTodoById(isTodoId(parentId) ? parentId : null)
  if (parentId) return parent.data?.workItem.personalBoard === true
  return departments?.find((row) => row.slug === department)?.personal === true
}

export function NewTodoDialog({
  onClose,
  onCreated,
  onTodoMade,
  defaults,
}: {
  onClose: () => void
  onCreated: () => void
  /** Told the id of each Todo as it is made (and its agent and person are set, or have failed to be), before the dialog closes. */
  onTodoMade?: (todoId: string) => void
  defaults?: {
    /** Seeds the title, so a create started from the palette keeps its words. */
    title?: string
    department?: string
    /** A project's ref: the Todo starts in it, as one made on that project's board does. */
    project?: string
    /** Files the Todo under this one: a sub-board's "+ New". The sub-Todo takes its department from its parent, so none is seeded. */
    parentId?: string
    askAssignee?: boolean
    employees?: Employee[]
    departments?: DepartmentRowWire[]
  }
}) {
  const titleRef = useRef<HTMLInputElement>(null)
  const platform = useMemo(() => detectShortcutPlatform(), [])
  const mobile = useIsCreateMobile()
  const [title, setTitle] = useState(defaults?.title ?? "")
  const [body, setBody] = useState("")
  const seededParent = defaults?.parentId ?? ""
  const [parentId, setParentId] = useState(seededParent)
  // A seeded parent is a sub-board's "+ New": the new Todo lives under it, so its board is the parent's and the
  // department is not a choice. Clearing the parent returns it to a board-level create, chip and all.
  const underSeededParent = seededParent !== "" && parentId.trim() !== ""
  const seededDepartment = seededParent ? null : creatableDepartment(defaults?.departments ?? [], defaults?.department)
  const [department, setDepartment] = useState<string | null>(seededDepartment)
  const [chosenAgent, setAssignee] = useState<string | null>(null)
  const project = useDraftProject(department, parentId.trim() !== "", defaults?.project ?? null)
  const { place, changed: projectChanged, reset: resetProject } = project
  const personal = useForPersonalBoard(parentId.trim(), department, defaults?.departments)
  const assignee = personal ? null : chosenAgent
  const [person, setPerson] = useState<string | null>(null)
  // On a personal board the person is its owner, the operator here, whatever the form says: it is shown, never chosen or sent.
  const operatorSelf = useOperatorSelf(personal || person === OPERATOR_ASSIGNEE)
  const [priority, setPriority] = useState(0)
  const [due, setDue] = useState<TodoDateValue | null>(null)
  const zone = useTimeZone()
  const { ids: labelIds, commit: commitLabel, track: trackLabel, settled: settledLabels, clear: clearLabels } = useDraftLabels()
  // The sprint choice: undefined is untouched (the active sprint, pre-selected), null is "No sprint", a string is a sprint id.
  const [sprintChoice, setSprintChoice] = useState<string | null | undefined>(undefined)
  const [picker, setPicker] = useState<CreatePicker | null>(null)
  const [showParent, setShowParent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  // The exit plays before the board is told, so which ending it was has to survive the animation.
  const [leaving, setLeaving] = useState<"closed" | "created" | null>(null)

  // A sub-Todo follows its top-level Todo's sprint and takes none of its own, so under a parent there is no sprint choice.
  const hasParent = parentId.trim() !== ""
  const sprintList = useSprints(!hasParent)
  const sprints = sprintList.data
  const activeSprint = sprints?.find((sprint) => sprint.status === "active")
  const sprintId = sprintChoice === undefined ? activeSprint?.id ?? null : sprintChoice
  const sprintName = sprintId === null ? null : sprints?.find((sprint) => sprint.id === sprintId)?.name ?? null

  const selectedLabels = useMemo(
    () => labelIds.map((id) => ({ id, name: id, color: null, department: null, createdAt: "" })),
    [labelIds],
  )
  const employee = defaults?.employees?.find((candidate) => candidate.name === assignee)
  const detail = useMemo(() => createDetail({
    title,
    department,
    assignee,
    humanAssignee: person,
    priority,
    dueAt: due ? instantOf(due, zone) : null,
    dueDateOnly: due?.time === null,
    labels: selectedLabels,
  }), [title, department, assignee, person, priority, due, zone, selectedLabels])
  const dirty = Boolean(
    title.trim() || body.trim() || parentId.trim() !== seededParent || assignee || person
    || priority || due || labelIds.length || department !== seededDepartment || projectChanged || sprintChoice !== undefined,
  )

  const reset = useCallback(() => {
    setTitle("")
    setBody("")
    setParentId(seededParent)
    setDepartment(seededDepartment)
    resetProject()
    setAssignee(null)
    setPerson(null)
    setPriority(0)
    setDue(null)
    clearLabels()
    setSprintChoice(undefined)
    setPicker(null)
    setShowParent(false)
    setError(null)
  }, [clearLabels, resetProject, seededDepartment, seededParent])

  /** A board member is a person only on a board they can reach, so moving the draft to another board lets them go. */
  const commitDepartment = useCallback((next: string | null) => {
    setDepartment(next)
    if (next !== department) setPerson((current) => (current === OPERATOR_ASSIGNEE ? current : null))
  }, [department])

  const create = useCallback(async (keepOpen: boolean) => {
    const nextTitle = title.trim()
    if (!nextTitle || busy) return
    if (defaults?.askAssignee && !assignee && !person && !personal) {
      setError("Pick who this is assigned to")
      setPicker(personal ? "person" : "assignee")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const labels = await settledLabels()
      if (!labels) {
        setBusy(false)
        setError("A label couldn't be created, so the Todo wasn't either. Try again, with or without it.")
        return
      }
      const created = await api.createWorkItem({
        title: nextTitle,
        ...(body.trim() ? { body: body.trim() } : {}),
        ...(parentId.trim() ? { parentId: parentId.trim() } : {}),
        ...(place ? { department: place } : {}),
        ...(priority ? { priority } : {}),
        ...(due ? { dueAt: wireDate(due) } : {}),
        ...(labels.length ? { labels } : {}),
        // What the chip shows is what is sent, so a cleared sprint (null) is told apart from one left alone.
        // With no active sprint and nothing chosen there is nothing to say, and the gateway applies its default.
        ...(hasParent ? {} : sprintChoice !== undefined || sprintId !== null ? { sprint: sprintId } : {}),
      })
      try {
        // Naming the operator here would make the Todo wait on them: the gateway sets the board's owner as the person itself.
        await assignOnCreate(created.workItem, { assignee, person: personal ? null : person })
      } catch (caught) {
        // The Todo exists: clear the form so another click cannot create it again, and say which slot is still unset.
        onTodoMade?.(created.workItem.id)
        reset()
        setBusy(false)
        setError(`Created ${created.workItem.id}, but couldn't set the ${caught instanceof AssignOnCreateError ? caught.slots.join(" and ") : "agent or person"}. Set it on the Todo.`)
        return
      }
      onTodoMade?.(created.workItem.id)
      if (keepOpen) {
        reset()
        setBusy(false)
        requestAnimationFrame(() => titleRef.current?.focus())
      } else {
        setLeaving("created")
      }
    } catch (caught) {
      setBusy(false)
      setError(operatorSafeTodoError(caught, "Failed to create"))
    }
  }, [assignee, person, body, busy, place, due, settledLabels, parentId, priority, reset, title, defaults?.askAssignee, hasParent, personal, sprintChoice, sprintId, onTodoMade])

  const closePicker = () => setPicker(null)
  const togglePicker = (next: CreatePicker) => setPicker((current) => current === next ? null : next)
  const pickerTitle: Record<CreatePicker, string> = {
    assignee: "Agent",
    person: "Person",
    department: "Department",
    project: "Project",
    priority: "Priority",
    due: "Due date",
    labels: "Labels",
    sprint: "Sprint",
  }
  const pickerContent = (kind: CreatePicker, sheet: boolean) => {
    const common = { detail, sheet, onDone: closePicker }
    switch (kind) {
      case "assignee":
        return <AssigneePickerContent {...common} employees={defaults?.employees ?? []} commit={setAssignee} />
      case "person":
        return <PersonPickerContent {...common} commit={setPerson} board={department} />
      case "department":
        return <DepartmentPickerContent {...common} departments={offeredDepartments(defaults?.departments ?? [], department)} commit={commitDepartment} />
      case "project":
        return <ProjectPickerContent projects={project.offered} current={project.chosen} onPick={project.choose} onDone={closePicker} sheet={sheet} />
      case "priority":
        return <PriorityPickerContent {...common} commit={setPriority} />
      case "due":
        return <DatePickerContent {...common} commit={setDue} />
      case "labels":
        return <LabelsPickerContent {...common} commit={commitLabel} onCreating={trackLabel} />
      case "sprint":
        return <SprintPickerContent sprints={sprints ?? []} selectedId={sprintId} commit={setSprintChoice} sheet={sheet} onDone={closePicker} />
    }
  }
  const desktopPicker = (kind: CreatePicker, currentIndex = 0) =>
    picker === kind && !mobile ? (
      <PickerPopover label={pickerTitle[kind]} onClose={closePicker} currentIndex={currentIndex} {...(kind === "labels" ? { role: "dialog", autoFocusFirst: false } : {})} testId={`todo-new-${kind}-picker`}>
        {pickerContent(kind, false)}
      </PickerPopover>
    ) : null

  return (
    <TodoDialog
      label="New todo"
      open={leaving === null}
      onRequestClose={() => { if (busy) return; if (dirty) setConfirmDiscard(true); else setLeaving("closed") }}
      onClosed={leaving === "created" ? onCreated : onClose}
      className="inset-x-3 bottom-3 max-h-[calc(100dvh-24px)] overflow-y-auto rounded-[var(--radius-xl)] px-5 py-5 pb-[max(20px,env(safe-area-inset-bottom))] sm:left-1/2 sm:top-1/2 sm:bottom-auto sm:w-[min(620px,calc(100vw-32px))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:px-7 sm:py-6"
    >
      <div
        onKeyDown={(event) => {
          if (!isCreateChord(event.nativeEvent, platform)) return
          event.preventDefault()
          void create(event.shiftKey)
        }}
      >
        <div className="text-[11px] font-semibold uppercase tracking-[0.11em] text-[var(--text-quaternary)]">
          Todos <span className="px-1 opacity-50">/</span> New
        </div>
        <input
          ref={titleRef}
          autoFocus
          aria-label="Todo title"
          data-testid="todo-new-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="What needs to happen?"
          className="mt-3 w-full bg-transparent max-md:mt-1 max-md:h-11 text-[28px] font-semibold leading-tight tracking-[-0.025em] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] sm:text-[32px]"
        />
        <textarea
          aria-label="Description"
          data-testid="todo-new-description"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Add context, constraints, or links…"
          rows={3}
          className="mt-3 max-md:mt-0 min-h-[78px] w-full resize-y bg-transparent text-[14px] leading-6 text-[var(--text-secondary)] outline-none placeholder:text-[var(--text-quaternary)]"
        />

        <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--separator)] pt-4">
          {defaults?.askAssignee && (
            <select
              aria-hidden="true"
              tabIndex={-1}
              data-testid="todo-new-assignee"
              value={assignee ?? ""}
              onChange={(event) => setAssignee(event.target.value || null)}
              className="sr-only"
            >
              <option value="">Assign to…</option>
              {(defaults.employees ?? []).map((candidate) => (
                <option key={candidate.name} value={candidate.name}>{candidate.displayName}</option>
              ))}
            </select>
          )}
          {!personal && <PropertyChip
            icon={<UserRound size={13} aria-hidden />}
            label={employee?.displayName ?? (defaults?.askAssignee && !person ? "Agent required" : "Agent")}
            testId="todo-new-assignee-chip"
            active={picker === "assignee"}
            onClick={() => togglePicker("assignee")}
          >
            {desktopPicker("assignee")}
          </PropertyChip>}
          <PropertyChip
            icon={<UserRound size={13} aria-hidden />}
            label={personal ? operatorSelf.label : person ? (person === OPERATOR_ASSIGNEE ? operatorSelf.label : <MemberName identity={person} />) : "Person"}
            testId="todo-new-person-chip"
            active={picker === "person"}
            readOnly={personal}
            onClick={() => togglePicker("person")}
          >
            {!personal && desktopPicker("person")}
          </PropertyChip>
          {!underSeededParent && <PropertyChip
            icon={<Building2 size={13} aria-hidden />}
            label={department ? departmentNameIn(defaults?.departments, department) : "Department"}
            testId="todo-new-department-chip"
            active={picker === "department"}
            onClick={() => togglePicker("department")}
          >
            {desktopPicker("department", Math.max(0, offeredDepartments(defaults?.departments ?? [], department).findIndex((item) => item.slug === department)))}
          </PropertyChip>}
          {project.offered.length > 0 && <PropertyChip
            icon={<Folder size={13} aria-hidden />}
            label={project.chosen?.name ?? "Project"}
            testId="todo-new-project-chip"
            active={picker === "project"}
            onClick={() => togglePicker("project")}
          >
            {desktopPicker("project", project.offered.findIndex((row) => row.ref === project.chosen?.ref) + 1)}
          </PropertyChip>}
          <PropertyChip
            icon={<Flag size={13} aria-hidden />}
            label={priority ? priorityLabel(priority) : "Priority"}
            testId="todo-new-priority-chip"
            active={picker === "priority"}
            onClick={() => togglePicker("priority")}
          >
            {desktopPicker("priority", Math.max(0, 3 - priority))}
          </PropertyChip>
          <PropertyChip
            icon={<CalendarDays size={13} aria-hidden />}
            label={due ? formatDateValue(due, zone) : "Due"}
            testId="todo-new-due-chip"
            active={picker === "due"}
            onClick={() => togglePicker("due")}
          >
            {desktopPicker("due")}
          </PropertyChip>
          <PropertyChip
            icon={<Tags size={13} aria-hidden />}
            label={labelIds.length ? `${labelIds.length} label${labelIds.length === 1 ? "" : "s"}` : "Labels"}
            testId="todo-new-labels-chip"
            active={picker === "labels"}
            onClick={() => togglePicker("labels")}
          >
            {desktopPicker("labels")}
          </PropertyChip>
          {!hasParent && <PropertyChip
            icon={<Flag size={13} aria-hidden />}
            label={sprintName ?? (sprintChoice === undefined && !sprintList.isSuccess ? "Sprint" : "No sprint")}
            testId="todo-new-sprint-chip"
            active={picker === "sprint"}
            onClick={() => togglePicker("sprint")}
          >
            {desktopPicker("sprint", Math.max(0, (sprints ?? []).filter((sprint) => sprint.status !== "closed").findIndex((sprint) => sprint.id === sprintId)))}
          </PropertyChip>}
          <PropertyChip
            icon={<GitBranch size={13} aria-hidden />}
            label={parentId || "Parent"}
            testId="todo-new-parent-chip"
            active={showParent}
            onClick={() => setShowParent((shown) => !shown)}
          />
        </div>

        {showParent && (
          <div className="mt-4 rounded-[var(--radius-lg)] bg-[var(--fill-quaternary)] p-3">
            <label className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-quaternary)]">
              Parent Todo
              <input
                autoFocus
                data-testid="todo-new-parent"
                value={parentId}
                onChange={(event) => setParentId(event.target.value)}
                placeholder="e.g. OPS-2"
                className="apple-input mt-1.5 min-h-10 w-full normal-case tracking-normal"
              />
            </label>
          </div>
        )}

        {error && <InlineMessage level="error" size="caption" as="div" className="mt-3">{error}</InlineMessage>}
        {confirmDiscard && (
          <div className="mt-3 rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] p-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            <p>Discard this Todo draft?</p>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => setLeaving("closed")} className="min-h-11 rounded-full px-3 font-semibold text-[var(--system-red)]">Discard</button>
              <button type="button" onClick={() => setConfirmDiscard(false)} className="min-h-11 rounded-full px-3 text-[var(--text-secondary)]">Keep editing</button>
            </div>
          </div>
        )}
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-[var(--separator)] pt-4">
          <button
            type="button"
            data-testid="todo-new-create-more"
            disabled={!title.trim() || busy}
            onClick={() => void create(true)}
            className="focus-outline min-h-11 rounded-full px-3 text-[12px] font-semibold text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)] disabled:opacity-40"
          >
            Create more <span className="ml-1 font-normal opacity-60" data-testid="todo-new-create-more-hint">{createMoreHint(platform)}</span>
          </button>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => { if (dirty) setConfirmDiscard(true); else setLeaving("closed") }}
            className="focus-outline min-h-11 rounded-full px-4 text-[length:var(--text-subheadline)] font-medium text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="todo-new-create"
            disabled={!title.trim() || busy}
            onClick={() => void create(false)}
            className="focus-outline min-h-11 rounded-full bg-[var(--accent)] px-5 text-[length:var(--text-subheadline)] font-semibold text-[var(--accent-contrast)] outline-none transition-transform hover:scale-[0.98] disabled:opacity-40" // hundredfold-shell: ok dialog submit, not page chrome
          >
            {busy ? "Creating…" : "Create todo"}
          </button>
        </div>
      </div>

      {picker && mobile && (
        <PickerSheet title={pickerTitle[picker]} onClose={closePicker} testId={`todo-new-${picker}-sheet`}>
          {pickerContent(picker, true)}
        </PickerSheet>
      )}
    </TodoDialog>
  )
}
