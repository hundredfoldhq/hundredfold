import { useId, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ModelSelectorRow, type SelectorValue } from "@/components/chat/model-selector-row"
import { useOrg } from "@/hooks/use-employees"
import { accountsApi, AccountsError, type OwnEmployeeFields, type OwnEmployeeWire } from "@/lib/accounts-api"
import { slugTitle } from "@/lib/department-name"
import { engineDisplayName } from "@/lib/engine-names"
import { accountsErrorText } from "./errors"
import { RemoveControl } from "./remove-control"
import { HEADING } from "./share-support"

/* A person's own employees, on their personal board (spec 013, personal-department.md section 4; call C88): added, changed and
 * removed here and nowhere else, never by a session. The gateway decides who may: several owners that share the operator, and
 * a board member, are refused, and the section says why instead of offering a form that cannot work. */

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"
const ERROR = "text-[length:var(--text-footnote)] text-[var(--system-red)]"
const LABEL = "text-[12px] font-medium text-[var(--text-secondary)]"

export const OWN_EMPLOYEES_KEY = ["own-employees"] as const

/** What the model line says: the one its file names, or that it follows the default (never the alias a Claude chat loads with). */
export function modelText(employee: Pick<OwnEmployeeWire, "model" | "runModel">): string {
  if (employee.model) return employee.model
  return typeof employee.runModel === "string" ? `Follows the default model (${employee.runModel})` : "Follows the default model"
}

const isUnsettled = (error: unknown): boolean => error instanceof AccountsError && error.code === "operator_account_unset"

/** Where none may be made yet: several owners share the operator, and the setting that says which is theirs. */
function NotYet() {
  return (
    <p className={NOTE} data-testid="own-employees-not-yet">
      Employees of your own wait until it is settled which owner account is the operator.{" "}
      <Link to="/settings/calendar" className="text-[var(--accent)] underline underline-offset-2">Choose it in Settings → Calendar</Link>.
    </p>
  )
}

function Form({ employee, busy, error, onSave, onCancel }: {
  employee?: OwnEmployeeWire
  busy: boolean
  error: string | null
  onSave: (fields: OwnEmployeeFields) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(employee?.displayName ?? "")
  const [persona, setPersona] = useState(employee?.persona ?? "")
  const [chosen, setChosen] = useState<SelectorValue>({ engine: employee?.engine, model: employee?.model ?? undefined })
  const ids = useId()
  const ready = name.trim() !== "" && persona.trim() !== ""
  const submit = () => {
    if (!ready || busy) return
    const fields: OwnEmployeeFields = {}
    if (name.trim() !== (employee?.displayName ?? "")) fields.displayName = name.trim()
    if (persona !== (employee?.persona ?? "")) fields.persona = persona
    if (chosen.engine && chosen.engine !== employee?.engine) fields.engine = chosen.engine
    if (chosen.model && chosen.model !== (employee?.model ?? undefined)) fields.model = chosen.model
    onSave(fields)
  }
  return (
    <form className="flex flex-col gap-2.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5" data-testid="own-employee-form" onSubmit={(event) => { event.preventDefault(); submit() }}>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-name`} className={LABEL}>Name</label>
        <Input id={`${ids}-name`} className="max-md:h-11" value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-does`} className={LABEL}>What it does</label>
        <Textarea id={`${ids}-does`} rows={4} value={persona} onChange={(event) => setPersona(event.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <span className={LABEL}>Engine and model</span>
        <div><ModelSelectorRow mode="new" value={chosen} onChange={setChosen} /></div>
      </div>
      {error && <p role="alert" className={ERROR} data-testid="own-employee-error">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !ready}>{employee ? "Save" : "Add"}</Button>
      </div>
    </form>
  )
}

function Row({ employee, busy, onChange, onRemove }: {
  employee: OwnEmployeeWire
  busy: boolean
  onChange: () => void
  onRemove: () => void
}) {
  return (
    <li data-testid={`own-employee-${employee.name}`} className="flex flex-col gap-1.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <EmployeeAvatar name={employee.name} size={28} />
        <div className="min-w-32 flex-1">
          <div className="truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{employee.displayName}</div>
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
            {engineDisplayName(employee.engine)} · {modelText(employee)}
          </div>
        </div>
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Change ${employee.displayName}`} onClick={onChange}>Change</Button>
        <RemoveControl name={employee.displayName} isSelf={false} busy={busy} onRemove={onRemove} question={`Remove ${employee.displayName}? Its chats stay, and a Todo it holds stays as it is.`} />
      </div>
      {employee.changedOutside && (
        <details className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          <summary className="cursor-pointer">Changed outside the app</summary>
          {employee.file && (
            <div className="mt-1 flex flex-col gap-0.5">
              <span>{engineDisplayName(employee.file.engine)} · {employee.file.model ?? "Follows the default model"}</span>
              <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{employee.file.persona}</span>
            </div>
          )}
        </details>
      )}
    </li>
  )
}

/** Those lent to the board before it had employees of its own: they keep what they could read, and can be taken off. */
function AddedBefore({ names, busy, onRemove }: { names: readonly string[]; busy: boolean; onRemove: (name: string) => void }) {
  const org = useOrg()
  if (names.length === 0) return null
  const nameOf = (name: string) => org.data?.employees.find((one) => one.name === name)?.displayName ?? slugTitle(name)
  return (
    <section aria-label="Added before" className="mt-5" data-testid="added-before">
      <h3 className={HEADING}>Added before</h3>
      <p className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Lent to this board before it had employees of its own. They keep what they could read, are never given your Todos, and can be removed.
      </p>
      <ul className="flex flex-col gap-2">
        {names.map((name) => (
          <li key={name} data-testid={`board-employee-${name}`} className="flex flex-wrap items-center gap-2.5 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5">
            <EmployeeAvatar name={name} size={28} />
            <span className="min-w-32 flex-1 truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{nameOf(name)}</span>
            <RemoveControl name={nameOf(name)} isSelf={false} busy={busy} onRemove={() => onRemove(name)} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The person's own employees, the form for them, and those added before. */
export function OwnEmployees() {
  const queryClient = useQueryClient()
  const list = useQuery({ queryKey: OWN_EMPLOYEES_KEY, queryFn: accountsApi.listOwnEmployees, retry: false })
  const [editing, setEditing] = useState<string | "new" | null>(null)
  const section = useRef<HTMLDivElement>(null)
  const adding = useRef<HTMLButtonElement>(null)
  const done = () => {
    setEditing(null)
    section.current?.focus()
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: OWN_EMPLOYEES_KEY })
  const save = useMutation({
    mutationFn: ({ name, fields }: { name: string | null; fields: OwnEmployeeFields }) =>
      name === null
        ? accountsApi.makeOwnEmployee({ displayName: "", persona: "", ...fields })
        : accountsApi.changeOwnEmployee(name, fields),
    onSuccess: async () => {
      await refresh()
      done()
    },
  })
  const remove = useMutation({
    mutationFn: (name: string) => accountsApi.removeOwnEmployee(name),
    onSuccess: async () => {
      await refresh()
      section.current?.focus()
    },
  })
  const intro = "They work for you and read only what you can. Removing one keeps its chats; a Todo it holds stays as it is."
  if (list.isPending) return <p className={NOTE}>Loading…</p>
  if (isUnsettled(list.error)) return <NotYet />
  if (list.isError) return <p role="alert" className={ERROR}>{accountsErrorText(list.error, "Couldn't load your employees.")}</p>
  const { employees, lent } = list.data
  const busy = save.isPending || remove.isPending
  const form = (name: string | null, employee?: OwnEmployeeWire) => (
    <Form
      employee={employee}
      busy={busy}
      error={save.isError ? (isUnsettled(save.error) ? "Choose which owner account is the operator first." : accountsErrorText(save.error)) : null}
      onSave={(fields) => (name !== null && Object.keys(fields).length === 0 ? setEditing(null) : save.mutate({ name, fields }))}
      onCancel={() => { save.reset(); setEditing(null); if (name === null) adding.current?.focus() }}
    />
  )
  return (
    <div ref={section} tabIndex={-1} className="outline-none" data-testid="own-employees" role="group" aria-label="Your employees">
      <h3 className={HEADING}>Your employees</h3>
      <p className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{intro}</p>
      {employees.length === 0 && editing === null && <p className={NOTE}>You have none yet.</p>}
      <ul className="flex flex-col gap-2">
        {employees.map((employee) => editing === employee.name ? <li key={employee.name}>{form(employee.name, employee)}</li> : (
          <Row key={employee.name} employee={employee} busy={busy} onChange={() => { save.reset(); setEditing(employee.name) }} onRemove={() => remove.mutate(employee.name)} />
        ))}
      </ul>
      {remove.isError && <p role="alert" className={`mt-2 ${ERROR}`}>{accountsErrorText(remove.error)}</p>}
      {editing === "new" ? <div className="mt-2">{form(null)}</div> : (
        <div className="mt-2">
          <Button ref={adding} variant="secondary" disabled={editing !== null} onClick={() => { save.reset(); setEditing("new") }}>Add an employee</Button>
        </div>
      )}
      <AddedBefore names={lent} busy={busy} onRemove={(name) => remove.mutate(name)} />
    </div>
  )
}
