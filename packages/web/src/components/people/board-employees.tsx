import { useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { useOrg } from "@/hooks/use-employees"
import type { Employee } from "@/lib/api"
import { slugTitle } from "@/lib/department-name"
import { SettingsSelect } from "@/routes/settings/shared"
import { accountsErrorText } from "./errors"
import { RemoveControl } from "./remove-control"
import { endpoints, HEADING, type ShareMode } from "./share-support"

/** What being added gives an employee. It differs by board: only a personal board opens its owner's calendar, and the
 *  operator's calendar is open to every employee already. */
export function grantText(mode: ShareMode, personal: boolean): string {
  const todos = "An employee you add can read and change this board's Todos"
  if (!personal) return `${todos}, and be given them to work on.${mode === "member" ? " Adding it here does not open your calendar to it." : ""}`
  const never = "It is never given a Todo from this board to work on."
  return mode === "member"
    ? `${todos}, and work on your calendar, where it sees the titles of your Google events. ${never}`
    : `${todos}, and see the titles of your Google events. Every employee can already work on your calendar. ${never}`
}

/** Under the departments' key, which a grant made anywhere else refreshes. */
const employeesKey = (mode: ShareMode, department: string) => ["departments", department, "employees", mode] as const

function useBoardEmployees(mode: ShareMode, department: string) {
  const queryClient = useQueryClient()
  const api = endpoints(mode)
  const granted = useQuery({ queryKey: employeesKey(mode, department), queryFn: () => api.employees(department) })
  const change = useMutation({
    mutationFn: ({ employee, add }: { employee: string; add: boolean }) => (add ? api.addEmployee : api.removeEmployee)(department, employee),
    onSuccess: (employees) => queryClient.setQueryData(employeesKey(mode, department), employees),
  })
  return { granted, change }
}

/** Whom the viewer may choose from: the employees they can already see, less those on the board. A system employee owns no
 *  Todos, and one of the board's own department is on a board that is not personal without being added. */
function choicesFrom(employees: readonly Employee[], granted: readonly string[], department: string, personal: boolean): Employee[] {
  return employees.filter((employee) => !employee.system && !granted.includes(employee.name) && (personal || employee.department !== department))
}

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"
const ERROR = "text-[length:var(--text-footnote)] text-[var(--system-red)]"

/** The employees granted on a private board, for whoever may change them: its owner. `titled` where the dialog's title
 *  says what they are already. */
export function BoardEmployees({ department, mode, personal, titled = false }: { department: string; mode: ShareMode; personal: boolean; titled?: boolean }) {
  const { granted, change } = useBoardEmployees(mode, department)
  const section = useRef<HTMLElement>(null)
  // The button pressed goes with its row, and the dialog would lose the keyboard with it.
  const onChange = (employee: string, add: boolean) => change.mutate({ employee, add }, { onSuccess: () => section.current?.focus() })
  return (
    <section ref={section} tabIndex={-1} aria-label="Employees" className={`outline-none ${titled ? "mt-1" : "mt-5"}`} data-testid="board-employees">
      {!titled && <h3 className={HEADING}>Employees</h3>}
      <p className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{grantText(mode, personal)}</p>
      {granted.isPending && <p className={NOTE}>Loading…</p>}
      {granted.isError && <p role="alert" className={ERROR}>{accountsErrorText(granted.error, "Couldn't load the employees.")}</p>}
      {granted.isSuccess && (
        <Granted names={granted.data} department={department} mode={mode} personal={personal} busy={change.isPending} onChange={onChange} />
      )}
      {change.isError && <p role="alert" data-testid="board-employees-error" className={`mt-2 ${ERROR}`}>{accountsErrorText(change.error)}</p>}
    </section>
  )
}

function Granted({ names, department, mode, personal, busy, onChange }: {
  names: string[]
  department: string
  mode: ShareMode
  personal: boolean
  busy: boolean
  onChange: (employee: string, add: boolean) => void
}) {
  // For a member this is the employees their own boards show them, and nobody else.
  const org = useOrg()
  const known = org.data?.employees ?? []
  const nameOf = (employee: string) => known.find((one) => one.name === employee)?.displayName ?? slugTitle(employee)
  return (
    <>
      {names.length === 0 && <p className={NOTE}>No employee has been added to this board yet.</p>}
      <ul className="flex flex-col gap-2">
        {names.map((employee) => (
          <li key={employee} data-testid={`board-employee-${employee}`} className="flex flex-wrap items-center gap-2.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5">
            <EmployeeAvatar name={employee} size={28} />
            <span className="min-w-32 flex-1 truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{nameOf(employee)}</span>
            <RemoveControl name={nameOf(employee)} isSelf={false} busy={busy} onRemove={() => onChange(employee, false)} />
          </li>
        ))}
      </ul>
      {org.isSuccess && (
        <AddEmployee
          choices={choicesFrom(known, names, department, personal)}
          none={known.length === 0 && mode === "member" ? "You can add an employee once it has worked on a board you are on." : "There is no other employee to add."}
          busy={busy}
          onAdd={(employee) => onChange(employee, true)}
        />
      )}
      {org.isError && <p role="alert" className={`mt-2 ${ERROR}`}>Couldn't load the employees you can add.</p>}
    </>
  )
}

function AddEmployee({ choices, none, busy, onAdd }: { choices: Employee[]; none: string; busy: boolean; onAdd: (employee: string) => void }) {
  const [picked, setPicked] = useState("")
  // One just added is no choice any more, so the picker goes back to asking.
  const value = choices.some((employee) => employee.name === picked) ? picked : ""
  if (choices.length === 0) return <p className={`mt-2 ${NOTE}`}>{none}</p>
  return (
    <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); if (value && !busy) onAdd(value) }}>
      <div className="min-w-0 flex-1">
        <SettingsSelect
          ariaLabel="Employee to add"
          value={value}
          onChange={setPicked}
          options={[{ value: "", label: "Choose an employee", disabled: true }, ...choices.map((employee) => ({ value: employee.name, label: employee.displayName }))]}
        />
      </div>
      <Button type="submit" disabled={busy || !value}>Add</Button>
    </form>
  )
}
