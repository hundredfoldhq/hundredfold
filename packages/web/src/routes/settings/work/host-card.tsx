import { useState } from "react"
import { AlertTriangle } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import type { WorkBackend, WorkHost } from "@/lib/api-work-grants"
import { HostChip, StateBadge } from "@/routes/work/vocab"
import { DraftInput } from "../draft-input"
import { FieldBlock, FieldRow, SettingsSelect } from "../shared"
import { HostCheck } from "./host-check"
import { NumberSetting } from "./number-setting"
import { budgetOf, defaultFor, inForce, joinWords, splitWords, type Budget, type HostConfig, type NumberKey } from "./values"

const BACKENDS = [
  { value: "off", label: "Off" },
  { value: "enforced", label: "Held by this machine" },
  { value: "command", label: "Sent elsewhere by a command" },
]

const BACKEND_HINT = {
  off: "Nothing is limited or queued here.",
  enforced: "The machine itself holds grants and agent sessions to their limits.",
  command: "Agents are asked to use your command. They are not held to it.",
} as const

interface CardProps {
  host: string
  label: string
  config: HostConfig
  /** What the gateway last read from the host; absent for one only the file names. */
  live: WorkHost | undefined
  onChange: (key: keyof HostConfig, value: unknown) => void
}

interface Spec {
  key: NumberKey
  label: string
  hint: string
  min: 0 | 1
  /** A share of the host's CPUs, so it is bounded by them. */
  cpu?: boolean
}

const ENFORCED_NUMBERS: Spec[] = [
  { key: "grantCpus", label: "Grants", hint: "CPUs all grants share.", min: 1, cpu: true },
  { key: "grantSize", label: "One grant", hint: "CPUs a grant gets unless it asks for another number.", min: 1, cpu: true },
  { key: "sessionCpus", label: "Each agent session", hint: "CPUs one session may use outside a grant. 0 is no limit.", min: 0, cpu: true },
  { key: "sessionsCpus", label: "All agent sessions together", hint: "One shared limit for every session on this machine. 0 is no limit.", min: 0, cpu: true },
  { key: "containerCpus", label: "Containers", hint: "CPUs for the containers step below to give all containers. 0 is no limit.", min: 0, cpu: true },
]

const TIME_NUMBERS: Spec[] = [
  { key: "runMinutes", label: "Time limit for a grant", hint: "Used unless the command sets its own. Work that reaches it is stopped and the grant ends as timed out.", min: 1 },
  { key: "waitMinutes", label: "Longest a request waits", hint: "Then the agent is told to try again. It keeps its place if it asks again within ten minutes.", min: 1 },
]

const COMMAND_NUMBERS: Spec[] = [
  { key: "atOnce", label: "Grants at once", hint: "A limit agents are asked to keep to. It counts grants, not CPUs, and is not enforced. 0 or empty is no limit.", min: 0 },
  ...TIME_NUMBERS,
]

function Numbers({ specs, config, live, onChange }: { specs: Spec[] } & Pick<CardProps, "config" | "live" | "onChange">) {
  const cpus = live?.cpus ?? null
  return specs.map((spec) => {
    const held = live ? inForce(config, live.effective, live.gateways, spec.key, cpus) : null
    const fallback = defaultFor(spec.key, cpus)
    return (
      <NumberSetting
        key={spec.key}
        label={spec.label}
        hint={
          <>
            {spec.hint}
            {held !== null ? <b className="block text-[var(--warning-soft-foreground)]">In force: {held}. Another gateway sharing this machine asks for less.</b> : null}
          </>
        }
        value={config[spec.key] ?? null}
        fallback={fallback}
        min={spec.min}
        max={spec.cpu && cpus ? cpus : undefined}
        unit={spec.cpu ? (cpus ? `of ${cpus}` : "CPUs") : spec.key === "atOnce" ? "grants" : "minutes"}
        onChange={(value) => onChange(spec.key, value)}
      />
    )
  })
}

function Risk({ budget, cpus }: { budget: Budget; cpus: number }) {
  const over = budget.free < 0
  return (
    <p role="status" className="my-[var(--space-2)] flex gap-2 rounded-[var(--radius-md)] bg-warning-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]">
      <AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span>
        {over ? `${budget.parts.join(" + ")} = ${budget.promised} CPUs, more than the machine\u2019s ${cpus}. ` : ""}
        {budget.unbounded.includes("agent sessions") ? "Agent sessions have no limit. " : ""}
        The reserve is not guaranteed.
      </span>
    </p>
  )
}

/** What the numbers add up to against the host's CPUs: a warning, never a refusal. */
function Sum({ config, live }: Pick<CardProps, "config" | "live">) {
  if (!live?.cpus) return <p className="border-t border-[var(--separator)] py-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">This machine has not been read yet, so its CPU count and defaults are not known.</p>
  const budget = budgetOf(config, live.effective, live.cpus, live.containersLimited)
  if (budget.atRisk) return <Risk budget={budget} cpus={live.cpus} />
  return (
    <p className="border-t border-[var(--separator)] py-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      <b className="text-[var(--text-primary)]">Kept free: {budget.free} CPUs.</b> {[...budget.parts, budget.free].join(" + ")} = {live.cpus}.
      {budget.unbounded.length ? ` Not guaranteed while ${budget.unbounded.join(" and ")} are not limited.` : ""}
    </p>
  )
}

/** Why a command line cannot be saved. The gateway refuses each of these, and the whole save with it. */
function commandRefusal(text: string, needed: boolean): string | null {
  const words = splitWords(text)
  if (words === null) return "Not saved: a quote is left open."
  if (words.some((word) => !word.trim())) return "Not saved: a word is empty."
  return needed && words.length === 0 ? "Not saved: work sent elsewhere needs a command." : null
}

function CommandField({ config, onChange, held }: Pick<CardProps, "config" | "onChange"> & { held: boolean }) {
  return (
    <FieldBlock>
      <p className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">Command agents use</p>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">The work is added after it. Hundredfold does not provide this command.</p>
      <DraftInput
        value={joinWords(config.command ?? [])}
        placeholder="remote-run --pool build"
        refusal={(text) => commandRefusal(text, config.backend === "command")}
        onCommit={(text) => {
          const words = splitWords(text) ?? []
          // Asked again here: a field that goes with its text refused still hands it over, on the rule it first had.
          if (commandRefusal(text, config.backend === "command")) return
          onChange("command", words.length ? words : null)
        }}
        emptyNote={held ? "Not saved yet: this machine switches once you give the command." : "Needed before this machine can be used."}
      />
    </FieldBlock>
  )
}

const WARNING = "mb-[var(--space-2)] rounded-[var(--radius-md)] bg-warning-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]"

function CardHead({ label, read }: { label: string; read: WorkHost | undefined }) {
  const enforced = read?.backend === "enforced"
  return (
    <header className="flex flex-wrap items-center gap-2 pt-[var(--space-3)] pb-[var(--space-1)]">
      <h3 className="min-w-0 break-all font-[family-name:var(--font-code)] text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{label}</h3>
      {read && read.backend !== "off" ? <HostChip host={read} /> : null}
      <span className="flex-1" />
      {enforced && read.containersLimited === false ? (
        <Badge variant="warning">
          <AlertTriangle aria-hidden />
          <span className="chip__label">Containers not limited</span>
        </Badge>
      ) : null}
      {enforced && read.state === "ready" ? <StateBadge state="ready" /> : null}
    </header>
  )
}

function Uncovered({ count }: { count: number }) {
  const one = count === 1
  return (
    <p className={WARNING}>
      <b>{count} running {one ? "session is" : "sessions are"} not covered yet.</b> No limit applies until {one ? "it next starts" : "they next start"}.
    </p>
  )
}

/** What is true of the host now: why it does not work, who is not covered, and who else holds it. */
function Notes({ read }: { read: WorkHost }) {
  const trouble = read.state !== "ready" && read.state !== "off" ? read.reason : null
  return (
    <>
      {trouble ? <p className={WARNING}>{trouble}</p> : null}
      {read.uncovered ? <Uncovered count={read.uncovered} /> : null}
      {(read.gateways ?? 0) > 1 ? (
        <p className="pb-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{read.gateways} gateways share this machine. {read.backend === "command" ? "The smallest limit on grants at once is in force." : "The smallest of each CPU number is in force. For session and container CPUs, 0 means no limit and is not counted as the smallest."}</p>
      ) : null}
    </>
  )
}

type BodyProps = Pick<CardProps, "config" | "onChange"> & { read: WorkHost | undefined; held: boolean }

function EnforcedBody({ config, read, onChange }: BodyProps) {
  return (
    <>
      <Numbers specs={ENFORCED_NUMBERS} config={config} live={read} onChange={onChange} />
      <Sum config={config} live={read} />
      <Numbers specs={TIME_NUMBERS} config={config} live={read} onChange={onChange} />
    </>
  )
}

function CommandBody({ config, read, onChange, held }: BodyProps) {
  return (
    <>
      <CommandField config={config} onChange={onChange} held={held} />
      <Numbers specs={COMMAND_NUMBERS} config={config} live={read} onChange={onChange} />
      <p className="border-t border-[var(--separator)] py-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
        Hundredfold records when each run starts, ends and how it went. It cannot see that machine&rsquo;s CPU, so the Work page never shows it as measured or enforced.
      </p>
    </>
  )
}

const BODY = { off: null, enforced: EnforcedBody, command: CommandBody } as const

/**
 * The backend the card shows, and its writes. The gateway refuses "command" without a command, so that choice is
 * held here, unwritten, until there is one; the command is then written first.
 */
function useBackend(config: HostConfig, live: WorkHost | undefined, onChange: CardProps["onChange"]) {
  const [held, setHeld] = useState(false)
  const choose = (value: string) => {
    const wait = value === "command" && !config.command?.length
    setHeld(wait)
    if (!wait) onChange("backend", value)
  }
  const change: CardProps["onChange"] = (key, value) => {
    onChange(key, value)
    if (!held || key !== "command" || !value) return
    onChange("backend", "command")
    setHeld(false)
  }
  const backend: WorkBackend = held ? "command" : (config.backend ?? live?.backend ?? "off")
  return { backend, held, choose, change }
}

/** One machine: how its heavy work runs, its numbers, and what is true of it now. */
export function HostCard({ host, label, config, live, onChange }: CardProps) {
  const { backend, held, choose, change } = useBackend(config, live, onChange)
  // What the host last reported belongs to the backend it was read with.
  const read = live?.backend === backend ? live : undefined
  const Body = BODY[backend]
  return (
    <section aria-label={label} data-host={host} className="@container/card rounded-[var(--radius-lg)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-1)]">
      <CardHead label={label} read={read} />
      {read ? <Notes read={read} /> : null}
      <FieldRow label="How heavy work runs here" hint={BACKEND_HINT[backend]}>
        <SettingsSelect ariaLabel={`How heavy work runs on ${label}`} value={backend} options={BACKENDS} onChange={choose} />
      </FieldRow>
      {Body ? <Body config={config} read={read} held={held} onChange={change} /> : null}
      {Body && !held ? <HostCheck key={backend} host={host} label={label} /> : null}
    </section>
  )
}
