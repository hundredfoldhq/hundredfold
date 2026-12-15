import { createContext, useContext, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronLeft, ChevronRight } from "@/components/ui/icon"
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
import { MemberName } from "../attribution"
import type { CreatorKeeps, MemberCreator } from "@/hooks/use-member-creator-keeps"
import { PickerNote, PickerRow } from "./picker-shell"
import { heldInPicker, OperatorAssignRow } from "./operator-assign-row"
import { OPERATOR_ASSIGNEE } from "../util"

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
}: PickerContentProps & { commit: (priority: number) => void }) {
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

export function AssigneePickerContent({
  detail,
  employees,
  commit,
  sheet,
  onDone,
  memberCreator: given,
  offerOperator = false,
}: PickerContentProps & { employees: Employee[]; commit: (assignee: string | null) => void; offerOperator?: boolean }) {
  const inherited = useContext(MemberCreatorContext)
  const memberCreator = given ?? inherited ?? undefined
  const [query, setQuery] = useState("")
  const departmentName = useDepartmentName()
  // The agent slot holds employees only: the operator is a person, chosen in the person picker, and `@operator` here is the
  // "needs the operator" marker, which reads as an empty slot. A system employee routes Todos but owns none, so it is never offered.
  // Without a person slot beside it (`offerOperator`), the operator is assigned here as it always was, and clearing clears them too.
  const current = heldInPicker(detail.workItem.assignee, offerOperator)
  const filtered = useMemo(() => {
    const people = employees.filter((e) => !e.system)
    const q = query.trim().toLowerCase()
    if (!q) return people
    return people.filter((e) => e.name.toLowerCase().includes(q) || e.displayName.toLowerCase().includes(q))
  }, [employees, query])
  return (
    <>
      {memberCreator && <MemberCreatorNote creator={memberCreator} sheet={sheet} />}
      <div className="px-1 pb-1.5 pt-0.5">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search agents…"
          aria-label="Search agents"
          data-testid="assignee-search"
          className="w-full rounded-full bg-[var(--fill-tertiary)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"
        />
      </div>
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
            sub={employee.department ? departmentName(employee.department) : undefined}
            checked={current === employee.name}
            onSelect={() => {
              if (current !== employee.name) commit(employee.name)
              onDone()
            }}
            testId={`assignee-option-${employee.name}`}
          />
        ))}
        {filtered.length === 0 && <PickerNote>No agent matches "{query.trim()}".</PickerNote>}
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

function monthDays(year: number, month: number): Array<number | null> {
  const first = new Date(Date.UTC(year, month, 1))
  const lead = (first.getUTCDay() + 6) % 7 // Monday-first grid
  const count = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return [...Array.from({ length: lead }, () => null), ...Array.from({ length: count }, (_, i) => i + 1)]
}

/** The calendar for either of a Todo's dates: the due date (the default) or
 *  the start date, which the Dispatcher holds the Todo to. */
export function DuePickerContent({
  detail,
  commit,
  sheet,
  onDone,
  field = "dueAt",
}: PickerContentProps & { commit: (date: string | null) => void; field?: "dueAt" | "startAt" }) {
  const value = detail.workItem[field]
  const testPrefix = field === "dueAt" ? "due" : "start"
  const current = value ? new Date(value) : null
  const [view, setView] = useState(() => {
    const base = current ?? new Date()
    return { year: base.getUTCFullYear(), month: base.getUTCMonth() }
  })
  const days = monthDays(view.year, view.month)
  const monthLabel = new Date(Date.UTC(view.year, view.month, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  })
  const isCurrent = (day: number) =>
    !!current &&
    current.getUTCFullYear() === view.year &&
    current.getUTCMonth() === view.month &&
    current.getUTCDate() === day
  const move = (delta: number) =>
    setView(({ year, month }) => {
      const next = new Date(Date.UTC(year, month + delta, 1))
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() }
    })
  return (
    <div className="px-1" data-testid={`${testPrefix}-picker`}>
      <div className="flex items-center justify-between px-1.5 py-1">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => move(-1)}
          className="focus-outline grid size-7 place-items-center rounded-lg text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
        >
          <ChevronLeft size={13} aria-hidden />
        </button>
        <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">{monthLabel}</span>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => move(1)}
          className="focus-outline grid size-7 place-items-center rounded-lg text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
        >
          <ChevronRight size={13} aria-hidden />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-px px-0.5 pb-1 text-center text-[10px] text-[var(--text-quaternary)]">
        {["M", "T", "W", "T2", "F", "S", "S2"].map((d) => (
          <span key={d}>{d.charAt(0)}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-px px-0.5 pb-1">
        {days.map((day, i) =>
          day === null ? (
            <span key={`pad-${i}`} />
          ) : (
            <button
              key={day}
              type="button"
              data-testid={`${testPrefix}-day-${day}`}
              onClick={() => {
                // A due date lands at midday; a start date at the start of the day, the
                // same instant a date-only `startAt` means, so "Starts <today>" holds nothing.
                commit(new Date(Date.UTC(view.year, view.month, day, field === "startAt" ? 0 : 12)).toISOString())
                onDone()
              }}
              className={`grid ${sheet ? "h-10" : "h-8"} place-items-center rounded-lg text-[12.5px] tabular-nums outline-none focus-visible:bg-[var(--fill-tertiary)] ${
                isCurrent(day)
                  ? "bg-[var(--accent-fill)] font-semibold text-[var(--accent-soft-foreground)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]"
              }`}
            >
              {day}
            </button>
          ),
        )}
      </div>
      {value && (
        <PickerRow
          sheet={sheet}
          label={<span className="text-[var(--text-tertiary)]">Clear {field === "dueAt" ? "due" : "start"} date</span>}
          onSelect={() => {
            commit(null)
            onDone()
          }}
          testId={`${testPrefix}-clear`}
        />
      )}
    </div>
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
