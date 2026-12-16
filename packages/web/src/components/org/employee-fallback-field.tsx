import { useEffect, useRef } from "react"
import type { FallbackChainSubject } from "@hundredfold/fallback-chain-wire"
import { ChainFlowDisclosure } from "@/components/fallback/chain-flow-disclosure"
import { resolveForFlow } from "@/components/fallback/resolve-links"
import { useModelRegistry } from "@/hooks/use-model-registry"
import { useFallbackChains } from "@/hooks/use-fallback-chains"
import { opencodeAvailable } from "@/components/chat/opencode-accounts"
import { useDeclaredOpencodeAccounts } from "@/components/chat/use-opencode-accounts"
import type { Employee, EmployeeUpdate } from "@/lib/api"
import { engineDisplayName } from "@/lib/engine-names"
import { revealElement } from "@/lib/reveal-element"
import { ChainEditor } from "@/routes/settings/engines/chain-editor"
import { isGroupItem, type ChainItem, type OpencodeAccountRef } from "@/routes/settings/engines/chain-links"
import { LegacyNotice } from "@/routes/settings/engines/chain-body"
import { SettingsSelect } from "@/routes/settings/shared"
import { chainBlocked, employeeChainOf, employeeSubject, fallbackFieldState, inheritedLabel, runningItems, sameChain, subjectProblems, type InheritedChain, type OwnChain } from "./employee-fallback"

export { employeeChainOf, sameChain }
export { refreshFallbackChains } from "@/hooks/use-fallback-chains"
/** What the editor adds to its PATCH. */
export type FallbackPatch = Pick<EmployeeUpdate, "fallback">

interface EmployeeFallbackFieldProps {
  employee: Employee
  /** The engine the employee runs on, as the editor now has it. */
  engine: string
  /** The model, as the editor now has it: the own target a link may not repeat. */
  model?: string
  /** The employee's own chain; null inherits. */
  value: ChainItem[] | null
  onChange: (next: ChainItem[] | null) => void
  /** Told whether the chain holds a problem, so the editor can refuse to save it. */
  onBlockedChange?: (blocked: boolean) => void
}

/** Said beside a system employee's chain: the control is not there, and this is why. */
export const LOCKED_NOTE = "Fallback for system employees is set by the gateway and can't be changed here."

/** The editor's labelled row for the chain, shaped like its other fields. A system employee's chain is the
 *  default's and cannot be set (the gateway refuses it), so it is shown, not offered. */
export function EmployeeFallbackRow({ locked, reveal = false, ...props }: EmployeeFallbackFieldProps & {
  locked?: boolean
  /** Scrolled to and focused: the editor was opened for this row. */
  reveal?: boolean
}) {
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => { if (reveal) revealElement(row.current) }, [reveal])
  return (
    <div ref={row} role="group" aria-label="Fallback chain" className="flex scroll-mt-16 flex-col gap-[var(--space-1)] outline-none" data-employee-fallback-row={locked ? "locked" : undefined}>
      {locked ? (
        <>
          <span data-employee-fallback-locked className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            {LOCKED_NOTE}
          </span>
          <EmployeeFallbackSummary employee={props.employee} />
        </>
      ) : (
        <>
          <span className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">
            Fallback chain
          </span>
          <EmployeeFallbackField {...props} />
          <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            Where this employee&apos;s sessions go when its own target reaches a limit.
          </span>
        </>
      )}
    </div>
  )
}

/** Per link, where it came from: only a chain written in names has links that came from elsewhere. */
function originsOf(own: OwnChain | null): ("config" | "legacy")[] | undefined {
  return own?.expanded.map((expanded) => (expanded ? "legacy" : "config"))
}

const INHERIT = "inherit"
const CUSTOM = "custom"

/** Inherit or custom. Custom starts from the chain the default runs: until the gateway has said what that is it would start from nothing, which means no fallback at all, so it waits. */
function ChainChoice({ custom, ready, inherited, onChange }: {
  custom: boolean
  ready: boolean
  inherited: InheritedChain
  onChange: (next: ChainItem[] | null) => void
}) {
  return (
    <SettingsSelect
      value={custom ? CUSTOM : INHERIT}
      ariaLabel="Fallback chain"
      onChange={(choice) => { if (choice !== CUSTOM) onChange(null); else if (ready) onChange(inherited.links) }}
      options={[
        { value: INHERIT, label: `Use the default (from ${inherited.label})` },
        { value: CUSTOM, label: "Custom", disabled: !ready },
      ]}
    />
  )
}

/** The editor's fields, with the declared opencode accounts once they are read (until then none are claimed, so nothing is flagged). */
function chainFields<F extends object>(fields: F, opencode: readonly OpencodeAccountRef[] | undefined) {
  return opencode ? { ...fields, opencodeAccounts: opencode } : fields
}

/** "Use the default" or "Custom": the default's chain read-only, or the same rows an
 *  engine's chain has. Switching to Custom starts from the chain the default runs. */
export function EmployeeFallbackField({ employee, engine, model, value, onChange, onBlockedChange }: EmployeeFallbackFieldProps) {
  const { data: registry } = useModelRegistry()
  const { data: chains } = useFallbackChains(employee.name)
  const opencode = useDeclaredOpencodeAccounts(opencodeAvailable(registry))
  const { inherited, self, selves, shown, own, subject, changed, profiles, accounts, profileLabels } = fallbackFieldState(employee, engine, value, chains, { model, opencode })
  const blocked = chainBlocked(registry, own, selves, accounts, changed)
  useEffect(() => { onBlockedChange?.(blocked) }, [blocked, onBlockedChange])
  if (!registry) return null

  return (
    <div className="flex flex-col gap-[var(--space-1)]" data-employee-fallback>
      <ChainChoice custom={own !== null} ready={Boolean(chains)} inherited={inherited} onChange={onChange} />
      {own === null ? (
        <InheritedRows links={inherited.links} engine={engine} preview={inherited.preview} source={inherited.source} />
      ) : (
        <>
          {own.legacy && <LegacyNotice />}
          <ChainEditor
            chainName={`${employee.displayName || employee.name} chain`}
            ownEngine={engine}
            self={selves}
            where="fallback"
            links={own.links}
            expanded={own.expanded}
            fields={chainFields({ registry, profiles, knownProfiles: [...accounts.names], profileLabels, gatewayOnly: !employee.remoteHost }, opencode)}
            hostProblem={accounts.hostProblem}
            waitsAs={engineDisplayName(engine)}
            // The gateway's own sentences about the stored chain, only while it is the stored chain: once edited they describe what was.
            serverProblems={changed ? [] : subjectProblems(subject)}
            onChange={onChange}
          />
        </>
      )}
      {/* The gateway's reading is of the saved engine: an unsaved engine change draws its own target plain. */}
      {shown.length > 0 && <ChainFlowDisclosure links={resolveForFlow(self, shown, engine === employee.engine ? subject : undefined, originsOf(own), opencode)} startPick={engine === employee.engine ? subject?.startPick : undefined} />}
    </div>
  )
}

/** The default's chain as plain text: it is read here, and edited where it is written. */
function InheritedRows({ links, engine, preview, source }: { links: ChainItem[]; engine: string; preview: boolean; source?: InheritedChain["source"] }) {
  return (
    <>
      {links.length === 0 ? <NoFallback engine={engine} why={source === "none" ? "undeclared" : "default"} /> : <FallbackList links={links} />}
      {preview && <p data-chain-preview className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">(preview, until you save)</p>}
    </>
  )
}

/** Why there is no chain: the default has none, the employee set none, or its Claude profile is not a declared account. */
export const NO_FALLBACK_TEXT = {
  default: (engine: string) => `No fallback. ${engineDisplayName(engine)} waits for its own limit to reset.`,
  own: () => "No fallback (set for this employee).",
  undeclared: () => "No fallback: this employee's Claude profile is not a declared account. Declare it under engines.claude.accounts to give it a chain.",
} as const

/** Said where a chain would be, when there is none. */
function NoFallback({ engine, why }: { engine: string; why: keyof typeof NO_FALLBACK_TEXT }) {
  return <p data-no-fallback={why} className="m-0 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{NO_FALLBACK_TEXT[why](engine)}</p>
}

/** An ordered, read-only chain: the same words a row's label uses. */
export function FallbackList({ links }: { links: ChainItem[] }) {
  return (
    <ol data-fallback-list className="m-0 flex list-none flex-col gap-[var(--space-1)] p-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
      {links.map((link, i) => (
        <li key={i}>
          <span className="text-[var(--text-tertiary)] [font-variant-numeric:tabular-nums]">{i + 1}. </span>
          {isGroupItem(link)
            ? <>Balanced group: {link.group.map((m) => [engineDisplayName(m.engine), m.profile, m.model].filter(Boolean).join(" · ")).join(", ")}</>
            : [engineDisplayName(link.engine), link.profile, link.model].filter(Boolean).join(" · ")}
        </li>
      ))}
    </ol>
  )
}

/** Where the summary's chain comes from, as the gateway says, and why it may be empty. */
function summaryOrigin(subject: FallbackChainSubject, engine: string): { from: string; why: keyof typeof NO_FALLBACK_TEXT } {
  const source = subject.source ?? (subject.configured !== null ? "employee" : undefined)
  if (source === "employee") return { from: "custom", why: "own" }
  return { from: `the default (${inheritedLabel(source, subject.sourceId, engine)})`, why: source === "none" ? "undeclared" : "default" }
}

/** On the employee's detail card: the chain that would run, read-only, and where it comes from. */
export function EmployeeFallbackSummary({ employee }: { employee: Employee }) {
  const { data: chains } = useFallbackChains(employee.name)
  const subject = employeeSubject(chains, employee.name)
  const opencode = useDeclaredOpencodeAccounts(subject?.primary?.engine === "opencode")
  if (!subject) return null
  // What would run, so the resolved models: this is read, never written back.
  const links = runningItems(subject.effective)
  const { from, why } = summaryOrigin(subject, employee.engine)
  return (
    <div className="mt-[var(--space-4)]" data-employee-fallback-summary>
      <p className="m-0 mb-[var(--space-1)] text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">
        Fallback chain <span className="font-normal text-[var(--text-tertiary)]">· {from}</span>
      </p>
      {links.length === 0 ? <NoFallback engine={employee.engine} why={why} /> : <FallbackList links={links} />}
      {links.length > 0 && <ChainFlowDisclosure links={resolveForFlow(subject.primary ?? { engine: employee.engine }, links, subject, undefined, opencode)} startPick={subject.startPick} />}
    </div>
  )
}
