import { useEffect, useId, useState } from "react"
import { USAGE_FILTERS, USAGE_MAX_BUCKETS, USAGE_NONE, type UsageAnalytics, type UsageBucketSize, type UsageFilter } from "@hundredfold/usage-analytics-wire"
import { Input } from "@/components/ui/input"
import { OptionPills } from "@/components/ui/option-pills"
import { engineDisplayName } from "@/lib/engine-names"
import { MultiSelect, type ChoiceGroup, type ChoiceOption } from "./multi-select"
import { accountIndex, accountLabel, accountWithEngine } from "./names"
import {
  clearFilters,
  effectiveBucket,
  hasActiveFilters,
  isLocalDay,
  resolveRange,
  type RangePreset,
  type UsageRequest,
  type UsageView,
} from "./usage-view"

const FILTER_LABELS: Record<UsageFilter, string> = {
  engine: "Engine",
  account: "Account",
  model: "Model",
  employee: "Employee",
  department: "Department",
  source: "Source",
}

const RANGE_OPTIONS = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "custom", label: "Custom" },
]

const BUCKET_OPTIONS: { value: UsageBucketSize; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
]

const isValidRange = (from: string, to: string) => isLocalDay(from) && isLocalDay(to) && from <= to && effectiveBucket(from, to, "month") !== null

/** A range's two days as two date fields. A start after the end is not written to the address: it waits, with a hint. */
function CustomRange({ from, to, today, onCommit }: { from: string; to: string; today: string; onCommit: (from: string, to: string) => void }) {
  const [draft, setDraft] = useState({ from, to })
  const fromId = useId()
  const toId = useId()
  useEffect(() => setDraft({ from, to }), [from, to])
  const valid = isValidRange(draft.from, draft.to)
  const change = (next: { from: string; to: string }) => {
    setDraft(next)
    if (isValidRange(next.from, next.to)) onCommit(next.from, next.to)
  }
  return (
    <div className="flex flex-wrap items-end gap-x-[var(--space-3)] gap-y-[var(--space-2)]" data-testid="custom-range">
      <div className="min-w-[9.5rem] flex-1 sm:flex-none">
        <label htmlFor={fromId} className="mb-1 block text-[length:var(--text-caption1)] text-[var(--text-secondary)]">From</label>
        <Input id={fromId} type="date" className="h-11" max={today} value={draft.from} aria-invalid={!valid} onChange={(event) => change({ ...draft, from: event.target.value })} />
      </div>
      <div className="min-w-[9.5rem] flex-1 sm:flex-none">
        <label htmlFor={toId} className="mb-1 block text-[length:var(--text-caption1)] text-[var(--text-secondary)]">To</label>
        <Input id={toId} type="date" className="h-11" max={today} value={draft.to} aria-invalid={!valid} onChange={(event) => change({ ...draft, to: event.target.value })} />
      </div>
      {!valid ? (
        <p role="alert" className="basis-full text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">
          Pick a start on or before the end, no more than 33 years apart.
        </p>
      ) : null}
    </div>
  )
}

type Update = (change: (current: UsageView) => UsageView) => void

function RangeRow({ view, update, range }: { view: UsageView; update: Update; range: { from: string; to: string } }) {
  const rangeValue = view.range.kind === "custom" ? "custom" : view.range.preset
  const pick = (value: string): UsageView["range"] => (value === "custom" ? { kind: "custom", ...range } : { kind: "preset", preset: value as RangePreset })
  return (
    <div className="flex flex-wrap items-center gap-x-[var(--space-5)] gap-y-[var(--space-3)]">
      <OptionPills touch label="Date range" options={RANGE_OPTIONS} selected={rangeValue} onSelect={(value) => update((current) => ({ ...current, range: pick(value) }))} />
      <OptionPills touch label="Group by" options={BUCKET_OPTIONS} selected={view.bucket} onSelect={(value) => update((current) => ({ ...current, bucket: value as UsageBucketSize }))} />
    </div>
  )
}

function WidenedNote({ request }: { request: UsageRequest | null }) {
  if (!request?.widenedFrom) return null
  return (
    <p role="status" data-testid="bucket-widened" className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      Grouped by {request.bucket}, not {request.widenedFrom}: this range would pass {USAGE_MAX_BUCKETS} {request.widenedFrom}s.
    </p>
  )
}

const byLabel = (a: ChoiceOption, b: ChoiceOption) => Number(a.value === USAGE_NONE) - Number(b.value === USAGE_NONE) || a.label.localeCompare(b.label)

/**
 * The logins the account filter lists, under their engine. Each engine with more than one has a choice that picks them
 * all (one login is its own choice). What the address holds that the answer does not know is listed too, so it can be
 * unticked, under a heading of its own; `__none__`, the logins history cannot name, is last.
 */
export function accountChoices(options: UsageAnalytics["options"] | undefined, accounts: UsageAnalytics["accounts"] | undefined, selected: string[]): { options: ChoiceOption[]; groups: ChoiceGroup[] } {
  const index = accountIndex(accounts)
  const values = [...new Set([...(options?.account ?? []), ...selected])]
  const byEngine = new Map<string, ChoiceOption[]>()
  const unknown: ChoiceOption[] = []
  const none: ChoiceOption[] = []
  for (const value of values) {
    const account = index.get(value)
    if (value === USAGE_NONE) none.push({ value, label: accountLabel(undefined, value) })
    else if (account) byEngine.set(account.engine, [...(byEngine.get(account.engine) ?? []), { value, label: accountLabel(account, value), summary: accountWithEngine(account, value, account.engine) }])
    else unknown.push({ value, label: value })
  }
  const groups: ChoiceGroup[] = [...byEngine.entries()]
    .map(([engine, choices]) => ({
      id: engine,
      label: engineDisplayName(engine),
      options: choices.sort(byLabel),
      allLabel: choices.length > 1 ? `All ${engineDisplayName(engine)} accounts` : undefined,
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
  if (unknown.length > 0) groups.push({ id: "unknown", label: "Not in this date range", options: unknown.sort(byLabel) })
  if (none.length > 0) groups.push({ id: "none", label: "Not recorded", options: none })
  return { options: groups.flatMap((group) => group.options), groups }
}

function FilterRow({ view, update, data, nameOf }: { view: UsageView; update: Update; data: UsageAnalytics | undefined; nameOf: (filter: UsageFilter, value: string) => string }) {
  const options = data?.options
  const choicesFor = (filter: UsageFilter): ChoiceOption[] => {
    const values = [...new Set([...(options?.[filter] ?? []), ...view.filters[filter]])]
    return values.map((value) => ({ value, label: nameOf(filter, value) })).sort(byLabel)
  }
  const accounts = accountChoices(options, data?.accounts, view.filters.account)
  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
      {USAGE_FILTERS.map((filter) => (
        <MultiSelect
          key={filter}
          label={FILTER_LABELS[filter]}
          loaded={options !== undefined}
          options={filter === "account" ? accounts.options : choicesFor(filter)}
          groups={filter === "account" ? accounts.groups : undefined}
          selected={view.filters[filter]}
          onChange={(change) => update((current) => ({ ...current, filters: { ...current.filters, [filter]: change(current.filters[filter]) } }))}
        />
      ))}
      {hasActiveFilters(view) ? (
        <button
          type="button"
          data-testid="clear-filters"
          onClick={() => update(clearFilters)}
          className="focus-outline min-h-11 rounded-full px-3 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-tertiary)]"
        >
          Clear all
        </button>
      ) : null}
    </div>
  )
}

/**
 * The one row of controls above everything it scopes (nothing here belongs to a single chart): the date range, the
 * bucket, and the six filters. All of it is the address's; this draws it and writes changes back.
 */
export function UsageFilters({ view, update, today, request, data, nameOf }: {
  view: UsageView
  update: Update
  today: string
  request: UsageRequest | null
  data: UsageAnalytics | undefined
  nameOf: (filter: UsageFilter, value: string) => string
}) {
  return (
    <div data-testid="usage-filters" className="flex flex-col gap-[var(--space-3)]">
      <RangeRow view={view} update={update} range={resolveRange(view.range, today)} />
      {view.range.kind === "custom" ? (
        <CustomRange from={view.range.from} to={view.range.to} today={today} onCommit={(from, to) => update((current) => ({ ...current, range: { kind: "custom", from, to } }))} />
      ) : null}
      <WidenedNote request={request} />
      <FilterRow view={view} update={update} data={data} nameOf={nameOf} />
    </div>
  )
}
