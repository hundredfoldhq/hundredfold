import type { ReactNode } from "react"
import { TriangleAlert } from "@/components/ui/icon"
import type { CalendarConfigWire, CapWire, SpendWire } from "@/lib/calendar-config-api"
import { countOf } from "@/routes/calendar/runs/run-text"
import { FieldBlock, FieldRow, Section, SettingsSelect } from "../../shared"
import { SwitchRow, TypedNumberRow } from "./rows"

/** The instance's limits and how to change them: the operator's alone. */
export interface InstanceLimits {
  /** As config.yaml sets them; undefined where it leaves the gateway's own default. */
  runsPerDay?: number
  /** Undefined or null is no limit (call C74); 0 is a limit, which stops every run. */
  monthlyUsd?: number | null
  concurrency: number
  /** Whether runs may start on a model whose cost cannot be counted: as the gateway decides, which follows the monthly limit. */
  allowUnpricedModels: boolean
  onChange: (change: { runsPerDay?: number; monthlyUsd?: number | null; concurrency?: number; allowUnpricedModels?: boolean }) => void
}

const usd = (amount: number): string => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount)

/** The most a limit shown as a bar can be: the bar of a limit of 0 is full. */
const fillOf = ({ used, limit }: CapWire & { limit: number }): number => (limit > 0 ? Math.min(100, (used / limit) * 100) : 100)

function Usage({ label, cap, say, reached, next }: { label: string; cap: CapWire & { limit: number }; say: string; reached: string; next: string }) {
  const full = cap.used >= cap.limit
  return (
    <FieldBlock>
      <div className="flex flex-wrap items-baseline justify-between gap-x-[var(--space-3)]">
        <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{label}</span>
        <span className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{say}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[var(--fill-primary)]">
        <div className={`h-full rounded-full ${full ? "bg-[var(--system-red)]" : "bg-[var(--accent)]"}`} style={{ width: `${fillOf(cap)}%` }} />
      </div>
      <p className={`text-[length:var(--text-caption1)] ${full ? "text-[var(--danger-soft-foreground)]" : "text-[var(--text-tertiary)]"}`}>{full ? reached : next}</p>
    </FieldBlock>
  )
}

/** What has been spent when there is nothing to measure it against: no bar, since there is no whole for it to be a part of. */
function Unlimited({ label, used, perDay }: { label: string; used: number; perDay: CapWire }) {
  return (
    <FieldBlock>
      <div className="flex flex-wrap items-baseline justify-between gap-x-[var(--space-3)]">
        <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{label}</span>
        <span className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{usd(used)} so far, no limit</span>
      </div>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        No monthly limit stops scheduler runs. The limit on runs a day still does:
        {perDay.limit === null ? "" : ` ${perDay.used} of ${countOf(perDay.limit, "run")} today.`}
      </p>
    </FieldBlock>
  )
}

/** What a person's month came to in words: their runs, and their own employees' chats where there were any. */
export function spendWords(row: SpendWire): string {
  const parts = [countOf(row.runs, "run"), ...(row.chats ? [countOf(row.chats, "chat")] : [])]
  return `${parts.join(", ")}, ${usd(row.costUsd)}`
}

/** What each person has cost this month, their runs and their own employees' chats, and the runs whose cost is not known. */
function Spend({ rows, everyone }: { rows: readonly SpendWire[]; everyone: boolean }) {
  if (rows.length === 0) return null
  return (
    <FieldBlock>
      <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">
        {everyone ? "Spend this month, by person" : "Your spend this month"}
      </span>
      <ul aria-label="Spend this month" className="flex flex-col gap-[var(--space-1)]">
        {rows.map((row) => (
          <li key={row.owner} className="flex flex-wrap items-baseline justify-between gap-x-[var(--space-3)] text-[length:var(--text-footnote)]">
            <span className="min-w-0 break-words text-[var(--text-primary)]">{row.name}</span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {spendWords(row)}
              {row.costUnknownRuns > 0 && <span className="text-[var(--warning-soft-foreground)]"> · {countOf(row.costUnknownRuns, "run")}, cost not known</span>}
            </span>
          </li>
        ))}
      </ul>
    </FieldBlock>
  )
}

/** Runs are waiting for something the file cannot put right. The form stays usable. */
function Held({ why }: { why: ReactNode }) {
  return (
    <FieldBlock>
      <div role="alert" className="flex gap-[var(--space-2)] rounded-[var(--radius-md)] bg-danger-soft p-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
        <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
        <p className="min-w-0 break-words">{why}</p>
      </div>
    </FieldBlock>
  )
}

const NO_LIMIT = "none"
const A_LIMIT = "limit"
/** A limit chosen with nothing typed yet, which the person then edits. */
const FIRST_LIMIT_USD = 10

/** The monthly cost: no limit, or a number of dollars, and a clear way back to no limit. */
function MonthlyCostRow({ limits }: { limits: InstanceLimits }) {
  const { monthlyUsd, onChange } = limits
  const limited = monthlyUsd !== undefined && monthlyUsd !== null
  return (
    <>
      <FieldRow label="Cost a month" hint="For each person. No limit means runs are never stopped for what they cost">
        <SettingsSelect
          ariaLabel="Cost a month"
          value={limited ? A_LIMIT : NO_LIMIT}
          onChange={(choice) => onChange({ monthlyUsd: choice === A_LIMIT ? FIRST_LIMIT_USD : null })}
          options={[{ value: NO_LIMIT, label: "No limit" }, { value: A_LIMIT, label: "A limit" }]}
        />
      </FieldRow>
      {limited && (
        <TypedNumberRow label="Monthly limit" hint="0 stops every run" unit="USD" min={0} whole={false} value={monthlyUsd} onChange={(next) => onChange({ monthlyUsd: next })} />
      )}
    </>
  )
}

/** The operator's own controls. The unpriced-model switch shows only where the gateway holds such runs. */
function LimitControls({ caps, limits, holdsUnpriced }: { caps: CalendarConfigWire["caps"]; limits: InstanceLimits; holdsUnpriced: boolean }) {
  const { onChange } = limits
  return (
    <>
      <TypedNumberRow label="Runs a day" hint="For each person" unit="runs" min={1} whole value={limits.runsPerDay ?? caps.runsPerDay.limit ?? 1} onChange={(runsPerDay) => onChange({ runsPerDay })} />
      <MonthlyCostRow limits={limits} />
      {holdsUnpriced && (
        <SwitchRow
          label="Allow models without a known price"
          hint={limits.monthlyUsd === undefined || limits.monthlyUsd === null
            ? "Their cost can't be counted, so it is not in the month's spend. Turn this off to hold runs on such a model"
            : "Their cost can't be counted, so the monthly limit does nothing for them. The daily limit still applies"}
          checked={limits.allowUnpricedModels}
          disabled={false}
          onChange={(allowUnpricedModels) => onChange({ allowUnpricedModels })}
        />
      )}
      <TypedNumberRow label="Runs at once" hint="For everyone together" unit="runs" min={1} whole value={limits.concurrency} onChange={(concurrency) => onChange({ concurrency })} />
    </>
  )
}

/** What the calendar's runs have used of the operator's limits (FR-058), in their units, and what a full one does. */
export function RunLimits({ config, limits }: { config: Pick<CalendarConfigWire, "caps" | "runsHeld" | "warnings" | "spend">; limits?: InstanceLimits }) {
  const { caps, runsHeld, warnings, spend } = config
  const { runsPerDay, monthlyUsd } = caps
  return (
    <Section title="Run limits">
      {runsHeld && <Held why={<><span className="font-[var(--weight-semibold)]">Scheduler runs are on hold.</span> {runsHeld}</>} />}
      {warnings.map((warning) => <Held key={warning} why={`${warning}.`} />)}
      <Usage
        label="Runs today"
        cap={{ ...runsPerDay, limit: runsPerDay.limit ?? 0 }}
        say={`${runsPerDay.used} of ${countOf(runsPerDay.limit ?? 0, "run")}`}
        reached="Limit reached: no more scheduler runs until midnight in your time zone."
        next="When this is reached, no more scheduler runs start until midnight in your time zone."
      />
      {monthlyUsd.limit === null ? <Unlimited label="Cost this month" used={monthlyUsd.used} perDay={runsPerDay} /> : (
        <Usage
          label="Cost this month"
          cap={{ ...monthlyUsd, limit: monthlyUsd.limit }}
          say={`${usd(monthlyUsd.used)} of ${usd(monthlyUsd.limit)} (US dollars)`}
          reached="Limit reached: no more scheduler runs until the 1st of next month."
          next="When this is reached, no more scheduler runs start until the 1st of next month. A run already going finishes, so the total can end a little over."
        />
      )}
      <Spend rows={spend} everyone={limits !== undefined} />
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          Your calendar keeps working without runs: blocks are still placed and moved by your settings. Only the scheduler&apos;s own judgement waits.
          {!limits && " These limits are set by your operator."}
        </p>
      </FieldBlock>
      {limits && <LimitControls caps={caps} limits={limits} holdsUnpriced={runsHeld !== undefined} />}
    </Section>
  )
}
