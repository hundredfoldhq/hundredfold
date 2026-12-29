import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Clock, LoaderCircleIcon } from '@/components/ui/icon'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { coldIdleMs } from '@/lib/cold-cache-idle'
import { fmtDuration, fmtK, formatContextUsage, type ContextUsage } from '@/lib/context-usage'
import { InspectorRow } from '@/components/chat/inspector/inspector-frame'
import { compactDisabledReason, enabledBudget } from './context-meter-model'
import type { CompactPhase } from './use-compact-flow'
import { InlineMessage } from '@/components/ui/inline-message'
import { Banner } from '@/components/ui/banner'

interface ContextUsageBodyProps {
  data: ContextUsageWire
  tokens: number | null
  loading: boolean
  phase: CompactPhase
  onCompact: () => void
}

const QUIET = 'text-[var(--text-tertiary)]'
const VALUE = 'font-[family-name:var(--font-mono)] tabular-nums text-[var(--text-secondary)]'
/** How often the idle notice re-reads the clock: it speaks in minutes, so a coarse tick is plenty. */
const IDLE_TICK_MS = 30_000

function usageText(usage: ContextUsage | null, tokens: number | null): string {
  if (usage) return `${usage.label} · ${Math.round(usage.rawPct * 100)}%`
  return tokens != null ? `${fmtK(tokens)} used` : 'n/a'
}

/** Where the session compacts, in words: the bar's accessible name. */
function barLabel(usage: ContextUsage, data: ContextUsageWire): string {
  const used = `Context ${Math.round(usage.rawPct * 100)}% used`
  const budget = enabledBudget(data)
  if (budget) return `${used}${usage.over ? ', past' : ' of'} the ${fmtK(budget)} compaction point; compacts between turns`
  if (data.autoCompact.enabled) return `${used} of the ${fmtK(usage.scale)} window; compacts when idle`
  const off = data.autoCompact.coldTrigger ? '; auto-compact is off' : ''
  return `${used} of the ${fmtK(usage.scale)} window${off}`
}

/** The fill is one segment: the gateway reports no per-source breakdown. Over the scale it is full and red. */
function UsageBar({ usage, label }: { usage: ContextUsage; label: string }) {
  return (
    <div role="img" aria-label={label} data-testid="context-meter-bar" className="h-2.5 overflow-hidden rounded-full bg-[var(--fill-primary)]">
      <div
        className="h-full rounded-full"
        style={{ width: `${Math.max(usage.pct * 100, 2)}%`, background: usage.color ?? 'var(--accent)' }}
      />
    </div>
  )
}

/** The clock for the idle notice: `null` while there is nothing to watch, else the time, refreshed on a coarse tick. */
function useNow(active: boolean): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), IDLE_TICK_MS)
    return () => window.clearInterval(timer)
  }, [active])
  return active ? now : null
}

/** True from a turn's start until an answer shows the idle clock moved: the answer in hand predates the turn. */
function useClockPending(clock: string | null, turnRan: boolean): boolean {
  const before = useRef<string | null | undefined>(undefined)
  if (turnRan && before.current === undefined) before.current = clock
  if (!turnRan && before.current !== undefined && clock !== before.current) before.current = undefined
  return before.current !== undefined
}

/**
 * Amber, with an icon and words: the next message will compact the session before it runs, because its prompt
 * cache has gone cold (the gateway's cold trigger, see `coldIdleMs`). Not shown while a turn runs: the idle clock
 * moves when the turn ends, and the answer in hand is from before it.
 */
function IdleNotice({ data, busy, turnRan }: { data: ContextUsageWire; busy: boolean; turnRan: boolean }) {
  // The pane's turn flag clears before the refetch it triggers lands; a turn moves the clock, so wait for that.
  const stale = useClockPending(data.autoCompact.lastActivityAt, turnRan) || busy
  const watching = data.autoCompact.coldTrigger?.enabled === true && data.autoCompact.lastActivityAt != null
  const now = useNow(watching && !stale)
  const idleMs = now == null ? null : coldIdleMs(data, now)
  if (idleMs == null) return null
  return (
    <Banner level="warning" data-testid="context-idle-notice" className="flex-nowrap items-start gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-[length:var(--text-caption1)] leading-snug [&>div]:flex [&>div]:basis-0 [&>div]:items-start [&>div]:gap-2">
      <Clock aria-hidden className="mt-px size-3.5 shrink-0" />
      <span>Idle {fmtDuration(idleMs / 1000)} · compacts before your next message</span>
    </Banner>
  )
}

/** Where the session compacts, in a line: the split row's words. */
function compactsAtText(data: ContextUsageWire): string {
  const budget = enabledBudget(data)
  if (budget) return `Compacts at ${fmtK(budget)} · between turns`
  if (data.autoCompact.enabled) return 'No size limit · compacts when idle'
  return data.autoCompact.coldTrigger ? 'Auto-compact off' : 'Auto-compact unavailable'
}

function IdleTriggerRow({ cold }: { cold: ContextUsageWire['autoCompact']['coldTrigger'] }) {
  if (!cold?.enabled) return null
  return (
    <InspectorRow label={`Idle over ${fmtDuration(cold.cacheWindowSeconds)}`}>
      <span className={VALUE}>at {fmtK(cold.minContextTokens)}</span>
    </InspectorRow>
  )
}

/** The compaction point and the rows under the bar: where it compacts, the idle trigger, the window, the model. */
function PolicyRows({ data, window, button }: { data: ContextUsageWire; window: number | null; button: ReactNode }) {
  return (
    <>
      <div className="flex min-h-8 items-center justify-between gap-2">
        <span data-testid="context-compacts-at" className={`min-w-0 text-[length:var(--text-caption1)] ${QUIET}`}>{compactsAtText(data)}</span>
        {button}
      </div>
      <dl className="m-0">
        <IdleTriggerRow cold={data.autoCompact.coldTrigger} />
        {window ? <InspectorRow label="Window"><span className={VALUE}>{fmtK(window)}</span></InspectorRow> : null}
        <InspectorRow label="Model"><span className="truncate">{data.modelLabel ?? data.model ?? data.engine}</span></InspectorRow>
      </dl>
      {data.engine === 'claude' && (
        <p className={`m-0 text-[length:var(--text-caption2)] leading-snug ${QUIET}`}>Claude Code compacts mid-turn near the window</p>
      )}
    </>
  )
}

function CompactButton({ compacting, disabled, onCompact }: { compacting: boolean; disabled: boolean; onCompact: () => void }) {
  return (
    <Button type="button" variant="secondary" size="xs" disabled={disabled} onClick={onCompact} className="shrink-0">
      {compacting ? (
        <>
          <LoaderCircleIcon aria-hidden className="size-3.5 motion-safe:animate-spin" />
          Compacting…
        </>
      ) : (
        'Compact now'
      )}
    </Button>
  )
}

/** Why Compact now is unavailable, and how the last one went. */
function CompactStatus({ reason, compacting, phase }: { reason: string | null; compacting: boolean; phase: CompactPhase }) {
  return (
    <>
      {!compacting && reason && phase.kind !== 'error' && (
        <p data-testid="compact-reason" className="m-0 text-[length:var(--text-caption2)] leading-snug text-[var(--text-tertiary)]">{reason}</p>
      )}
      {phase.kind === 'done' && (
        <InlineMessage level="info" size="caption" data-testid="compact-outcome" className="m-0 leading-snug">{phase.message}</InlineMessage>
      )}
      {phase.kind === 'error' && (
        <InlineMessage level="error" size="caption" data-testid="compact-error" className="m-0 leading-snug">{phase.message}</InlineMessage>
      )}
    </>
  )
}

/** A turn is running (the compaction included): the idle clock is about to move. */
function turnIsRunning(data: ContextUsageWire, loading: boolean, compacting: boolean): boolean {
  const code = data.compact.reason?.code
  return loading || compacting || code === 'busy' || code === 'compacting'
}

/** The figures and the one manual action, with why it is unavailable and how it went: the inspector's Context window section. */
export function ContextUsageBody({ data, tokens, loading, phase, onCompact }: ContextUsageBodyProps) {
  const compacting = phase.kind === 'compacting'
  const reason = compactDisabledReason(data, loading)
  const usage = tokens == null ? null : formatContextUsage(tokens, data.contextWindow, enabledBudget(data))
  const color = usage?.color
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-[length:var(--text-footnote)]" data-testid="context-meter-usage">
        <span className={VALUE} style={color ? { color } : undefined}>{usageText(usage, tokens)}</span>
      </p>
      {usage && <UsageBar usage={usage} label={barLabel(usage, data)} />}
      <IdleNotice data={data} busy={turnIsRunning(data, loading, compacting)} turnRan={loading || compacting} />
      <PolicyRows data={data} window={usage?.window || data.contextWindow} button={<CompactButton compacting={compacting} disabled={compacting || reason != null} onCompact={onCompact} />} />
      <CompactStatus reason={reason} compacting={compacting} phase={phase} />
    </div>
  )
}
