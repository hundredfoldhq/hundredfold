import { useId, useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ModelSelectorRow, type SelectorValue } from "@/components/chat/model-selector-row"
import { queryKeys } from "@/lib/query-keys"
import { accountsApi, AccountsError, type OwnEmployeeFields, type OwnEmployeeWire } from "@/lib/accounts-api"
import { engineDisplayName } from "@/lib/engine-names"
import { accountsErrorText } from "./errors"
import { RemoveControl } from "./remove-control"
import { HEADING } from "./share-support"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/* A person's own employees, on their personal board (spec 013, personal-department.md section 4; call C88): added, changed and
 * removed here and nowhere else, never by a session. The gateway decides who may: several owners that share the operator, and
 * a board member, are refused, and the section says why instead of offering a form that cannot work. */

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-tertiary)]"
const LABEL = "text-[12px] font-medium text-[var(--text-secondary)]"

export const OWN_EMPLOYEES_KEY = ["own-employees"] as const

/** What the model line says: the one its file names, or that it follows the default (never the alias a Claude chat loads with). */
export function modelText(employee: { model: string | null; runModel?: string | null }): string {
  if (employee.model) return employee.model
  return typeof employee.runModel === "string" ? `Follows the default model (${employee.runModel})` : "Follows the default model"
}

const isUnsettled = (error: unknown): boolean => error instanceof AccountsError && error.code === "operator_account_unset"

/** Where none may be made yet: several owners share the operator, and the setting that says which is theirs. */
function NotYet() {
  return (
    <p className={NOTE} data-testid="own-employees-not-yet">
      Agents of your own wait until it is settled which owner account is the operator.{" "}
      <Link to="/settings/calendar" className="text-[var(--accent)] underline underline-offset-2">Choose it in Settings → Calendar</Link>.
    </p>
  )
}

/** What an employee is as it stands, and nothing for one not made yet. */
function wasOf(employee?: EmployeeFormValue) {
  return { displayName: employee?.displayName ?? "", persona: employee?.persona ?? "", engine: employee?.engine, model: employee?.model ?? undefined }
}

/** Only what a change changed: an engine or model not chosen is left as it is. */
function changes(was: ReturnType<typeof wasOf>, text: { displayName: string; persona: string }, chosen: SelectorValue): OwnEmployeeFields {
  const fields: OwnEmployeeFields = {}
  if (text.displayName !== was.displayName) fields.displayName = text.displayName
  if (text.persona !== was.persona) fields.persona = text.persona
  if (chosen.engine && chosen.engine !== was.engine) fields.engine = chosen.engine
  if (chosen.model && chosen.model !== was.model) fields.model = chosen.model
  return fields
}

/** What a form needs of the employee it changes: a board member's has no department. */
export type EmployeeFormValue = Pick<OwnEmployeeWire, "name" | "displayName" | "persona" | "engine" | "model">

/** Where the engine and model are picked from. The owner's form uses the company's pickers; a board member's takes only what their owners ticked. */
export type EnginePicker = (props: { value: SelectorValue; onChange: (value: SelectorValue) => void; labelId: string }) => ReactNode

/** Whether the form can be saved: words in both, and where every field is needed to make one, an engine and a model too. */
function readyToSave(name: string, persona: string, chosen: SelectorValue, needsChoice: boolean): boolean {
  return name.trim() !== "" && persona.trim() !== "" && (!needsChoice || !!(chosen.engine && chosen.model))
}

/** What the pickers start on: the employee's own engine and model, or what a new one is given to start from. */
function startingChoice(employee: EmployeeFormValue | undefined, was: ReturnType<typeof wasOf>, initialChoice: SelectorValue | undefined): SelectorValue {
  return employee ? { engine: was.engine, model: was.model } : initialChoice ?? {}
}

/** The name and what-it-does form, for the person's own employees and a board member's alike: only the engine and model pickers differ. */
export function EmployeeForm({ employee, busy, error, onSave, onCancel, picker, needsChoice = false, initialChoice }: {
  employee?: EmployeeFormValue
  busy: boolean
  error: string | null
  onSave: (fields: OwnEmployeeFields) => void
  onCancel: () => void
  picker?: EnginePicker
  /** Every field is needed to make one: the engine and model too. */
  needsChoice?: boolean
  /** What a new one starts on, where it is not made on the company's defaults. */
  initialChoice?: SelectorValue
}) {
  const was = wasOf(employee)
  const [name, setName] = useState(was.displayName)
  const [persona, setPersona] = useState(was.persona)
  const [chosen, setChosen] = useState<SelectorValue>(startingChoice(employee, was, initialChoice))
  const ids = useId()
  const ready = readyToSave(name, persona, chosen, needsChoice)
  const submit = () => { if (ready && !busy) onSave(changes(was, { displayName: name.trim(), persona }, chosen)) }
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
        <span className={LABEL} id={`${ids}-engine`}>Engine and model</span>
        <div>{picker ? picker({ value: chosen, onChange: setChosen, labelId: `${ids}-engine` }) : <ModelSelectorRow mode="new" value={chosen} onChange={setChosen} />}</div>
      </div>
      {error && <InlineMessage level="error" data-testid="own-employee-error">{error}</InlineMessage>}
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
        <RemoveControl name={employee.displayName} isSelf={false} busy={busy} onRemove={onRemove} question={`Remove ${employee.displayName}? Its chats stay and it comes off its Todos. One it is working on now has to stop first.`} />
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

const INTRO = "They work for you and read only what you can. Removing one keeps its chats and takes it off its Todos; one it is working on now has to stop first."

const saveWords = (error: unknown): string =>
  (isUnsettled(error) ? "Choose which owner account is the operator first." : accountsErrorText(error))

/** Saving and removing, each followed by the list read again and the focus put back in the section. */
function useChanges(afterSave: () => void, afterRemove: () => void) {
  const queryClient = useQueryClient()
  // The roster the Todos' pickers read is told too, so that one made or removed here is offered, or not, at once.
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: OWN_EMPLOYEES_KEY }), queryClient.invalidateQueries({ queryKey: queryKeys.org.all })])
  const save = useMutation({
    mutationFn: ({ name, fields }: { name: string | null; fields: OwnEmployeeFields }) =>
      name === null
        ? accountsApi.makeOwnEmployee({ displayName: "", persona: "", ...fields })
        : accountsApi.changeOwnEmployee(name, fields),
    onSuccess: async () => { await refresh(); afterSave() },
  })
  const remove = useMutation({
    mutationFn: (name: string) => accountsApi.removeOwnEmployee(name),
    onSuccess: async () => { await refresh(); afterRemove() },
  })
  return { save, remove }
}

/** The person's own employees and the form for them. What was lent to the board before is the rest of the dialog's, which shows it after. */
export function OwnEmployees() {
  const list = useQuery({ queryKey: OWN_EMPLOYEES_KEY, queryFn: accountsApi.listOwnEmployees, retry: false })
  const [editing, setEditing] = useState<string | "new" | null>(null)
  const section = useRef<HTMLDivElement>(null)
  const adding = useRef<HTMLButtonElement>(null)
  const { save, remove } = useChanges(() => { setEditing(null); section.current?.focus() }, () => section.current?.focus())
  if (list.isPending) return <p className={NOTE}>Loading…</p>
  if (isUnsettled(list.error)) return <NotYet />
  if (list.isError) return <Banner level="error">{accountsErrorText(list.error, "Couldn't load your agents.")}</Banner>
  const employees = list.data
  const busy = save.isPending || remove.isPending
  const form = (name: string | null, employee?: OwnEmployeeWire) => (
    <EmployeeForm
      employee={employee}
      busy={busy}
      error={save.isError ? saveWords(save.error) : null}
      onSave={(fields) => (name !== null && Object.keys(fields).length === 0 ? setEditing(null) : save.mutate({ name, fields }))}
      onCancel={() => { save.reset(); setEditing(null); if (name === null) adding.current?.focus(); else section.current?.focus() }}
    />
  )
  return (
    <div ref={section} tabIndex={-1} className="outline-none" data-testid="own-employees" role="group" aria-label="Your agents">
      <h3 className={HEADING}>Your agents</h3>
      <p className="pb-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{INTRO}</p>
      {employees.length === 0 && editing === null && <p className={NOTE}>You have none yet.</p>}
      <ul className="flex flex-col gap-2">
        {employees.map((employee) => editing === employee.name ? <li key={employee.name}>{form(employee.name, employee)}</li> : (
          <Row key={employee.name} employee={employee} busy={busy} onChange={() => { save.reset(); setEditing(employee.name) }} onRemove={() => remove.mutate(employee.name)} />
        ))}
      </ul>
      {remove.isError && <InlineMessage level="error" className="mt-2">{accountsErrorText(remove.error)}</InlineMessage>}
      {editing === "new" ? <div className="mt-2">{form(null)}</div> : (
        <div className="mt-2">
          <Button ref={adding} variant="secondary" disabled={editing !== null} onClick={() => { save.reset(); setEditing("new") }}>Add an agent</Button>
        </div>
      )}
    </div>
  )
}
