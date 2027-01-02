import React, { useId } from 'react'
import { Sparkles } from '@/components/ui/icon'
import type { Message } from '@/lib/conversations'
import { cn } from '@/lib/utils'
import { DisclosureLine } from './disclosure-line'
import { TimestampDivider } from './message-timestamps'
import { turnSpacerClass } from './turn-spacer'
import { usePersistentExpansion } from './transcript-expansion'

/** The first line worth showing of a block of reasoning, for the collapsed row. */
export function thinkingPreview(content: string): string {
  for (const line of content.split('\n')) {
    const text = line.trim()
    if (text) return text
  }
  return ''
}

/**
 * One block of the model's reasoning, as a quiet disclosure in the assistant column.
 *
 * Collapsed it reads "Thought" (or "Thinking…", shimmering, while it is the block being written)
 * with the first line trailing off in tertiary colour. Open, the whole text sits in secondary colour
 * as plain text indented under its toggle: line breaks kept, markdown left as written, because it is
 * the model talking to itself and not a reply to be formatted.
 */
export const ThinkingRow = React.memo(function ThinkingRow({ msg, index, live, prevRole, showTimestamp, formattedTimestamp }: {
  msg: Message
  index: number
  /** This is the block being written right now: nothing has come after it and the turn is running. */
  live: boolean
  prevRole: Message['role'] | null
  showTimestamp: boolean
  formattedTimestamp: string
}) {
  const [open, setOpen] = usePersistentExpansion(`thinking:${msg.id || index}`, false)
  const panelId = useId()
  const text = msg.content.trim()
  if (!text) return null

  return (
    <div data-message-id={msg.id || `idx-${index}`} data-thinking-row data-live={live || undefined}>
      {showTimestamp && <TimestampDivider label={formattedTimestamp} />}
      {!showTimestamp && prevRole && <div className={turnSpacerClass(prevRole, 'thinking')} />}
      {/* Share the assistant text gutter so the row lines up with the prose around it. */}
      <div className="assistant-msg-row mb-[var(--space-1)] min-w-0">
        <ThinkingToggle
          live={live}
          open={open}
          preview={thinkingPreview(text)}
          panelId={panelId}
          onToggle={() => setOpen(!open)}
        />
        {open && (
          <div
            id={panelId}
            className="mt-1 whitespace-pre-wrap pl-[22px] text-[length:var(--text-body)] leading-[var(--leading-relaxed)] text-[var(--text-secondary)] [overflow-wrap:anywhere]"
          >
            {text}
          </div>
        )}
      </div>
    </div>
  )
})

function ThinkingToggle({ live, open, preview, panelId, onToggle }: {
  live: boolean
  open: boolean
  preview: string
  panelId: string
  onToggle: () => void
}) {
  return (
    <DisclosureLine icon={Sparkles} open={open} aria-controls={open ? panelId : undefined} onClick={onToggle}>
      <span className={cn('shrink-0', live && 'thinking-shimmer')}>
        {live ? 'Thinking…' : 'Thought'}
      </span>
      {!open && preview && <span className="min-w-0 truncate font-[var(--weight-regular)]">{preview}</span>}
    </DisclosureLine>
  )
}
