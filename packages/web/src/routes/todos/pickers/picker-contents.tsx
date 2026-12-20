import { createContext, useContext, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  api,
  type Employee,
  type WorkItemDetailWire,
  type WorkItemLabelWire,
} from "@/lib/api"
import { priorityLabel } from "@/lib/todos"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { DepartmentPrefix, RailPriorityBars } from "../task-page/rail-rows"
import { departmentTitleOf } from "@/lib/department-name"
import { useDepartmentName } from "@/hooks/use-department-name"
import type { DepartmentRowWire } from "@/lib/department-api"
import { MemberName, useViewer } from "../attribution"
import type { CreatorKeeps, MemberCreator } from "@/hooks/use-member-creator-keeps"
import { PickerNote, PickerRow } from "./picker-shell"
import { heldInPicker, OperatorAssignRow } from "./operator-assign-row"
import { OPERATOR_ASSIGNEE } from "../util"
import { offeredEmployees } from "../own-employees"
import { NoneOfYourOwn } from "../none-of-your-own"

/* Todos v2 slice 6 — the picker CONTENTS (design-doc §7.3): one component per
 * property, rendered by either shell (popover desktop / bottom sheet mobile).
 * Selection commits optimistically; a server refusal snaps back with the
 * gateway's words (the page's callout). Status is the one property with a
 * legality rule behind it, and lives in status-picker-content.tsx. */

export interface PickerContentProps {
  detail: WorkItemDetailWire
  sheet?: boolean
  onDone: () => void
  /** The board member who created this Todo's root. Set, a picker that hands the Todo to someone, or to another board, says what that does to their access before anything is chosen. */
  memberCreator?: MemberCreator
}

/** What a picker reads of a Todo, so that what makes Todos and is none (a repeating Todo) can be chosen for by the same one. */
type Held<K extends keyof WorkItemDetailWire["workItem"]> = Omit<PickerContentProps, "detail"> & {
  detail: Partial<Omit<WorkItemDetailWire, "workItem">> & { workItem: Pick<WorkItemDetailWire["workItem"], K> }
}

/** The board member who created the root of the Todo page being shown, for a picker (a sub-task's assign picker) that is not handed one. */
const MemberCreatorContext = createContext<MemberCreator | null>(null)
export const MemberCreatorProvider = MemberCreatorContext.Provider

/** What the gateway does for a member who created a Todo the operator then assigns or moves, by the role they hold on the board they filed it on. */
const CREATOR_KEEPS: Record<CreatorKeeps, string> = {
  comment: "they can still read it and comment, but not edit it.",
  read: "they can still read it, but not comment or edit it.",
  none: "they will lose access to it.",
}

export function MemberCreatorNote({ creator, sheet }: { creator: MemberCreator; sheet?: boolean }) {
  return (
    <div
      role="note"
      data-testid="picker-member-creator-note"
      className={`mx-1 mb-1.5 rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] px-2.5 py-1.5 text-[calc(12px*var(--text-scale))] leading-snug text-[var(--text-secondary)] ${sheet ? "mt-1" : ""}`}
    >
      <MemberName identity={creator.identity} /> created this. After this change {CREATOR_KEEPS[creator.keeps]}
    </div>
  )
}

const PRIORITIES = [3, 2, 1, 0] as const

export function PriorityPickerContent({
  detail,
  commit,
  sheet,
  onDone,
}: Held<"priority"> & { commit: (priority: number) => void }) {
  const current = detail.workItem.priority
  return (
    <>
      {PRIORITIES.map((priority) => (
        <PickerRow
          key={priority}
          sheet={sheet}
          glyph={<RailPriorityBars priority={priority} />}
          label={priorityLabel(priority)}
          checked={current === priority}
          onSelect={() => {
            if (priority !== current) commit(priority)
            onDone()
          }}
          testId={`priority-option-${priority}`}
        />
      ))}
    </>
  )
}

/** Why no agent is listed, when none is. */
function NoAgentsNote({ none, query, viewer }: { none: boolean; query: string; viewer: "operator" | "member" }) {
  if (none) return <PickerNote><span className="text-[var(--text-secondary)]"><NoneOfYourOwn viewer={viewer} /></span></PickerNote>
  return <PickerNote>No agent matches "{query.trim()}".</PickerNote>
}

export function AssigneePickerContent({
  detail,
  employees,
  commit,
  sheet,
  onDone,
  memberCreator: given,
  offerOperator = false,
}: Held<"assignee" | "department" | "personalBoard"> & { employees: Employee[]; commit: (assignee: string | null) => void; offerOperator?: boolean }) {
  const inherited = useContext(MemberCreatorContext)
  const memberCreator = given ?? inherited ?? undefined
  const [query, setQuery] = useState("")
  const departmentName = useDepartmentName()
  // The agent slot holds employees only: the operator is a person, chosen in the person picker, and `@operator` here is the
  // "needs the operator" marker, which reads as an empty slot. A system employee routes Todos but owns none, so it is never offered.
  // Without a person slot beside it (`offerOperator`), the operator is assigned here as it always was, and clearing clears them too.
  const personal = detail.workItem.personalBoard === true
  const current = heldInPicker(detail.workItem.assignee, offerOperator)
  const viewer = useViewer()
  const offered = useMemo(() => offeredEmployees(employees, detail.workItem), [employees, detail.workItem])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return offered
    return offered.filter((e) => e.name.toLowerCase().includes(q) || e.displayName.toLowerCase().includes(q))
  }, [offered, query])
  const none = personal && offered.length === 0
  return (
    <>
      {memberCreator && <MemberCreatorNote creator={memberCreator} sheet={sheet} />}
      {!none && <div className="px-1 pb-1.5 pt-0.5">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search agents…"
          aria-label="Search agents"
          data-testid="assignee-search"
          className="w-full rounded-full bg-[var(--fill-tertiary)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"
        />
      </div>}
      {current !== null && (
        <PickerRow
          sheet={sheet}
          label={<span className="text-[var(--text-tertiary)]">No agent</span>}
          onSelect={() => {
            commit(null)
            onDone()
          }}
          testId="assignee-option-unassign"
        />
      )}
      <div className={sheet ? "" : "max-h-[288px] overflow-y-auto"}>
        <OperatorAssignRow offered={offerOperator} query={query} assignee={detail.workItem.assignee} sheet={sheet}
          onSelect={() => { if (current !== OPERATOR_ASSIGNEE) commit(OPERATOR_ASSIGNEE); onDone() }} />
        {filtered.map((employee) => (
          <PickerRow
            key={employee.name}
            sheet={sheet}
            glyph={<EmployeeAvatar name={employee.name} size={22} fontSize={12} className="bg-[var(--fill-secondary)]" />}
            label={employee.displayName}
            // On a personal board every one is of its own department, which would only say so again.
            sub={employee.department && !personal ? departmentName(employee.department) : undefined}
            checked={current === employee.name}
            onSelect={() => {
              if (current !== employee.name) commit(employee.name)
              onDone()
            }}
            testId={`assignee-option-${employee.name}`}
          />
        ))}
        {filtered.length === 0 && <NoAgentsNote none={none} query={query} viewer={viewer} />}
      </div>
    </>
  )
}

export function LabelsPickerContent({
  detail,
  commit,
  sheet,
}: PickerContentProps & { commit: (labelIds: string[]) => void }) {
  const departmentName = useDepartmentName()
  const registry = useQuery({
    queryKey: ["labels"],
    queryFn: async (): Promise<WorkItemLabelWire[]> => (await api.listLabels()).labels,
    staleTime: 60_000,
  })
  const selected = new Set((detail.labels ?? []).map((label) => label.id))
  const toggle = (label: WorkItemLabelWire) => {
    const next = new Set(selected)
    if (next.has(label.id)) next.delete(label.id)
    else next.add(label.id)
    commit([...next])
  }
  const labels = registry.data ?? []
  return (
    <>
      {labels.map((label) => (
        <PickerRow
          key={label.id}
          sheet={sheet}
          glyph={<span className="mx-1 size-[5px] flex-none rounded-full" style={{ background: label.color ?? "var(--text-quaternary)" }} />}
          label={label.name}
          sub={label.department ? departmentName(label.department) : undefined}
          checked={selected.has(label.id)}
          onSelect={() => toggle(label)}
          testId={`label-option-${label.id}`}
        />
      ))}
      {labels.length === 0 && !registry.isLoading && (
        <PickerNote>No labels yet — labels are created by the operator or a manager.</PickerNote>
      )}
    </>
  )
}

export function DepartmentPickerContent({
  detail,
  departments,
  commit,
  sheet,
  onDone,
  memberCreator,
}: PickerContentProps & { departments: DepartmentRowWire[]; commit: (department: string | null) => void }) {
  const current = detail.workItem.department
  return (
    <>
      {memberCreator && <MemberCreatorNote creator={memberCreator} sheet={sheet} />}
      {departments.map((dept) => (
        <PickerRow
          key={dept.slug}
          sheet={sheet}
          glyph={<DepartmentPrefix prefix={dept.prefix} minWidth="min-w-5" testId={`department-prefix-${dept.slug}`} />}
          label={departmentTitleOf(dept, dept.slug)}
          checked={current === dept.slug}
          onSelect={() => {
            if (current !== dept.slug) commit(dept.slug)
            onDone()
          }}
          testId={`department-option-${dept.slug}`}
        />
      ))}
      <PickerRow
        sheet={sheet}
        label={<span className="text-[var(--text-tertiary)]">No department</span>}
        checked={current === null}
        onSelect={() => {
          if (current !== null) commit(null)
          onDone()
        }}
        testId="department-option-none"
      />
      <PickerNote>Moving departments never changes the ID — it keeps its birth prefix.</PickerNote>
    </>
  )
}
