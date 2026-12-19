import { useId, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { accountsErrorText, formatWhen } from "@/components/people/errors"
import { accountsApi, type EmployeeAllowanceInput, type EmployeeAllowanceViewWire, type PersonWire } from "@/lib/accounts-api"
import { engineDisplayName } from "@/lib/engine-names"
import { SettingsSelect } from "../shared"
import { EmployeeUse, money } from "./person-employee-use"
import { allowanceKey, employeeUseKey } from "./use-people"
import { ERROR, NOTE, SUBHEAD } from "./styles"

/* A board member's own employees, on their row in People (spec 013, personal-department.md section 6; calls C96 and C97): whether they are
 * allowed, what a month may cost, which engines, models and account they run on, and how they are used. Owners only. An owner is told
 * who uses what and what it costs, never what is said, a title, the persona or which Todo. */

const USUAL_ACCOUNT = "__usual__"

type Draft = { limit: string; engines: string[]; models: string[]; account: string }

/** What the form starts from: what is allowed now, or nothing at all: the limit has no figure filled in. */
function draftOf(view: EmployeeAllowanceViewWire): Draft {
  const allowed = view.allowance
  return { limit: allowed ? String(allowed.limitUsd) : "", engines: allowed?.engines ?? [], models: allowed?.models ?? [], account: allowed?.account ?? USUAL_ACCOUNT }
}

/** The limit as the gateway takes it: dollars, 0 or more. Anything else is not yet something to send. */
function limitOf(text: string): number | undefined {
  if (text.trim() === "") return undefined
  const dollars = Number(text)
  return Number.isFinite(dollars) && dollars >= 0 ? dollars : undefined
}

const toggled = (list: string[], value: string): string[] => (list.includes(value) ? list.filter((one) => one !== value) : [...list, value])

/** Past this many models in a group, a box to narrow the list shows above it: opencode's catalogue runs to hundreds. */
const FILTER_FROM = 12

function Ticks({ label, options, ticked, onToggle, name, note }: { label: string; options: { value: string; label: string }[]; ticked: string[]; onToggle: (value: string) => void; name: string; note?: string }) {
  const [filter, setFilter] = useState("")
  const filterId = useId()
  const needle = filter.trim().toLowerCase()
  // What is ticked stays on the list whatever the box says, so that nothing allowed is ever out of sight.
  const shown = needle === "" ? options : options.filter((option) => ticked.includes(option.value) || option.label.toLowerCase().includes(needle))
  return (
    <fieldset className="flex flex-col gap-1.5" data-testid={`allowance-${name}`}>
      <legend className={SUBHEAD}>{label}</legend>
      {note && <p className={NOTE}>{note}</p>}
      {options.length > FILTER_FROM && (
        <>
          <label htmlFor={filterId} className="sr-only">Filter {label.toLowerCase()}</label>
          <Input id={filterId} type="search" value={filter} placeholder={`Filter ${options.length} models`} className="min-h-[40px] sm:w-[260px] md:min-h-0" onChange={(event) => setFilter(event.target.value)} />
        </>
      )}
      <div className={`flex flex-col gap-0.5 overflow-y-auto ${options.length > FILTER_FROM ? "max-h-[260px]" : "max-h-[168px]"}`}>
        {shown.map((option) => (
          <label key={option.value} className="flex min-h-9 items-center gap-2 rounded-[var(--radius-sm)] px-1 text-[length:var(--text-footnote)] text-[var(--text-primary)] max-md:min-h-11">
            <Checkbox checked={ticked.includes(option.value)} onChange={() => onToggle(option.value)} />
            <span className="[overflow-wrap:anywhere]">{option.label}</span>
          </label>
        ))}
        {options.length > 0 && shown.length === 0 && <p className={NOTE}>No model matches.</p>}
      </div>
    </fieldset>
  )
}

/**
 * The models an owner may tick, under the engine each runs on. A model ticked earlier that the gateway no longer offers (opencode dropped
 * it, or could not be asked) is listed too, so that it can be seen and unticked: saving it again is the gateway's to refuse, in words.
 */
function modelGroups(choices: EmployeeAllowanceViewWire["choices"], ticked: string[]): { engine: string; models: string[]; note?: string }[] {
  const offered = choices.modelsByEngine ?? { claude: choices.models }
  const kept = new Set(Object.values(offered).flat())
  const unoffered = (engine: string) => ticked.filter((model) => !kept.has(model) && (model.includes("/") ? engine === "opencode" : engine === "claude"))
  return choices.engines.flatMap((engine) => {
    const models = [...(offered[engine] ?? []), ...unoffered(engine)]
    const unread = engine === "opencode" && !choices.opencodeCatalogue
    if (models.length === 0 && !unread) return []
    return [{ engine, models, ...(unread ? { note: "opencode's list of models could not be read just now, so none can be offered. Try again once opencode is available." } : {}) }]
  })
}

/** Saving and turning off, each followed by the allowance and the use read again. */
function useAllowanceWrites(person: PersonWire) {
  const queryClient = useQueryClient()
  const refresh = async () => {
    await Promise.all([queryClient.invalidateQueries({ queryKey: allowanceKey(person.id) }), queryClient.invalidateQueries({ queryKey: employeeUseKey(person.id) })])
  }
  const save = useMutation({ mutationFn: (input: EmployeeAllowanceInput) => accountsApi.putEmployeeAllowance(person.id, input), onSuccess: refresh })
  const off = useMutation({ mutationFn: () => accountsApi.turnOffEmployees(person.id), onSuccess: refresh })
  return { save, off, error: save.isError ? save.error : off.isError ? off.error : null }
}

/** What the button says: allow them, turn them on again, or save what changed. */
const saveLabel = (view: EmployeeAllowanceViewWire): string => (view.allowance?.on ? "Save" : view.allowance ? "Turn on" : "Allow their employees")

function AllowanceForm({ person, view }: { person: PersonWire; view: EmployeeAllowanceViewWire }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(view))
  const limitId = useId()
  const { save, off, error } = useAllowanceWrites(person)
  const limit = limitOf(draft.limit)
  const ready = limit !== undefined && draft.engines.length > 0 && draft.models.length > 0
  const submit = () => {
    if (!ready || limit === undefined || save.isPending) return
    save.mutate({ limitUsd: limit, engines: draft.engines, models: draft.models, account: draft.account === USUAL_ACCOUNT ? null : draft.account })
  }
  const accounts = [{ value: USUAL_ACCOUNT, label: "The usual account" }, ...view.choices.accounts.map((key) => ({ value: key, label: key }))]
  return (
    <form className="flex flex-col gap-3" data-testid={`allowance-form-${person.id}`} onSubmit={(event) => { event.preventDefault(); submit() }}>
      <div className="flex flex-col gap-1 sm:w-[220px]">
        <label htmlFor={limitId} className={SUBHEAD}>Monthly limit, in dollars</label>
        <Input
          id={limitId} type="number" inputMode="decimal" min={0} step="any" value={draft.limit} placeholder="Required"
          className="min-h-[40px] md:min-h-0" onChange={(event) => setDraft({ ...draft, limit: event.target.value })}
        />
        <p className={NOTE}>Their chats, their Todo work and their scheduler runs count together. 0 stops them.</p>
      </div>
      <Ticks name="engines" label="Engines they may use" options={view.choices.engines.map((engine) => ({ value: engine, label: engineDisplayName(engine) }))}
        ticked={draft.engines} onToggle={(engine) => setDraft({ ...draft, engines: toggled(draft.engines, engine) })} />
      {modelGroups(view.choices, draft.models).map((group) => (
        <Ticks key={group.engine} name={`models-${group.engine}`} label={`${engineDisplayName(group.engine)} models they may use`} options={group.models.map((model) => ({ value: model, label: model }))}
          ticked={draft.models} onToggle={(model) => setDraft({ ...draft, models: toggled(draft.models, model) })} {...(group.note ? { note: group.note } : {})} />
      ))}
      <div className="flex flex-col gap-1 sm:w-[260px]">
        <span className={SUBHEAD}>The account they run on</span>
        <SettingsSelect ariaLabel={`Account for ${person.displayName}'s employees`} value={draft.account} onChange={(account) => setDraft({ ...draft, account })} options={accounts} />
      </div>
      {error && <p role="alert" data-testid={`allowance-error-${person.id}`} className={ERROR}>{accountsErrorText(error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!ready || save.isPending}>{save.isPending ? "Saving…" : saveLabel(view)}</Button>
        {view.allowance?.on && <Button type="button" size="sm" variant="secondary" disabled={off.isPending} onClick={() => off.mutate()}>Turn off</Button>}
      </div>
    </form>
  )
}

/** The month so far, as the one count says it, and what stops their next turn, if anything. */
function Month({ view }: { view: EmployeeAllowanceViewWire }) {
  const { month, allowance } = view
  return (
    <div className="flex flex-col gap-1" data-testid="allowance-month">
      <p className={NOTE}>
        {money(month.costUsd)}{allowance ? ` of ${money(allowance.limitUsd)}` : ""} this month. It starts again {formatWhen(month.startsAgain)}.
      </p>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        Chats and Todo work {money(month.chatsCostUsd)} · scheduler runs {money(month.runsCostUsd)}
      </p>
      {month.hold && <p role="status" data-testid="allowance-hold" className="rounded-[var(--radius-md)] bg-warning-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]">{month.hold.message}</p>}
      {month.costUnknownTurns > 0 && <p className={NOTE}>{month.costUnknownTurns} turn{month.costUnknownTurns === 1 ? "" : "s"} cost nothing the gateway could count. Saving clears this.</p>}
    </div>
  )
}

function stateBadge(view: EmployeeAllowanceViewWire) {
  if (!view.allowance) return <Badge variant="secondary">Not allowed</Badge>
  return view.allowance.on ? <Badge variant="success">Allowed</Badge> : <Badge variant="warning">Turned off</Badge>
}

/** What an owner sees and does of a member's own employees. Never what is said, a title, the persona or which Todo. */
export function EmployeesPanel({ person }: { person: PersonWire }) {
  const allowance = useQuery({ queryKey: allowanceKey(person.id), queryFn: () => accountsApi.getEmployeeAllowance(person.id), retry: false })
  return (
    <div data-testid={`employees-${person.id}`} className="mt-3 flex flex-col gap-4">
      <section aria-label="Allowance" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={SUBHEAD}>Their employees</h3>
          {allowance.data && stateBadge(allowance.data)}
        </div>
        <p className={NOTE}>
          {person.displayName} may have employees of their own once you allow them here. They run on the company&rsquo;s engine account and can only use the gateway&rsquo;s own tools.
        </p>
        {allowance.isPending && <p className={NOTE}>Loading…</p>}
        {allowance.isError && <p role="alert" className={ERROR}>{accountsErrorText(allowance.error, "Couldn't load what is allowed.")}</p>}
        {allowance.data && (
          <>
            <Month view={allowance.data} />
            {/* The form is made from what is saved, and made again when what is saved changes under it. */}
            <AllowanceForm key={`${allowance.data.allowance?.allowedAt ?? "none"}:${allowance.data.allowance?.on}`} person={person} view={allowance.data} />
          </>
        )}
      </section>
      <EmployeeUse person={person} />
    </div>
  )
}
