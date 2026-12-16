import type { ReactNode } from "react"
import { TriangleAlert } from "@/components/ui/icon"
import type { CalendarConfigWire, CapWire } from "@/lib/calendar-config-api"
import { countOf } from "@/routes/calendar/runs/run-text"
import { FieldBlock, Section } from "../../shared"
import { SwitchRow, TypedNumberRow } from "./rows"

/** The instance's limits and how to change them: the operator's alone. */
export interface InstanceLimits {
  /** As config.yaml sets them; undefined where it leaves the gateway's own default. */
  runsPerDay?: number
  monthlyUsd?: number
  concurrency: number
  /** Whether runs may start on a model whose cost cannot be counted. */
  allowUnpricedModels: boolean
  onChange: (change: { runsPerDay?: number; monthlyUsd?: number; concurrency?: number; allowUnpricedModels?: boolean }) => void
}

const usd = (amount: number): string => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount)

function Usage({ label, cap, say, reached, next }: { label: string; cap: CapWire; say: string; reached: string; next: string }) {
  const full = cap.used >= cap.limit
  const percent = cap.limit > 0 ? Math.min(100, (cap.used / cap.limit) * 100) : 100
  return (
    <FieldBlock>
      <div className="flex flex-wrap items-baseline justify-between gap-x-[var(--space-3)]">
        <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{label}</span>
        <span className="text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{say}</span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[var(--fill-primary)]">
        <div className={`h-full rounded-full ${full ? "bg-[var(--system-red)]" : "bg-[var(--accent)]"}`} style={{ width: `${percent}%` }} />
      </div>
      <p className={`text-[length:var(--text-caption1)] ${full ? "text-[var(--danger-soft-foreground)]" : "text-[var(--text-tertiary)]"}`}>{full ? reached : next}</p>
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

/** The operator's own controls. The unpriced-model switch shows only where the gateway holds such runs. */
function LimitControls({ caps, limits, holdsUnpriced }: { caps: CalendarConfigWire["caps"]; limits: InstanceLimits; holdsUnpriced: boolean }) {
  const { onChange } = limits
  return (
    <>
      <TypedNumberRow label="Runs a day" hint="For each person" unit="runs" min={1} whole value={limits.runsPerDay ?? caps.runsPerDay.limit} onChange={(runsPerDay) => onChange({ runsPerDay })} />
      <TypedNumberRow label="Cost a month" hint="For each person" unit="USD" min={0} whole={false} value={limits.monthlyUsd ?? caps.monthlyUsd.limit} onChange={(monthlyUsd) => onChange({ monthlyUsd })} />
      {holdsUnpriced && (
        <SwitchRow
          label="Allow models without a known price"
          hint="Their cost can't be counted, so the monthly limit does nothing for them. The daily limit still applies"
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
export function RunLimits({ config, limits }: { config: Pick<CalendarConfigWire, "caps" | "runsHeld" | "warnings">; limits?: InstanceLimits }) {
  const { caps, runsHeld, warnings } = config
  const { runsPerDay, monthlyUsd } = caps
  return (
    <Section title="Run limits">
      {runsHeld && <Held why={<><span className="font-[var(--weight-semibold)]">Scheduler runs are on hold.</span> {runsHeld}</>} />}
      {warnings.map((warning) => <Held key={warning} why={`${warning}.`} />)}
      <Usage
        label="Runs today"
        cap={runsPerDay}
        say={`${runsPerDay.used} of ${countOf(runsPerDay.limit, "run")}`}
        reached="Limit reached: no more scheduler runs until midnight in your time zone."
        next="When this is reached, no more scheduler runs start until midnight in your time zone."
      />
      <Usage
        label="Cost this month"
        cap={monthlyUsd}
        say={`${usd(monthlyUsd.used)} of ${usd(monthlyUsd.limit)} (US dollars)`}
        reached="Limit reached: no more scheduler runs until the 1st of next month."
        next="When this is reached, no more scheduler runs start until the 1st of next month. A run already going finishes, so the total can end a little over."
      />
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
