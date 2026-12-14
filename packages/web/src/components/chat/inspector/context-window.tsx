import { ContextMeterRing } from '@/components/chat/session-status/context-meter-ring'
import { contextMeterModel } from '@/components/chat/session-status/context-meter-model'
import { ContextUsageBody } from '@/components/chat/session-status/context-usage-body'
import type { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'

/**
 * The context window as the inspector shows it, in two parts over one compact flow: the reading (a ring and a
 * percentage, the phone's context line) and the body (the figures and Compact now, the inspector's section). Both
 * take the flow rather than starting their own, so a compaction started in one is the one the other shows.
 */

export type CompactFlow = ReturnType<typeof useCompactFlow>

/** The ring and the percentage, turning amber and red as the window fills; nothing when there is nothing to show. */
export function ContextReading({ flow }: { flow: CompactFlow }) {
  const meter = contextMeterModel(flow.data, flow.live)
  if (meter.kind === 'hidden') return null
  const known = meter.kind === 'known'
  return (
    <>
      <span aria-hidden className="size-[3px] shrink-0 rounded-full bg-[var(--text-tertiary)]" />
      <ContextMeterRing fraction={known ? meter.usage.pct : null} color={known ? meter.usage.color : undefined} pulsing={flow.phase.kind === 'compacting'} />
      <span
        data-testid="context-meter-text"
        title={meter.tooltip}
        className="shrink-0 font-[family-name:var(--font-mono)] tabular-nums text-[var(--text-tertiary)]"
        style={known && meter.usage.color ? { color: meter.usage.color } : undefined}
      >
        {known ? meter.percent : 'n/a'}
      </span>
    </>
  )
}

/** The percentage the section's header carries, coloured as the ring is; nothing when it is not known. */
export function ContextWindowSummary({ flow }: { flow: CompactFlow }) {
  const meter = contextMeterModel(flow.data, flow.live)
  if (meter.kind !== 'known') return null
  return (
    <span
      data-testid="context-section-percent"
      className="font-[family-name:var(--font-mono)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] tabular-nums text-[var(--text-primary)]"
      style={meter.usage.color ? { color: meter.usage.color } : undefined}
    >
      {meter.percent}
    </span>
  )
}

/** The figures and Compact now, or nothing when the engine can neither measure nor compact. */
export function ContextWindowBody({ flow, loading }: { flow: CompactFlow; loading: boolean }) {
  const meter = contextMeterModel(flow.data, flow.live)
  if (meter.kind === 'hidden' || !flow.data) return null
  return (
    <div className="text-[length:var(--text-caption1)]" data-testid="inspector-context">
      <ContextUsageBody data={flow.data} tokens={flow.shown} loading={loading} phase={flow.phase} onCompact={() => { void flow.start() }} />
    </div>
  )
}

/** Whether the body has anything to show, so a section can leave itself out. */
export function hasContextWindow(flow: CompactFlow): boolean {
  return Boolean(flow.data) && contextMeterModel(flow.data, flow.live).kind !== 'hidden'
}
