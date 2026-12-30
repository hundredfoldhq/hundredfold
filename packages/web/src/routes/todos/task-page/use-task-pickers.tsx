import { useCallback, useState, type RefObject } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { selectionFeedback } from "@/platform"
import {
  api,
  ApiError,
  isPositiveTodoVersion,
  type DepartmentSummaryWire,
  type Employee,
  type WorkItemDetailWire,
  type WorkItemEditPatch,
  type WorkItemLabelWire,
  type WorkItemStatusWire,
} from "@/lib/api"
import { TODO_WRITE_KEY } from "@/lib/query-keys"
import { operatorSafeTodoError } from "@/lib/todos"
import { departmentNameIn } from "@/lib/department-name"
import { deadlineLimit, shownDate, wireDate, type DatedTodo, type TodoDateField, type TodoDateValue } from "@/lib/todo-dates"
import { useTimeZone } from "@/hooks/use-time-zone"
import type { CloseGateCounts } from "@/lib/legal-targets"
import { runConfirmingCascade } from "@/lib/cascade-close-confirm"
import { invalidateTodoCaches } from "../todo-edit-request"
import { useQueuedDispatchLater, useQueuedTodoEdit } from "./todo-write-queue"
import { useSetWorkItemStatus } from "../use-todos"
import type { MemberCreator } from "@/hooks/use-member-creator-keeps"
import { PickerPopover, PickerSheet } from "../pickers/picker-shell"
import { requestComposerFocus } from "./composer-focus"
import {
  AssigneePickerContent,
  PriorityPickerContent,
} from "../pickers/picker-contents"
import { LabelsPickerContent, type CommitLabel } from "../pickers/labels-picker-content"
import { DatePickerContent } from "../pickers/date-picker-content"
import { StatusPickerContent } from "../pickers/status-picker-content"
import { DateTimePicker } from "../pickers/date-time-picker"
import { atIn, formatWhen } from "@/lib/schedule-time"
import { PersonPickerContent } from "../pickers/person-picker-content"
import { DepartmentMovePicker } from "../pickers/department-move"
import { ProjectPickerContent } from "../pickers/project-picker-content"
import { useProjectList } from "@/hooks/use-projects"
import type { ProjectWire } from "@/lib/project-api"
import { noProjectRef } from "@/lib/project-ref"
import { offeredProjects, useManageableDepartments } from "../projects/project-access"
import { offeredDepartments } from "../pickers/department-filters"
import { agentOf } from "../assignee-circles"
import { personLane } from "./person-route"
import { OPERATOR_ASSIGNEE } from "../util"
import { raiseNotice } from "@/lib/notices"

/* Todos v2 slice 6 — the task page's picker wiring: ONE picker open at a time,
 * one content component per property rendered in the popover shell (desktop —
 * superimposing its rail row, polish law 1) or the bottom-sheet shell (mobile
 * chips, law 4). Commits are optimistic; a server refusal snaps the value back
 * (cache invalidation) and says the gateway's words in a notice. */

export type PickerKey = "status" | "priority" | "assignee" | "person" | "labels" | "start" | "due" | "department" | "project" | "dispatchLater"

const PICKER_TITLE: Record<PickerKey, string> = {
  status: "Status",
  priority: "Priority",
  assignee: "Agent",
  person: "Person",
  labels: "Labels",
  start: "Start date",
  due: "Due date",
  department: "Department",
  project: "Project",
  dispatchLater: "Dispatch later",
}

/** The pickers that hold more than option rows: a month, a time field, a search box with a color choice. */
const DIALOG_PICKERS = new Set<PickerKey>(["start", "due", "dispatchLater", "labels"])

const PRIORITY_ORDER = [3, 2, 1, 0]

/** The armed dispatch time, which only a backlog Todo has (the gateway disarms it on any other move). */
const armedAt = (detail: WorkItemDetailWire): string | null =>
  detail.workItem.status === "backlog" ? detail.scheduledDispatch?.at ?? null : null

/** What the dispatch picker opens on: the armed time, or the start of an armed whole day as the reader's clock has it. */
function dispatchPickerValue({ scheduledDispatch, workItem }: WorkItemDetailWire, zone: string): string | null {
  if (!scheduledDispatch) return null
  return workItem.startAt && workItem.startDateOnly ? atIn(workItem.startAt.slice(0, 10), "00:00", zone).toISOString() : scheduledDispatch.at
}

/** The picker's name: an armed Todo's Start date row is its dispatch time. */
const pickerTitle = (key: PickerKey, detail: WorkItemDetailWire | undefined): string =>
  key === "start" && detail && armedAt(detail) ? PICKER_TITLE.dispatchLater : PICKER_TITLE[key]

/** What the page draws of a write before the gateway has answered it. */
type ShownEdit = DatedTodo & Partial<Pick<WorkItemDetailWire["workItem"], "department" | "project">>

const projectOfRow = ({ id, ref, name, archived }: ProjectWire) => ({ id, ref, name, archived })

interface LabelChange {
  todoId: string
  label: WorkItemLabelWire
  on: boolean
}

/** A Todo's labels with one put on or taken off, by name as the gateway lists them. */
function withLabel(labels: WorkItemLabelWire[], label: WorkItemLabelWire, on: boolean): WorkItemLabelWire[] {
  const others = labels.filter((entry) => entry.id !== label.id)
  return on ? [...others, label].sort((a, b) => a.name.localeCompare(b.name)) : others
}

export function useTaskPickers({
  detail,
  employees,
  departments,
  openChildren,
  openDescendants,
  memberCreator = null,
  memberMode = false,
  board = null,
  mobile,
  root,
  subTodos = 0,
  onNewProject,
}: {
  detail: WorkItemDetailWire | undefined
  employees: Employee[]
  departments: DepartmentSummaryWire[]
  /** The board member (`user:<id>`) who created this Todo's root, when it was one: assigning or moving it tells the operator what that does to their access. */
  memberCreator?: MemberCreator | null
  /** A board member's session: the person is named through the member route, not the operator's pen. */
  memberMode?: boolean
  /** The Todo's root board: the people a person picker offers have access to it. */
  board?: string | null
  mobile: boolean
  /** This view's own subtree: two Todos can be open side by side, each with its own rail. */
  root: RefObject<HTMLElement | null>
  /** Sub-Todos at any level, which the Project picker says go with this Todo. */
  subTodos?: number
  /** Opens the New project form for a department; the Todo is filed in what it makes. */
  onNewProject?: (department: string) => void
} & CloseGateCounts) {
  const qc = useQueryClient()
  const [openPicker, setOpenPicker] = useState<PickerKey | null>(null)
  const id = detail?.workItem.id

  const close = useCallback(() => setOpenPicker((current) => {
    // Esc/commit returns focus to the anchor row (§7.3 keyboard contract). A picker with a second way in
    // (Dispatch later is opened by Change while a dispatch is armed), or whose row is not itself the button (labels),
    // marks that control `data-picker-anchor`.
    if (current) queueMicrotask(() => {
      const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector)
      ;(find(`[data-picker-anchor="${current}"]`) ?? find(`[data-testid="rail-${current}"]`))?.focus()
    })
    return null
  }), [root])

  // ── Commit lanes ──────────────────────────────────────────────────────────

  const setStatus = useSetWorkItemStatus()
  /** The commit, after any confirmation: a cascade close asks first (`runConfirmingCascade`), so
   *  the optimistic row move below waits for the answer. */
  const commitStatus = useCallback(
    (status: WorkItemStatusWire, options?: { cascade?: boolean }) => {
      if (!id) return
      // On the gesture, not in onSuccess: the row already moves optimistically,
      // so a tap that waited for the round trip would trail its own animation.
      selectionFeedback()
      // The blocker is a comment, so the move into Blocked leaves the composer ready for it. A tick
      // on, since closing the picker hands focus back to its row first.
      if (status === "blocked") window.setTimeout(() => requestComposerFocus(id), 0)
      // Optimistic: the row shows the new value immediately; useSetWorkItemStatus
      // invalidates on settle so the server's truth reasserts either way.
      qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) =>
        current ? { ...current, workItem: { ...current.workItem, status } } : current,
      )
      setStatus.mutate(
        { id, status, cascade: options?.cascade },
        {
          // The board's refusal idiom: mapped safe copy where a code exists,
          // otherwise the gateway's own words for a typed API refusal.
          onError: (error) =>
            raiseNotice({ level: "error", title: operatorSafeTodoError(error, error instanceof ApiError ? error.message : "The gateway refused the move") }),
        },
      )
    },
    [id, qc, setStatus],
  )

  const transitionTo = useCallback(
    (status: WorkItemStatusWire, options?: { cascade?: boolean }) => {
      if (!id) return
      runConfirmingCascade(options?.cascade, id, status, () => commitStatus(status, options))
    },
    [id, commitStatus],
  )

  const sendEdit = useQueuedTodoEdit(id, (error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, memberMode && error instanceof ApiError ? error.message : "Couldn't save this Todo") }))

  /** `shown` is what the page draws until the gateway answers, where that differs from what it is sent. */
  const patchField = useCallback(
    (patch: WorkItemEditPatch, shown?: ShownEdit): Promise<boolean> => {
      if (!id || !detail) return Promise.resolve(false)
      const version = detail.workItem.version
      if (!isPositiveTodoVersion(version)) {
        raiseNotice({ level: "error", title: "This Todo is missing an authoritative version — reload before editing." })
        return Promise.resolve(false)
      }
      qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) =>
        current ? { ...current, workItem: { ...current.workItem, ...patch, ...shown } } : current,
      )
      return sendEdit({ todoId: id, patch, version })
    },
    [id, detail, qc, sendEdit],
  )

  const projects = useProjectList()
  const manageable = useManageableDepartments()

  /** A project is said as a ref in `department` (`<department>:-` takes the Todo out of its project). The page shows
   *  the department and the project apart while the write is on its way. */
  const commitProject = useCallback((department: string, project: ProjectWire | null) => {
    void patchField({ department: project?.ref ?? noProjectRef(department) }, { department, project: project && projectOfRow(project) })
  }, [patchField])

  /** A move leaves the Todo's project, and may name one of the destination's in the same request. A sub-Todo keeps its root's. */
  const commitDepartment = useCallback((department: string | null, project: ProjectWire | null) => {
    const followsRoot = !!detail?.workItem.parentId
    void patchField(
      { department: project?.ref ?? department },
      { department, ...(followsRoot ? {} : { project: project && projectOfRow(project) }) },
    )
  }, [patchField, detail])

  const zone = useTimeZone()
  const commitDate = useCallback((field: TodoDateField, value: TodoDateValue | null) => {
    void patchField({ [field]: value && wireDate(value) }, shownDate(field, value, zone))
  }, [patchField, zone])

  /** Granting ownership is the assign lane's alone — roster check, status unchanged,
   *  live notify; the pen is the one lane that can clear it. Peek ships the same split. */
  const commitAssignee = useCallback((assignee: string | null) => {
    if (!id || assignee === null) return patchField({ assignee })
    qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) => (current ? { ...current, workItem: { ...current.workItem, assignee, ...(assignee === OPERATOR_ASSIGNEE ? { humanAssignee: current.workItem.humanAssignee ?? OPERATOR_ASSIGNEE } : {}) } } : current))
    api.assignWorkItem(id, assignee)
      .catch((error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, error instanceof ApiError ? error.message : "Couldn't assign this Todo") }))
      .finally(() => void invalidateTodoCaches(qc, id))
  }, [id, qc, patchField])

  /** The person responsible is a label of responsibility: it starts nothing, and a board member names it through their own
   *  route. The operator's choice that leaves what assign-to-the-operator or unassign leaves goes through that route (`personLane`). */
  const commitPerson = useCallback((person: string | null) => {
    if (!id) return
    if (!memberMode) {
      const lane = personLane(detail?.workItem ?? {}, person)
      if (lane === "assign-operator") return commitAssignee(OPERATOR_ASSIGNEE)
      if (lane === "unassign") return commitAssignee(null)
      return patchField({ humanAssignee: person })
    }
    qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) => (current ? { ...current, workItem: { ...current.workItem, humanAssignee: person } } : current))
    api.setWorkItemPerson(id, person)
      .catch((error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, "Couldn't set the person") }))
      .finally(() => void invalidateTodoCaches(qc, id))
  }, [id, memberMode, qc, patchField, commitAssignee, detail])

  const dispatchLater = useQueuedDispatchLater(id)

  /** Dispatch later: the start date and the arm in one write, so the rail and the card show the clock at once. The
   *  gateway's own refusal (a date past the due date, a Todo no longer in the backlog) is announced and the Todo re-read. */
  const commitDispatchLater = useCallback((at: string) => {
    if (!id) return
    qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) =>
      current ? { ...current, scheduledDispatch: { at, by: "operator" }, workItem: { ...current.workItem, startAt: at, startDateOnly: false } } : current)
    dispatchLater({ todoId: id, at })
      .then(() => raiseNotice({ level: "success", title: `Dispatch scheduled for ${formatWhen(at, new Date(), zone)}` }))
      .catch((error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, error instanceof ApiError ? error.message : "Couldn't schedule the dispatch") }))
  }, [id, qc, dispatchLater, zone])

  // Only the label that changed is named, so one an agent puts on meanwhile is not dropped. The scope sends a Todo's
  // changes in the order they were made: a label ticked and unticked ends unticked. A read that began before the last of
  // them landed would take a later tick off the screen, so those in flight are dropped, the live lane waits behind
  // TODO_WRITE_KEY, and only the last write to settle asks again.
  const { mutate: changeLabel } = useMutation({
    mutationKey: [...TODO_WRITE_KEY, "labels", id],
    scope: { id: `todo-labels:${id}` },
    mutationFn: ({ todoId, label, on }: LabelChange) => api.changeWorkItemLabels(todoId, on ? { add: [label.id] } : { remove: [label.id] }),
    onMutate: async ({ todoId, label, on }) => {
      await qc.cancelQueries({ queryKey: ["work-item", todoId], exact: true })
      qc.setQueryData<WorkItemDetailWire>(["work-item", todoId], (current) => current && { ...current, labels: withLabel(current.labels ?? [], label, on) })
    },
    onError: (error) => raiseNotice({ level: "error", title: operatorSafeTodoError(error, "Couldn't update the labels") }),
    onSettled: (_data, _error, { todoId }) => {
      // This write is still counted here, unless the page has gone to another Todo since and taken its key along.
      if (qc.isMutating({ mutationKey: [...TODO_WRITE_KEY, "labels", todoId] }) <= 1) void invalidateTodoCaches(qc, todoId)
    },
  })
  const commitLabel = useCallback<CommitLabel>((label, on) => {
    if (id) changeLabel({ todoId: id, label, on })
  }, [id, changeLabel])

  // ── Shell assembly ────────────────────────────────────────────────────────

  /** One renderer per row, so a new picker adds an entry rather than a branch. The agent goes through the assign lane, the person through its own. */
  const contentFor = useCallback(
    (key: PickerKey, sheet: boolean): React.ReactNode => {
      if (!detail) return null
      const shared = { detail, sheet, onDone: close, ...(memberCreator ? { memberCreator } : {}) }
      // From the Start date row (`clearable`), the picker also clears the date: for an armed Todo that one write disarms it, the
      // same write the rail's Cancel makes.
      const dispatchPicker = (clearable = false) => (
        <DateTimePicker
          value={dispatchPickerValue(detail, zone)}
          onCommit={(at) => {
            if (at) commitDispatchLater(at)
            else if (clearable) void patchField({ startAt: null }).then((saved) => { if (saved) raiseNotice({ level: "success", title: "Scheduled dispatch cancelled" }) })
          }}
          {...(clearable ? { clearLabel: "Clear start date" } : {})}
          onDone={close}
          sheet={sheet}
          testPrefix="dispatch"
          time
          presets
          zone={zone}
          confirmLabel="Dispatch"
          max={deadlineLimit(detail.workItem, zone)}
        />
      )
      const renderers: Record<PickerKey, () => React.ReactNode> = {
        status: () => <StatusPickerContent {...shared} openChildren={openChildren} openDescendants={openDescendants} commit={transitionTo} />,
        priority: () => <PriorityPickerContent {...shared} commit={(priority) => patchField({ priority })} />,
        assignee: () => <AssigneePickerContent {...shared} employees={employees} commit={commitAssignee} />,
        person: () => <PersonPickerContent detail={detail} sheet={sheet} onDone={close} commit={commitPerson} board={board} />,
        labels: () => <LabelsPickerContent {...shared} commit={commitLabel} />,
        // An armed Todo's start date is its dispatch time, so its row opens the dispatch picker, seeded with that time.
        start: () => armedAt(detail) ? dispatchPicker(true) : <DatePickerContent {...shared} field="startAt" commit={(value) => commitDate("startAt", value)} />,
        due: () => <DatePickerContent {...shared} commit={(value) => commitDate("dueAt", value)} />,
        dispatchLater: () => dispatchPicker(),
        department: () => <DepartmentMovePicker {...shared} departments={offeredDepartments(departments, detail.workItem.department)} projects={projects} commit={commitDepartment} />,
        project: () => {
          const { department, project } = detail.workItem
          if (!department) return null
          const mayMake = onNewProject && manageable.some((row) => row.slug === department)
          return (
            <ProjectPickerContent
              projects={offeredProjects(projects, department)}
              current={project ?? null}
              onPick={(next) => commitProject(department, next)}
              onDone={close}
              sheet={sheet}
              subTodos={subTodos}
              departmentName={departmentNameIn(departments, department)}
              {...(mayMake ? { onNewProject: () => onNewProject(department) } : {})}
            />
          )
        },
      }
      return renderers[key]()
    },
    [detail, close, memberCreator, openChildren, openDescendants, transitionTo, patchField, commitDate, commitAssignee, commitPerson, employees, departments, commitLabel, commitDispatchLater, board, zone, projects, manageable, commitProject, commitDepartment, subTodos, onNewProject],
  )

  /** The superimposed row index (law 1): the current value's option row sits
   *  exactly over the anchor. Search/grid-led pickers align their top instead. */
  const currentIndexFor = useCallback(
    (key: PickerKey): number => {
      if (!detail) return 0
      const item = detail.workItem
      if (key === "priority") return Math.max(0, PRIORITY_ORDER.indexOf(item.priority))
      if (key === "project") {
        // "No project" is the first row.
        const index = offeredProjects(projects, item.department).findIndex((row) => row.ref === item.project?.ref)
        return index + 1
      }
      if (key === "department") {
        const offered = offeredDepartments(departments, item.department)
        const index = offered.findIndex((d) => d.slug === item.department)
        return index >= 0 ? index : offered.length // the "No department" row
      }
      return 0
    },
    [detail, departments, projects],
  )

  /** The one-tap clear for the agent and person rows; the other rows have none. `@operator` is not an agent, so the agent
   *  row has nothing to clear when it is all that is there. */
  const clearFor = useCallback((key: PickerKey, current: WorkItemDetailWire): (() => void) | undefined => {
    const assignee = current.workItem.assignee
    if (key === "assignee" && agentOf(assignee)) return () => patchField({ assignee: null })
    if (key === "person" && current.workItem.humanAssignee) return () => commitPerson(null)
    return undefined
  }, [patchField, commitPerson])

  const rowFor = useCallback(
    (key: PickerKey) => {
      if (!detail) return undefined
      return {
        onOpen: () => setOpenPicker((current) => (current === key ? null : key)),
        open: openPicker === key,
        // The same commit lane the picker's own Unassign row uses, so a surface
        // that clears in one tap and one that picks agree after a refetch.
        onClear: clearFor(key, detail),
        ...(key === "labels" ? { onRemoveLabel: (label: WorkItemLabelWire) => commitLabel(label, false) } : {}),
        picker:
          !mobile && openPicker === key ? (
            <PickerPopover
              key={key}
              label={pickerTitle(key, detail)}
              role={DIALOG_PICKERS.has(key) ? "dialog" : "menu"}
              onClose={close}
              currentIndex={currentIndexFor(key)}
              autoFocusFirst={key !== "assignee" && key !== "person" && key !== "labels"}
              testId={`picker-${key}`}
            >
              {contentFor(key, false)}
            </PickerPopover>
          ) : null,
      }
    },
    [detail, openPicker, mobile, close, currentIndexFor, contentFor, clearFor, commitLabel],
  )

  /** The one mobile sheet (law 4) — rendered at page level via a portal. */
  const mobileSheet =
    mobile && openPicker && detail ? (
      <PickerSheet title={pickerTitle(openPicker, detail)} onClose={close} testId={`picker-sheet-${openPicker}`}>
        {contentFor(openPicker, true)}
      </PickerSheet>
    ) : null

  return { rowFor, mobileSheet, openPicker, setOpenPicker, transitionTo, patchField, commitProject }
}
