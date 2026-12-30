import type { ComponentProps } from 'react'
import type { NoticeLevel } from '@/lib/notices'
import { cn } from '@/lib/utils'

const LEVEL_CLASS: Record<NoticeLevel, string> = {
  info: 'text-[var(--text-secondary)]',
  success: 'text-[var(--success-soft-foreground)]',
  warning: 'text-[var(--warning-soft-foreground)]',
  error: 'text-[var(--danger-soft-foreground)]',
}

const SIZE_CLASS = {
  caption: 'text-[length:var(--text-caption1)]',
  footnote: 'text-[length:var(--text-footnote)]',
} as const

export interface InlineMessageProps extends ComponentProps<'p'> {
  level: NoticeLevel
  /** Caption beside a control or in a dense row, footnote in a form or a dialog. */
  size?: keyof typeof SIZE_CLASS
  /** The element, where a paragraph is not allowed: `span` inside a line of text, `li` in a list. */
  as?: 'p' | 'span' | 'li' | 'div'
}

/**
 * What a field, a form or a button has to say about itself, in words beside it: a value it cannot take, a save that was
 * refused, what a press did. It has no ground of its own; a state of the whole page or panel is a `Banner`.
 * See `docs/internals/notifications.md`.
 */
export function InlineMessage({ level, size = 'footnote', as = 'p', className, ...props }: InlineMessageProps) {
  const Element = as as 'p'
  return (
    <Element
      role={level === 'error' ? 'alert' : 'status'}
      data-inline-message={level}
      className={cn('break-words', SIZE_CLASS[size], LEVEL_CLASS[level], className)}
      {...props}
    />
  )
}
