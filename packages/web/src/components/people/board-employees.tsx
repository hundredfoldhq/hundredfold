import { useId, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { EmployeePicker } from "@/components/employees/employee-picker"
import { useOrg } from "@/hooks/use-employees"
import type { Employee } from "@/lib/api"
import { slugTitle } from "@/lib/department-name"
import { accountsErrorText } from "./errors"
import { OwnEmployees } from "./own-employees"
import { RemoveControl } from "./remove-control"
import { endpoints, HEADING, type ShareMode } from "./share-support"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/** What being added gives an employee on a board that lends them. A personal board lends none (it has employees of its own),
 *  so only a member's other private boards come here. */
export function grantText(mode: ShareMode): string {
  const todos = "An agent you add can read and change this board's Todos, and be given them to work on."
  return mode === "member" ? `${todos} Adding it here does not open your calendar to it.` : todos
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

/** Whom the viewer may choose from: the employees they can already see. A system employee owns no Todos, and one of the
 *  board's own department is on the board without being added. Those already granted are marked added by the picker rather
 *  than left out. */
function choicesFrom(employees: readonly Employee[], department: string): Employee[] {
  return employees.filter((employee) => !employee.system && employee.department !== department)
}

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"

/** The employees granted on a private board, for whoever may change them: its owner. `titled` where the dialog's title
 *  says what they are already. */
export function BoardEmployees({ department, mode, personal, titled = false }: { department: string; mode: ShareMode; personal: boolean; titled?: boolean }) {
  const { granted, change } = useBoardEmployees(mode, department)
  // The operator's personal board has their own employees above what was lent to it.
  const own = personal && mode === "operator"
  const section = useRef<HTMLElement>(null)
  const grantId = useId()
  // The button pressed goes with its row, and the dialog would lose the keyboard with it.
  const onChange = (employee: string, add: boolean) => change.mutate({ employee, add }, { onSuccess: () => section.current?.focus() })
  return (
    <section ref={section} tabIndex={-1} aria-label="Agents" className={`outline-none ${titled ? "mt-1" : "mt-5"}`} data-testid="board-employees">
      {!titled && <h3 className={HEADING}>Agents</h3>}
      {own && <div className="mb-5"><OwnEmployees /></div>}
      {!personal && <p id={grantId} className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{grantText(mode)}</p>}
      <GrantState granted={granted} own={own} department={department} mode={mode} personal={personal} busy={change.isPending} onChange={onChange} describedBy={grantId} />
      {change.isError && <InlineMessage level="error" data-testid="board-employees-error" className="mt-2">{accountsErrorText(change.error)}</InlineMessage>}
    </section>
  )
}

type GrantProps = { department: string; mode: ShareMode; personal: boolean; busy: boolean; onChange: (employee: string, add: boolean) => void; describedBy: string }

/** What the list of grants is: waiting for, failed, or there. The operator's personal board shows its own employees without waiting for it. */
function GrantState({ granted, own, ...rest }: GrantProps & { granted: ReturnType<typeof useBoardEmployees>["granted"]; own: boolean }) {
  if (granted.isPending) return own ? null : <p className={NOTE}>Loading…</p>
  if (granted.isError) return <Banner level="error">{accountsErrorText(granted.error, "Couldn't load the agents.")}</Banner>
  return <Granted names={granted.data} {...rest} />
}

function Granted({ names, department, mode, personal, busy, onChange, describedBy }: {
  names: string[]
  department: string
  mode: ShareMode
  personal: boolean
  busy: boolean
  onChange: (employee: string, add: boolean) => void
  describedBy: string
}) {
  // For a member this is the employees their own boards show them, and nobody else.
  const org = useOrg()
  const known = org.data?.employees ?? []
  const nameOf = (employee: string) => known.find((one) => one.name === employee)?.displayName ?? slugTitle(employee)
  if (personal && names.length === 0) return mode === "member" ? <p className={NOTE}>No agent has been added to this board.</p> : null
  return (
    <>
      {personal && <AddedBeforeHead describedBy={describedBy} />}
      {names.length === 0 && <p className={NOTE}>No agent has been added to this board yet.</p>}
      <GrantRows names={names} nameOf={nameOf} busy={busy} onChange={onChange} />
      {!personal && <Adding org={org} names={names} department={department} mode={mode} busy={busy} onChange={onChange} describedBy={describedBy} />}
    </>
  )
}

/** Whom may be added: those the app knows of, for whoever may add them. */
function Adding({ org, names, department, mode, busy, onChange, describedBy }: Omit<GrantProps, "personal"> & { org: ReturnType<typeof useOrg>; names: string[] }) {
  const known = org.data?.employees ?? []
  if (org.isError) return <Banner level="error" className="mt-2">Couldn't load the agents you can add.</Banner>
  if (!org.isSuccess) return null
  return (
    <AddEmployee
      choices={choicesFrom(known, department)}
      added={names}
      none={known.length === 0 && mode === "member" ? "You can add an agent once it has worked on a board you are on." : "There is no other agent to add."}
      busy={busy}
      onAdd={(employee) => onChange(employee, true)}
      describedBy={describedBy}
    />
  )
}

/** Lent to the board before it had employees of its own. */
function AddedBeforeHead({ describedBy }: { describedBy: string }) {
  return (
    <>
      <h3 className={HEADING}>Added before</h3>
      <p id={describedBy} className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Lent to this board before it had agents of its own. They keep what they could read, are never given your Todos, and can be removed.
      </p>
    </>
  )
}

function GrantRows({ names, nameOf, busy, onChange }: { names: string[]; nameOf: (employee: string) => string; busy: boolean; onChange: (employee: string, add: boolean) => void }) {
  return (
    <ul className="flex flex-col gap-2">
      {names.map((employee) => (
        <li key={employee} data-testid={`board-employee-${employee}`} className="flex flex-wrap items-center gap-2.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5">
          <EmployeeAvatar name={employee} size={28} />
          <span className="min-w-32 flex-1 truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{nameOf(employee)}</span>
          <RemoveControl name={nameOf(employee)} isSelf={false} busy={busy} onRemove={() => onChange(employee, false)} />
        </li>
      ))}
    </ul>
  )
}

function AddEmployee({ choices, added, none, busy, onAdd, describedBy }: {
  choices: Employee[]
  added: readonly string[]
  none: string
  busy: boolean
  onAdd: (employee: string) => void
  describedBy: string
}) {
  const [picked, setPicked] = useState<string | null>(null)
  const addable = choices.filter((employee) => !added.includes(employee.name))
  if (addable.length === 0) return <p className={`mt-2 ${NOTE}`}>{none}</p>
  const pickedEmployee = picked === null ? null : addable.find((employee) => employee.name === picked) ?? null
  const submit = () => {
    if (!pickedEmployee || busy) return
    onAdd(pickedEmployee.name)
  }
  return (
    <form className="mt-2 flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); submit() }}>
      <EmployeePicker
        employees={choices}
        selected={pickedEmployee?.name ?? null}
        onSelect={setPicked}
        added={added}
        label="Agent to add"
        describedBy={describedBy}
      />
      <div className="flex items-center justify-end gap-2">
        {pickedEmployee && (
          <p className="min-w-0 flex-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            {`${pickedEmployee.displayName} will be able to read and change this board's Todos.`}
          </p>
        )}
        <Button type="submit" disabled={busy || !pickedEmployee}>Add</Button>
      </div>
    </form>
  )
}
