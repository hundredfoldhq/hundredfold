import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ChevronUp, Sparkles } from '@/components/ui/icon'
import { ContextMeterRing } from '@/components/chat/session-status/context-meter-ring'
import { contextMeterModel, type ContextMeterModel } from '@/components/chat/session-status/context-meter-model'
import { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'
import { ChatInspector, type ChatInspectorProps } from './chat-inspector'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { useSessionInspector, type SessionInspectorWire } from './inspector-api'

type ContextLineProps = Pick<ChatInspectorProps, 'sessionId' | 'loading' | 'status' | 'lastContextTokens' | 'liveContextTokens'> & {
  onOpen: () => void
}

/** The session's model by its display name (as the sheet's context section names it), else its id. */
function modelOf(inspector: SessionInspectorWire | undefined, usage: ContextUsageWire | undefined): string | null {
  return usage?.modelLabel ?? inspector?.engine.model ?? usage?.model ?? null
}

/** The line's words: the model and its effort, and the label a screen reader hears for the whole line. */
function contextLineWords(
  inspector: SessionInspectorWire | undefined,
  usage: ContextUsageWire | undefined,
  meter: ContextMeterModel,
): { text: string; label: string } {
  const model = modelOf(inspector, usage)
  const effort = inspector?.engine.effort ?? null
  const percent = meter.kind === 'known' ? meter.percent : null
  const text = [model ?? 'Context', effort].filter(Boolean).join(' · ')
  const label = [
    ['Context', model].filter(Boolean).join(': '),
    effort && `${effort} effort`,
    percent && `${percent} of the context window`,
  ].filter(Boolean).join(', ')
  return { text, label: `${label}. Open the context sheet` }
}

/** The ring and the percentage, as the composer's meter drew them. */
function MeterReading({ meter, compacting }: { meter: ContextMeterModel; compacting: boolean }) {
  if (meter.kind === 'hidden') return null
  const known = meter.kind === 'known'
  return (
    <>
      <span aria-hidden className="size-[3px] shrink-0 rounded-full bg-[var(--text-tertiary)]" />
      <ContextMeterRing fraction={known ? meter.usage.pct : null} color={known ? meter.usage.color : undefined} pulsing={compacting} />
      <span
        data-testid="inspector-context-line-percent"
        className="shrink-0 font-[family-name:var(--font-mono)] tabular-nums text-[var(--text-tertiary)]"
        style={known && meter.usage.color ? { color: meter.usage.color } : undefined}
      >
        {known ? meter.percent : 'n/a'}
      </span>
    </>
  )
}

/**
 * The phone's way into the inspector (T407): one compact line above the composer with the model, its effort and
 * how full the context window is. A press opens the inspector as a sheet from the bottom edge.
 */
export function InspectorContextLine({ sessionId, loading, status, lastContextTokens, liveContextTokens, onOpen }: ContextLineProps) {
  const { data } = useSessionInspector(sessionId)
  const flow = useCompactFlow({ sessionId, loading, status, lastContextTokens, liveContextTokens })
  const meter = contextMeterModel(flow.data, flow.live)
  const { text, label } = contextLineWords(data, flow.data, meter)
  return (
    <button
      type="button"
      data-inspector-context-line
      data-pane-focus-preserving
      aria-haspopup="dialog"
      aria-label={label}
      onClick={onOpen}
      className="relative z-[12] mx-[var(--space-4)] flex h-11 min-w-0 shrink-0 items-center gap-1.5 rounded-[var(--radius-md)] px-2 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)] active:bg-[var(--fill-secondary)]"
    >
      <Sparkles aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
      <span className="min-w-0 truncate">{text}</span>
      <MeterReading meter={meter} compacting={flow.phase.kind === 'compacting'} />
      <ChevronUp aria-hidden className="ml-auto size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    </button>
  )
}

type SheetProps = Omit<ChatInspectorProps, 'layout' | 'onClose' | 'topInset'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * The inspector on a phone: the same sections in a sheet docked to the bottom edge (U1a's `sheet-bottom`). Plan
 * D19: the box keeps the handle and title still and its body scrolls; the 85dvh cap is the placement's own.
 */
export function InspectorSheet({ open, onOpenChange, ...inspector }: SheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent placement="sheet-bottom" className="gap-0 overflow-hidden px-0" data-inspector-sheet>
        <DialogTitle className="shrink-0 px-4 pb-2 text-[length:var(--text-headline)]">Context</DialogTitle>
        <ChatInspector {...inspector} layout="sheet" onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}
