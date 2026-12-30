import { useId, useState, type FormEvent } from "react"
import { Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { HeavyRule } from "@/lib/api-work-grants"
import { Section } from "../shared"
import type { HeavyAdd } from "./values"

interface HeavyProps {
  defaults: HeavyRule[]
  add: HeavyAdd[]
  remove: string[]
  onAdd: (rules: HeavyAdd[]) => void
  onRemove: (matches: string[]) => void
}

const said = (rule: HeavyRule) =>
  [rule.cpus ? `${rule.cpus} CPUs` : null, rule.runMinutes ? `${rule.runMinutes} minutes` : null].filter(Boolean).join(", ")

const ROW = "flex min-h-[52px] items-center justify-between gap-3 border-t border-[var(--separator)] py-2 first:border-t-0"
const MATCH = "min-w-0 break-all font-[family-name:var(--font-code)] text-[length:var(--text-footnote)] text-[var(--text-primary)]"
const NOTE = "block text-[length:var(--text-caption1)] text-[var(--text-tertiary)]"

const count = (text: string) => {
  const number = Number(text)
  return Number.isInteger(number) && number > 0 ? number : null
}

function AddRule({ onAdd }: { onAdd: (rule: HeavyAdd) => void }) {
  const [match, setMatch] = useState("")
  const [cpus, setCpus] = useState("")
  const [minutes, setMinutes] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const problemId = useId()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const words = match.trim().replace(/\s+/g, " ")
    if (!words) return setProblem("Name the command first.")
    if ((cpus && count(cpus) === null) || (minutes && count(minutes) === null)) return setProblem("CPUs and minutes are whole numbers above zero, or empty.")
    onAdd({ match: words, ...(cpus ? { cpus: count(cpus)! } : {}), ...(minutes ? { runMinutes: count(minutes)! } : {}) })
    setMatch("")
    setCpus("")
    setMinutes("")
    setProblem(null)
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t border-[var(--separator)] py-3">
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Command to add" aria-describedby={problem ? problemId : undefined} placeholder="make release" value={match} onChange={(event) => setMatch(event.target.value)} className="min-h-11 min-w-0 flex-[3_1_12rem] font-[family-name:var(--font-code)]" />
        <Input aria-label="CPUs for it" inputMode="numeric" placeholder="CPUs" value={cpus} onChange={(event) => setCpus(event.target.value)} className="min-h-11 w-20" />
        <Input aria-label="Longest it may run, in minutes" inputMode="numeric" placeholder="Minutes" value={minutes} onChange={(event) => setMinutes(event.target.value)} className="min-h-11 w-24" />
        <Button type="submit" variant="secondary" className="min-h-11">Add</Button>
      </div>
      {problem ? <p id={problemId} role="alert" className="text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">{problem}</p> : null}
    </form>
  )
}

/** The built-in list, folded away. Each can be taken away and put back. */
function Defaults({ defaults, remove, onRemove }: Pick<HeavyProps, "defaults" | "remove" | "onRemove">) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const toggle = (match: string) => onRemove(remove.includes(match) ? remove.filter((entry) => entry !== match) : [...remove, match])
  return (
    <div className="border-t border-[var(--separator)] py-2">
      <Button variant="ghost" className="min-h-11" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        {open ? "Hide" : "Show"} the {defaults.length} defaults{remove.length ? ` (${remove.length} taken away)` : ""}
      </Button>
      <ul id={listId} hidden={!open} aria-label="Default commands">
        {open ? defaults.map((rule) => {
          const off = remove.includes(rule.match)
          return (
            <li key={rule.match} className={ROW}>
              <span className={MATCH}>
                <span className={off ? "line-through opacity-60" : undefined}>{rule.match}</span>
                {said(rule) ? <span className={NOTE}>{said(rule)}</span> : null}
              </span>
              <Button variant="ghost" className="min-h-11" aria-label={`${off ? "Restore" : "Take away"} ${rule.match}`} onClick={() => toggle(rule.match)}>
                {off ? "Restore" : "Take away"}
              </Button>
            </li>
          )
        }) : null}
      </ul>
    </div>
  )
}

/** Which commands count as heavy: the defaults, what was added, and which defaults were taken away. */
export function HeavyCommands({ defaults, add, remove, onAdd, onRemove }: HeavyProps) {
  return (
    <Section title="Heavy commands">
      <p className="py-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
        A command that starts with these words is run under a grant. The longest match wins.
      </p>
      {add.length ? (
        <ul aria-label="Added commands">
          {add.map((rule) => (
            <li key={rule.match} className={ROW}>
              <span className={MATCH}>
                {rule.match}
                {said(rule) ? <span className={NOTE}>{said(rule)}</span> : null}
              </span>
              <Button variant="ghost" size="icon" className="size-11" aria-label={`Remove ${rule.match}`} onClick={() => onAdd(add.filter((entry) => entry.match !== rule.match))}>
                <Trash2 size={15} aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <AddRule onAdd={(rule) => onAdd([...add.filter((entry) => entry.match !== rule.match), rule])} />
      {defaults.length ? <Defaults defaults={defaults} remove={remove} onRemove={onRemove} /> : null}
    </Section>
  )
}
