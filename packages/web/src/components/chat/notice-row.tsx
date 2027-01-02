import type { ReactNode } from 'react'
import { AlertTriangle, Bell, Ban, Clock, ListTodo, ListTree, Mail, MessageCircle, Pause, Puzzle, Tag, type IconComponent } from '@/components/ui/icon'
import { cn } from '@/lib/utils'
import { LEDGER_LINE } from './disclosure-line'
import { formatMessage } from './message-markdown'
import { ThreadCardBand, threadCardClass } from './thread-card-frame'

/**
 * Something the gateway says in a chat that is nobody's message: a mention on a Todo, children that settled, a reminder,
 * a compaction. One with words under its first line is a card, headed by that line; any other is a single quiet line.
 */

type NoticeTone = 'default' | 'warning' | 'danger'

/** The gateway leads a notice with an emoji for its kind, because a connector shows it as plain text. Here that is the icon. */
const KINDS: ReadonlyArray<{ mark: string; Icon: IconComponent; tone?: NoticeTone }> = [
  { mark: '🏷', Icon: Tag },
  { mark: '💬', Icon: MessageCircle },
  { mark: '🌿', Icon: ListTree },
  { mark: '📋', Icon: ListTodo },
  { mark: '⏰', Icon: Clock },
  { mark: '📦', Icon: Puzzle },
  { mark: '⏸', Icon: Pause },
  { mark: '📨', Icon: Mail },
  { mark: '📩', Icon: Mail },
  { mark: '⚠', Icon: AlertTriangle, tone: 'warning' },
  { mark: '⛔', Icon: Ban, tone: 'danger' },
]

const VARIATION_SELECTOR = '\uFE0F'

/** A first line that is the start of a block (a fence, a table, a list, a heading, a tag) rather than a heading of its own. */
const BLOCK_START = /^(```|\||#{1,3} |[-*] |\d+\. |<)/

export interface ChatNotice {
  Icon: IconComponent
  tone: NoticeTone
  title: string
  body: string
}

export function parseNotice(content: string): ChatNotice {
  const text = content.trim()
  const kind = KINDS.find(({ mark }) => text.startsWith(mark))
  const rest = kind ? text.slice(kind.mark.length).replace(VARIATION_SELECTOR, '').trimStart() : text
  const look = { Icon: kind?.Icon ?? Bell, tone: kind?.tone ?? 'default' as const }
  const end = rest.indexOf('\n')
  if (end < 0 || BLOCK_START.test(rest)) return { ...look, title: rest, body: '' }
  return { ...look, title: rest.slice(0, end).trim(), body: rest.slice(end + 1).trim() }
}

const ICON_TONE: Record<NoticeTone, string> = {
  default: '',
  warning: 'text-[var(--warning-soft-foreground)]',
  danger: 'text-[var(--danger-soft-foreground)]',
}

/** A notice that is one line: an icon and its words, level with the tool and thinking lines around it. */
export function NoticeLine({ icon: Icon, tone = 'default', children, className, ...rest }: {
  icon: IconComponent
  tone?: NoticeTone
  children: ReactNode
  className?: string
  [data: `data-${string}`]: string | undefined
}) {
  return (
    <div {...rest} className={cn(LEDGER_LINE, 'items-start py-1.5 font-[var(--weight-regular)] leading-5 text-[var(--text-secondary)]', className)}>
      <span className="flex h-5 shrink-0 items-center"><Icon size={14} aria-hidden="true" className={ICON_TONE[tone]} /></span>
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  )
}

export function NoticeRow({ content }: { content: string }) {
  const { Icon, tone, title, body } = parseNotice(content)
  if (!body) return <NoticeLine icon={Icon} tone={tone} className="notification-msg-bubble" data-notice-line="">{formatMessage(title)}</NoticeLine>
  return (
    <div data-notice-card className={`notification-msg-bubble ${threadCardClass()}`}>
      <ThreadCardBand className="items-center">
        <div className="flex min-h-6 min-w-0 flex-1 items-start gap-2 px-1.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)] leading-6 text-[var(--text-primary)]">
          <span className="flex h-6 shrink-0 items-center text-[var(--text-secondary)]"><Icon size={14} aria-hidden="true" className={ICON_TONE[tone]} /></span>
          <div className="min-w-0 [overflow-wrap:anywhere]">{formatMessage(title)}</div>
        </div>
      </ThreadCardBand>
      <div className="px-3.5 py-2.5 text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] text-[var(--text-primary)]">
        {formatMessage(body)}
      </div>
    </div>
  )
}
