import type { CalendarConfigWire, CapWire } from "@/lib/calendar-config-api"
import { FieldBlock, Section } from "../../shared"
import { TypedNumberRow } from "./rows"

/** The instance's limits and how to change them: the operator's alone. */
export interface InstanceLimits {
  /** As config.yaml sets them; undefined where it leaves the gateway's own default. */
  runsPerDay?: number
  monthlyUsd?: number
  concurrency: number
  onChange: (change: { runsPerDay?: number; monthlyUsd?: number; concurrency?: number }) => void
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
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[var(--fill-secondary)]">
        <div className={`h-full rounded-full ${full ? "bg-[var(--system-red)]" : "bg-[var(--accent)]"}`} style={{ width: `${percent}%` }} />
      </div>
      <p className={`text-[length:var(--text-caption1)] ${full ? "text-[var(--danger-soft-foreground)]" : "text-[var(--text-tertiary)]"}`}>{full ? reached : next}</p>
    </FieldBlock>
  )
}

/** What the calendar's runs have used of the operator's limits (FR-058), in their units, and what a full one does. */
export function RunLimits({ caps, limits }: { caps: CalendarConfigWire["caps"]; limits?: InstanceLimits }) {
  const { runsPerDay, monthlyUsd } = caps
  return (
    <Section title="Run limits">
      <Usage
        label="Runs today"
        cap={runsPerDay}
        say={`${runsPerDay.used} of ${runsPerDay.limit} runs`}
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
      {limits && (
        <>
          <TypedNumberRow label="Runs a day" hint="For each person" unit="runs" min={1} whole value={limits.runsPerDay ?? runsPerDay.limit} onChange={(value) => limits.onChange({ runsPerDay: value })} />
          <TypedNumberRow label="Cost a month" hint="For each person" unit="USD" min={0} whole={false} value={limits.monthlyUsd ?? monthlyUsd.limit} onChange={(value) => limits.onChange({ monthlyUsd: value })} />
          <TypedNumberRow label="Runs at once" hint="For everyone together" unit="runs" min={1} whole value={limits.concurrency} onChange={(value) => limits.onChange({ concurrency: value })} />
        </>
      )}
    </Section>
  )
}
