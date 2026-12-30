/* The panel behind each filter: the same one in a popover, in the folded Filters menu and in the phone's sheet. */
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { useOrg } from "@/hooks/use-employees"
import { useOperatorSelf } from "@/hooks/use-operator-self"
import { usePersonChoices } from "@/hooks/use-person-choices"
import { useMember } from "@/hooks/use-principal"
import { useProjectList } from "@/hooks/use-projects"
import { slugTitle } from "@/lib/department-name"
import type { MemoryStoreWire, MemoryWho } from "@/lib/memory-api"
import { useOperatorAccount } from "@/routes/calendar/use-calendar"
import { OPERATOR_ASSIGNEE } from "@/routes/todos/util"
import { ChoiceList, type Choice } from "./choice-list"
import { MAX_PROJECTS, withSource, type MemoryFilters, type StrengthBand } from "./filters"
import { STRENGTH, unseenWriter, whoName } from "./labels"
import { StrengthBars } from "./state-mark"

export interface PanelProps {
  filters: MemoryFilters
  onChange: (next: MemoryFilters) => void
}

const ANY = ""

export function KindPanel({ filters, onChange }: PanelProps) {
  return (
    <ChoiceList
      label="Kind" autoFocus selected={filters.kind ?? ANY}
      choices={[{ value: ANY, label: "Any" }, { value: "fact", label: "Fact", hint: "Stays true" }, { value: "log", label: "Log", hint: "Records what happened" }]}
      onPick={(value) => onChange({ ...filters, kind: value === "fact" || value === "log" ? value : null })}
    />
  )
}

export function StrengthPanel({ filters, onChange }: PanelProps) {
  const choices: Choice[] = [
    { value: ANY, label: "Any", hint: "Every live entry" },
    ...STRENGTH.map((band) => ({ value: band.band, label: band.word, hint: band.hint, lead: <StrengthBars bars={band.bars} /> })),
  ]
  return (
    <ChoiceList label="Strength" autoFocus selected={filters.strength ?? ANY} choices={choices}
      onPick={(value) => onChange({ ...filters, strength: value ? (value as StrengthBand) : null })} />
  )
}

function WriterList({ filters, onChange, known }: PanelProps & { known: ReadonlyMap<string, string> }) {
  const choices: Choice[] = [...known].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))
  // A writer the address names and nothing here does stays listed, so that it can be seen and cleared.
  if (filters.writer && !known.has(filters.writer)) choices.unshift({ value: filters.writer, label: unseenWriter(filters.writer) })
  return (
    <ChoiceList label="Writer" search="Search writers" autoFocus selected={filters.writer ?? ANY}
      choices={[{ value: ANY, label: "Anyone" }, ...choices]} onPick={(value) => onChange({ ...filters, writer: value || null })} />
  )
}

type WriterProps = PanelProps & { seen: ReadonlyMap<string, MemoryWho> }

const seenNames = (seen: ReadonlyMap<string, MemoryWho>) => new Map([...seen].map(([id, who]) => [id, whoName(who)]))

/**
 * The accounts that write as `@operator`, so are not offered under their own id: every owner until one is confirmed as
 * the operator, then that one alone, which `named` then is. Which it is takes the operator-account read. Until that
 * answers, and where it cannot (there is none with the calendar off), no owner is offered: the choice might find nothing.
 */
function useOperatorAccounts(asked: boolean): { accounts: readonly { id: string }[]; named: string | null } {
  const { data } = useOperatorAccount(asked)
  const { owners } = useOperatorSelf()
  if (!data) return { accounts: owners, named: null }
  const accounts = data.confirmed ? data.choices.filter((each) => each.id === data.accountId) : data.choices
  return { accounts, named: accounts.length === 1 ? accounts[0]!.displayName : null }
}

/** The operator may be offered every agent and person, beside whoever wrote what is loaded. */
function OperatorWriterPanel({ filters, onChange, seen }: WriterProps) {
  const org = useOrg()
  const { people, asked } = usePersonChoices(null, true)
  const own = useOperatorAccounts(asked)
  const known = seenNames(seen)
  for (const employee of org.data?.employees ?? []) known.set(employee.name, employee.displayName || employee.name)
  for (const person of people) if (!own.accounts.some((each) => each.id === person.id)) known.set(`user:${person.id}`, person.displayName)
  // Always offered, and once: with one account behind it, its name is what that person looks for.
  known.set(OPERATOR_ASSIGNEE, own.named === null ? "Operator" : `Operator (${own.named})`)
  return <WriterList filters={filters} onChange={onChange} known={known} />
}

/** A board member is offered only who wrote what they have been shown: no list of agents or people of its own. */
export function WriterPanel(props: WriterProps) {
  return useMember() ? <WriterList filters={props.filters} onChange={props.onChange} known={seenNames(props.seen)} /> : <OperatorWriterPanel {...props} />
}

export function ProjectPanel({ filters, onChange, stores, touch }: PanelProps & { stores: readonly MemoryStoreWire[]; touch: boolean }) {
  const projects = useProjectList()
  const [text, setText] = useState("")
  const needle = text.trim().toLowerCase()
  const shown = projects.filter((project) => !needle || project.name.toLowerCase().includes(needle))
  const departments = [...new Set(shown.map((project) => project.department))]
  const chosen = new Set(filters.projects)
  const toggle = (ref: string) => {
    const next = chosen.has(ref) ? filters.projects.filter((other) => other !== ref) : [...filters.projects, ref].slice(0, MAX_PROJECTS)
    onChange({ ...filters, projects: next })
  }
  const departmentName = (slug: string) => stores.find((store) => store.id === `board:${slug}`)?.name ?? slugTitle(slug)
  return (
    <div className="mem-pick">
      <Input type="search" aria-label="Search projects" placeholder="Search projects" autoFocus value={text} onChange={(event) => setText(event.target.value)} />
      <div className="mem-pick__list">
        {departments.map((department) => (
          <div key={department} role="group" aria-label={departmentName(department)}>
            <p className="mem-pick__head" aria-hidden>{departmentName(department)}</p>
            {shown.filter((project) => project.department === department).map((project) => (
              <label key={project.id} className="mem-opt">
                <Checkbox checked={chosen.has(project.ref)} onChange={() => toggle(project.ref)} />
                <span className="mem-opt__t"><span className="mem-opt__n">{project.name}</span></span>
              </label>
            ))}
          </div>
        ))}
        {shown.length === 0 && <p className="mem-pick__none">{projects.length === 0 ? "No projects yet." : "No match."}</p>}
      </div>
      {/* The sheet has a Clear of its own under every panel. */}
      {!touch && filters.projects.length > 0 && <Button variant="link" size="sm" className="self-start" onClick={() => onChange({ ...filters, projects: [] })}>Clear projects</Button>}
    </div>
  )
}

/** One box for a Todo's id or a session's: the filter is set when it is submitted, not as it is typed. */
export function SourcePanel({ filters, onChange, onDone }: PanelProps & { onDone: () => void }) {
  const current = filters.todo ?? filters.session ?? ""
  const [text, setText] = useState(current)
  const id = useId()
  return (
    <form className="mem-pick" onSubmit={(event) => { event.preventDefault(); onChange(withSource(filters, text)); onDone() }}>
      <label htmlFor={id} className="mem-pick__head">Todo or session</label>
      <Input id={id} autoFocus value={text} placeholder="SUP-12, or a session id" autoComplete="off" spellCheck={false} onChange={(event) => setText(event.target.value)} />
      <div className="mem-pick__acts">
        {current && <Button type="button" variant="ghost" size="sm" onClick={() => { onChange(withSource(filters, "")); onDone() }}>Clear</Button>}
        <Button type="submit" size="sm">Show entries</Button>
      </div>
    </form>
  )
}
