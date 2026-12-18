import { useMemo, useState } from "react"
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { ChevronRight } from "@/components/ui/icon"
import { useDepartmentName } from "@/hooks/use-department-name"
import { usePersonChoices, type PersonChoice } from "@/hooks/use-person-choices"
import { SHARED_OPERATOR_LABEL, useOperatorSelf, type OperatorSelf } from "@/hooks/use-operator-self"
import { memberIdentity } from "@/lib/accounts-api"
import type { Employee, WorkItemCompactWire, WorkItemDetailWire } from "@/lib/api"
import { agentOf, OperatorSelfAvatar, PersonName, personChoiceHints } from "../assignee-circles"
import { useViewer } from "../attribution"
import { AssigneePickerContent } from "../pickers/picker-contents"
import { offeredEmployees } from "../own-employees"
import { NoneOfYourOwn } from "../none-of-your-own"
import { PersonPickerContent } from "../pickers/person-picker-content"
import { PickerRow, PickerSheet } from "../pickers/picker-shell"
import { MENU_ITEM_CLASS, MENU_LABEL_CLASS } from "../sprints/sprint-card-menu"
import { MenuCheck } from "../filter-chips"
import { OPERATOR_ASSIGNEE } from "../util"

/* "Assign to" in the board card's and the list row's menu: two separate entries, Employee (the agent slot) and Person (who is
 * responsible), each opening a flyout beside the menu with its own list. (The assignee circles on a card open their own picker
 * directly: assign-popover.tsx.) Choosing writes through the board's assign lane (use-assign-todo.ts), which is the Todo page's own, and starts
 * nothing. On a phone a flyout has no hover to open it, so the same two choices are a bottom sheet of two drill-in rows.
 *
 * A closed Todo (done or cancelled) is read-only, so it is offered none of this. */

export interface CardAssign {
  /** Who the Employee list offers: the roster as the board has it. */
  employees: Employee[]
  onEmployee: (item: WorkItemCompactWire, employee: string | null) => void
  onPerson: (item: WorkItemCompactWire, person: string | null) => void
  /** A phone: the choice is a sheet, not flyouts. */
  sheet: boolean
}

const SUBMENU_CLASS = "max-h-[min(420px,70vh)] w-[280px] rounded-[var(--radius-xl)] p-1.5"
const SEARCH_CLASS =
  "w-full rounded-full bg-[var(--fill-tertiary)] px-3 py-1.5 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"

/** The Todo as the pickers the Todo page uses read it: they only ever look at its `workItem`. */
export const asDetail = (item: WorkItemCompactWire) => ({ workItem: item }) as unknown as WorkItemDetailWire

const RANK_LABEL: Record<string, string> = { executive: "Executive", manager: "Manager", senior: "Senior", employee: "" }

/** Employee + Person as two entries under an "Assign to" heading, for a menu that is open on a Todo (on a phone, one row that opens the sheet). */
export function AssignMenuItems({ item, assign, onSheet, ownOnly = false }: { item: WorkItemCompactWire; assign: CardAssign; onSheet: () => void; ownOnly?: boolean }) {
  if (assign.sheet) {
    return (
      <ContextMenuItem
        className={MENU_ITEM_CLASS}
        data-testid="assign-menu-sheet"
        onSelect={(event) => {
          // The menu gives way to the sheet; the close that follows the choice would take the sheet down with it.
          event.preventDefault()
          onSheet()
        }}
      >
        {ownOnly ? "Give to…" : "Assign to…"}
      </ContextMenuItem>
    )
  }
  return (
    <>
      <ContextMenuLabel className={MENU_LABEL_CLASS}>{ownOnly ? "Give to" : "Assign to"}</ContextMenuLabel>
      <EmployeeEntry item={item} assign={assign} />
      {!ownOnly && <PersonEntry item={item} assign={assign} />}
    </>
  )
}

/** What a flyout says when it has nothing to list. */
function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="px-2.5 py-2 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{children}</p>
}

/** The trigger's second line: who holds the slot now. */
function Held({ children }: { children: React.ReactNode }) {
  return <span className="ml-auto min-w-0 max-w-[110px] truncate text-[11px] font-normal text-[var(--text-tertiary)]">{children}</span>
}

function EmployeeEntry({ item, assign }: { item: WorkItemCompactWire; assign: CardAssign }) {
  const held = agentOf(item.assignee)
  const heldName = held ? assign.employees.find((employee) => employee.name === held)?.displayName ?? held : null
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className={MENU_ITEM_CLASS} data-testid="assign-employee">
        Employee
        {heldName && <Held>{heldName}</Held>}
      </ContextMenuSubTrigger>
      <EmployeeFlyout item={item} assign={assign} />
    </ContextMenuSub>
  )
}

function PersonEntry({ item, assign }: { item: WorkItemCompactWire; assign: CardAssign }) {
  const viewer = useViewer()
  // On a personal board the person is the board's owner and nobody changes it: the row says who, and opens nothing.
  if (item.personalBoard) {
    return (
      <ContextMenuItem disabled className={`${MENU_ITEM_CLASS} !opacity-100`} data-testid="assign-person" data-fixed="true">
        Person
        {item.humanAssignee && <Held><PersonName person={item.humanAssignee} viewer={viewer} /></Held>}
      </ContextMenuItem>
    )
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className={MENU_ITEM_CLASS} data-testid="assign-person">
        Person
        {item.humanAssignee && <Held><PersonName person={item.humanAssignee} viewer={viewer} /></Held>}
      </ContextMenuSubTrigger>
      <PersonFlyout item={item} assign={assign} />
    </ContextMenuSub>
  )
}

/** The Employee list: employees the Todo can be given to (never a system one, and only a personal board's own for a Todo on it), found by name. */
function EmployeeFlyout({ item, assign }: { item: WorkItemCompactWire; assign: CardAssign }) {
  const [query, setQuery] = useState("")
  const departmentName = useDepartmentName()
  const personal = item.personalBoard === true
  const held = agentOf(item.assignee)
  const viewer = useViewer()
  const roster = useMemo(() => offeredEmployees(assign.employees, item), [assign.employees, item])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? roster.filter((employee) => employee.name.toLowerCase().includes(q) || employee.displayName.toLowerCase().includes(q) || employee.department?.toLowerCase().includes(q)) : roster
  }, [roster, query])
  const none = personal && roster.length === 0
  const pick = (employee: string | null) => { if (employee !== held) assign.onEmployee(item, employee) }
  return (
    <ContextMenuSubContent
      className={SUBMENU_CLASS}
      aria-label={`Assign ${item.id} to an employee`}
      data-testid="assign-employee-flyout"
      empty={<EmptyNote>{none ? <NoneOfYourOwn viewer={viewer} /> : `No employee matches "${query.trim()}".`}</EmptyNote>}
      search={none ? undefined : { value: query, onChange: setQuery, label: "Search employees", placeholder: "Search employees…", inputClassName: SEARCH_CLASS }}
    >
      {held !== null && <ClearRow testId="assign-employee-none" onPick={() => pick(null)} />}
      {shown.map((employee) => (
        <ContextMenuItem
          key={employee.name}
          className={`${MENU_ITEM_CLASS} py-1.5`}
          textValue={employee.displayName}
          aria-current={held === employee.name ? "true" : undefined}
          data-testid={`assign-employee-${employee.name}`}
          onSelect={() => pick(employee.name)}
        >
          <EmployeeAvatar name={employee.name} size={22} fontSize={12} className="bg-[var(--fill-secondary)]" />
          <span className="flex min-w-0 flex-col items-start">
            <span className="max-w-full truncate">{employee.displayName}</span>
            <span className="max-w-full truncate text-[11px] font-normal text-[var(--text-tertiary)]">
              {[RANK_LABEL[employee.rank], employee.department && !personal ? departmentName(employee.department) : ""].filter(Boolean).join(" · ")}
            </span>
          </span>
          <MenuCheck on={held === employee.name} />
        </ContextMenuItem>
      ))}
    </ContextMenuSubContent>
  )
}

/** What the Person flyout lists for a Todo: whether it is still waiting on who the operator is, and the people other than the operator. */
function usePersonRows(item: WorkItemCompactWire, viewer: "operator" | "member") {
  const { people, asked, ready } = usePersonChoices(item.department)
  const self = useOperatorSelf()
  const you = viewer === "operator" ? self.you : null
  return {
    self,
    // The owner account that is the operator is the `@operator` row, never a row of its own as well.
    others: people.filter((person) => person.id !== you?.id),
    // Who the operator is comes from the same People read as the rows, so until it lands neither is offered.
    waiting: viewer === "operator" && !self.ready,
    answered: asked && ready,
  }
}

/** The Person list: the operator, the people with access to the Todo's board, and Unassigned. */
function PersonFlyout({ item, assign }: { item: WorkItemCompactWire; assign: CardAssign }) {
  const viewer = useViewer()
  const current = item.humanAssignee ?? null
  const { self, others, waiting, answered } = usePersonRows(item, viewer)
  const { handsOn, onClear } = personChoiceHints(item, viewer)
  const pick = (person: string | null) => { if (person !== current) assign.onPerson(item, person) }
  return (
    <ContextMenuSubContent className={SUBMENU_CLASS} aria-label={`Assign ${item.id} to a person`} data-testid="assign-person-flyout">
      {current !== null && <ClearRow testId="assign-person-none" note={onClear} onPick={() => pick(null)} />}
      {!waiting && viewer === "operator" && <OperatorRow self={self} checked={current === OPERATOR_ASSIGNEE} onPick={() => pick(OPERATOR_ASSIGNEE)} />}
      {!waiting && others.map((person) => <PersonRow key={person.id} person={person} current={current} handsOn={handsOn} onPick={pick} />)}
      {!waiting && answered && others.length === 0 && (
        // A menu keeps only items, so the note is a row nothing can choose.
        <ContextMenuItem disabled className={`${MENU_ITEM_CLASS} !opacity-100 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]`} data-testid="assign-person-note">
          {item.department ? "No one else has access to this board." : "Choose a board to name someone else."}
        </ContextMenuItem>
      )}
    </ContextMenuSubContent>
  )
}

/** Unassigned: clears the slot, and says what clearing does to the other one when it does anything. */
function ClearRow({ testId, note, onPick }: { testId: string; note?: string | undefined; onPick: () => void }) {
  return (
    <ContextMenuItem className={`${MENU_ITEM_CLASS} py-1.5`} data-testid={testId} onSelect={onPick}>
      <span className="flex flex-col items-start">
        <span className="text-[var(--text-tertiary)]">Unassigned</span>
        {note && <span className="text-[11px] font-normal text-[var(--text-tertiary)]">{note}</span>}
      </span>
    </ContextMenuItem>
  )
}

/** `@operator`: where an owner account is who the operator is, that account ("<name> (you)"), else the shared or legacy label. */
function OperatorRow({ self, checked, onPick }: { self: OperatorSelf; checked: boolean; onPick: () => void }) {
  const you = self.you
  const label = self.mode === "legacy" ? self.label : you ? `${you.displayName} (you)` : SHARED_OPERATOR_LABEL
  return (
    <ContextMenuItem className={MENU_ITEM_CLASS} textValue={label} aria-current={checked ? "true" : undefined} data-testid="assign-person-operator" onSelect={onPick}>
      {you && self.mode !== "legacy" ? <HumanAvatar name={you.displayName} initials={you.initials} size={22} /> : <OperatorSelfAvatar self={self} size={22} fontSize={12} />}
      <span className="min-w-0 truncate">{label}</span>
      <MenuCheck on={checked} />
    </ContextMenuItem>
  )
}

function PersonRow({ person, current, handsOn, onPick }: { person: PersonChoice; current: string | null; handsOn: string | undefined; onPick: (person: string) => void }) {
  const identity = memberIdentity(person.id)
  const held = current === identity
  return (
    <ContextMenuItem className={`${MENU_ITEM_CLASS} py-1.5`} textValue={person.displayName} aria-current={held ? "true" : undefined} data-testid={`assign-person-${person.id}`} onSelect={() => onPick(identity)}>
      <HumanAvatar name={person.displayName} initials={person.initials} size={22} />
      <span className="flex min-w-0 flex-col items-start">
        <span className="max-w-full truncate">{person.displayName}</span>
        {!held && handsOn && <span className="text-[11px] font-normal text-[var(--text-tertiary)]">{handsOn}</span>}
      </span>
      <MenuCheck on={held} />
    </ContextMenuItem>
  )
}

/* ── The phone: one sheet, two drill-in rows ─────────────────────────────── */

/** A member's sheet is the employee list alone: the person of a personal Todo is the board's owner. */
export function OwnAssignSheet({ item, assign, onClose }: { item: WorkItemCompactWire; assign: CardAssign; onClose: () => void }) {
  return (
    <PickerSheet title={`Give ${item.id}`} onClose={onClose} testId="assign-sheet">
      <AssigneePickerContent detail={asDetail(item)} employees={assign.employees} sheet onDone={onClose} commit={(employee) => assign.onEmployee(item, employee)} />
    </PickerSheet>
  )
}

/** Employee and Person as two rows, each opening its list in the same sheet with a way back. The lists are the Todo page's own pickers. */
export function AssignSheet({ item, assign, onClose }: { item: WorkItemCompactWire; assign: CardAssign; onClose: () => void }) {
  const [view, setView] = useState<"employee" | "person" | null>(null)
  const viewer = useViewer()
  const held = agentOf(item.assignee)
  const heldName = held ? assign.employees.find((employee) => employee.name === held)?.displayName ?? held : "Unassigned"
  const detail = asDetail(item)
  const back = <PickerRow sheet glyph={<ChevronRight size={14} className="rotate-180" aria-hidden />} label="Back" onSelect={() => setView(null)} testId="assign-sheet-back" />
  return (
    <PickerSheet title={`Assign ${item.id}`} onClose={onClose} testId="assign-sheet">
      {view === null && (
        <>
          <PickerRow
            sheet
            label="Employee"
            sub={heldName}
            trailing={<ChevronRight size={16} className="text-[var(--text-tertiary)]" aria-hidden />}
            onSelect={() => setView("employee")}
            testId="assign-sheet-employee"
          />
          <PickerRow
            sheet
            label="Person"
            sub={item.humanAssignee ? <PersonName person={item.humanAssignee} viewer={viewer} /> : "Unassigned"}
            // On a personal board the person is the board's owner: shown, with no list behind it.
            {...(item.personalBoard ? { disabled: true } : { trailing: <ChevronRight size={16} className="text-[var(--text-tertiary)]" aria-hidden />, onSelect: () => setView("person") })}
            testId="assign-sheet-person"
          />
        </>
      )}
      {view === "employee" && (
        <>
          {back}
          <AssigneePickerContent detail={detail} employees={assign.employees} sheet onDone={onClose} commit={(employee) => assign.onEmployee(item, employee)} />
        </>
      )}
      {view === "person" && (
        <>
          {back}
          <PersonPickerContent detail={detail} sheet onDone={onClose} commit={(person) => assign.onPerson(item, person)} board={item.department} />
        </>
      )}
    </PickerSheet>
  )
}
