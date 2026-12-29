import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { ChevronUp, Sparkles } from '@/components/ui/icon'
import { contextMeterModel } from '@/components/chat/session-status/context-meter-model'
import { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'
import type { ContextUsageWire } from '@/lib/api-context-usage'
import { ChatInspector, type ChatInspectorProps } from './chat-inspector'
import { ContextReading, type CompactFlow } from './context-window'
import { useSessionInspector, type SessionInspectorWire } from './inspector-api'

type PhoneInspectorProps = Omit<ChatInspectorProps, 'layout' | 'onClose' | 'topInset' | 'compactFlow'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The session is working beyond its transcript's turn: the line says so, as the composer's status used to. */
  working?: boolean
}

/**
 * The inspector on a phone (T407): a compact context line above the composer that opens it as a sheet from the
 * bottom edge (U1a's `sheet-bottom`). The line and the sheet's Context window read one compact flow, so a
 * compaction started in the sheet is the one the line's ring shows.
 */
export function PhoneInspector({ open, onOpenChange, working = false, ...inspector }: PhoneInspectorProps) {
  const { sessionId, loading, status, lastContextTokens, liveContextTokens } = inspector
  const flow = useCompactFlow({ sessionId, loading, status, lastContextTokens, liveContextTokens })
  return (
    <>
      <InspectorContextLine sessionId={sessionId} flow={flow} working={working} onOpen={() => onOpenChange(true)} />
      <InspectorSheet open={open} onOpenChange={onOpenChange} titleHidden={Boolean(inspector.sessionActions)}>
        <ChatInspector {...inspector} layout="sheet" compactFlow={flow} onClose={() => onOpenChange(false)} />
      </InspectorSheet>
    </>
  )
}

/** The phone's context sheet, from the bottom edge (U1a's `sheet-bottom`): a chat's inspector, or a console's. */
export function InspectorSheet({ open, onOpenChange, titleHidden = false, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The tabs inside name the view, so the title is for a screen reader only. */
  titleHidden?: boolean
  children: ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Plan D19: the box keeps its handle and title still and the inspector's body scrolls; the 85dvh cap is the placement's. */}
      <DialogContent placement="sheet-bottom" className="gap-0 overflow-hidden px-0" data-inspector-sheet>
        <DialogTitle className={cn('shrink-0 px-4 pb-2 text-[length:var(--text-headline)]', titleHidden && 'sr-only')}>Context</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

/** The phone's one-line way into the context sheet: what it shows is the caller's, the press opens the sheet. */
export function InspectorLineButton({ label, onOpen, children }: { label: string; onOpen: () => void; children: ReactNode }) {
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
      {children}
      <ChevronUp aria-hidden className="ml-auto size-3.5 shrink-0 text-[var(--text-tertiary)]" />
    </button>
  )
}

/** The session's model by its display name (as the Context window names it), else its id. */
function modelOf(inspector: SessionInspectorWire | undefined, usage: ContextUsageWire | undefined): string | null {
  return usage?.modelLabel ?? inspector?.engine.model ?? usage?.model ?? null
}

/** The line's words: the model and its effort, and the label a screen reader hears for the whole line. A running
 *  compaction is named in the label too, since on screen only the ring's pulse shows it. */
function contextLineWords(inspector: SessionInspectorWire | undefined, flow: CompactFlow): { text: string; label: string } {
  const model = modelOf(inspector, flow.data)
  const effort = inspector?.engine.effort ?? null
  const meter = contextMeterModel(flow.data, flow.live)
  const percent = meter.kind === 'known' ? `${meter.percent} ${meter.percentOf}` : null
  const text = [model ?? 'Context', effort].filter(Boolean).join(' · ')
  const label = [
    ['Context', model].filter(Boolean).join(': '),
    effort && `${effort} effort`,
    percent,
    flow.phase.kind === 'compacting' && 'compacting',
  ].filter(Boolean).join(', ')
  return { text, label: `${label}. Open the context sheet` }
}

/** One line: the model and its effort, and how full the context window is. A press opens the sheet. */
function InspectorContextLine({ sessionId, flow, working, onOpen }: { sessionId: string; flow: CompactFlow; working: boolean; onOpen: () => void }) {
  const { data } = useSessionInspector(sessionId)
  const { text, label } = contextLineWords(data, flow)
  return (
    <InspectorLineButton label={working ? `${label}. Working` : label} onOpen={onOpen}>
      <Sparkles aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
      <span className="min-w-0 truncate">{text}</span>
      {working ? <span aria-hidden data-inspector-line-working className="size-1.5 shrink-0 rounded-full bg-[var(--system-orange)] animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" /> : null}
      <ContextReading flow={flow} />
    </InspectorLineButton>
  )
}
