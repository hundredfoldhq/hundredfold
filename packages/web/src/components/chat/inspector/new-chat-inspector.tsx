import { Bot, Sparkles } from '@/components/ui/icon'
import { InspectorFrame, InspectorSectionBlock as Section } from './inspector-frame'
import { InspectorLineButton, InspectorSheet } from './inspector-sheet'
import { NEW_CHAT_INSPECTOR_KEY, useInspectorReveal } from './inspector-store'
import type { ChatInspectorProps } from './chat-inspector'

/**
 * The context inspector of a chat that is not started yet. There is no session to inspect, so it holds the model
 * and fallback controls and nothing else; they sit here, not in the composer, for a new chat as for an existing one.
 */

type NewChatControls = Pick<ChatInspectorProps, 'modelControl' | 'fallbackControl'>

export function NewChatModelSection({ modelControl, fallbackControl }: NewChatControls) {
  const reveal = useInspectorReveal(NEW_CHAT_INSPECTOR_KEY)
  return (
    <Section id="model" title="Model" icon={<Bot aria-hidden />} defaultOpen sessionId={NEW_CHAT_INSPECTOR_KEY} reveal={reveal}>
      <div className="-mx-1.5 flex min-w-0 flex-col gap-0.5" data-inspector-model-control>
        {modelControl}
        {fallbackControl}
      </div>
    </Section>
  )
}

export function NewChatInspector({ layout, onClose, topInset, ...controls }: NewChatControls & Pick<ChatInspectorProps, 'layout' | 'onClose' | 'topInset'>) {
  return (
    <InspectorFrame layout={layout} onClose={onClose} topInset={topInset}>
      <NewChatModelSection {...controls} />
    </InspectorFrame>
  )
}

/** The phone's way into a new chat's controls: a line with its model, opening a sheet of them. */
export function PhoneNewChatInspector({ open, onOpenChange, label, ...controls }: NewChatControls & { open: boolean; onOpenChange: (open: boolean) => void; label: string }) {
  return (
    <>
      <InspectorLineButton label={`Model and fallback: ${label}. Open the context sheet`} onOpen={() => onOpenChange(true)}>
        <Sparkles aria-hidden className="size-3.5 shrink-0 text-[var(--text-tertiary)]" />
        <span className="min-w-0 truncate">{label}</span>
      </InspectorLineButton>
      <InspectorSheet open={open} onOpenChange={onOpenChange}>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 pt-1 text-[length:var(--text-footnote)]">
          <NewChatModelSection {...controls} />
        </div>
      </InspectorSheet>
    </>
  )
}
