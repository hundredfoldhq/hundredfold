import type { CSSProperties } from 'react'

/** The centred column the composer card sits in: the message rows' measure and
 *  side insets. The voice caption, queued strip, scheduled strip and plugin chip
 *  row above the composer take it too, so their ends line up with the thread, not the pane. */
export const CHAT_COMPOSER_MEASURE = 'mx-auto w-full max-w-[var(--chat-measure)] px-3 lg:px-8'

/** The message rows' column: the same width and centre as CHAT_COMPOSER_MEASURE. The transcript's scrollbar takes its width
 *  from the scroller and not from the composer, so the column is sized from the pane around the scroller (its
 *  CHAT_THREAD_CONTAINER) and the scrollbar lies over the rows' own side inset instead of narrowing them. */
export const CHAT_THREAD_CONTAINER = '@container/thread'
export const CHAT_THREAD_COLUMN = 'ml-[max(0px,calc((100cqw_-_var(--chat-measure))/2))] w-[min(100cqw,var(--chat-measure))]'

export function composerCardPresentation(isActive: boolean, loading: boolean): {
  className: string
  style: CSSProperties | undefined
} {
  const className = `composer-card ${isActive ? 'composer-card-active bg-surface-secondary' : 'bg-[var(--fill-tertiary)]'}${isActive && loading ? ' composer-card-loading' : ''} rounded-[var(--radius-xl)] px-[var(--space-4)] pt-[var(--space-3)] pb-[var(--space-2)] transition-[background-color,box-shadow] duration-200 ease-in-out`
  return { className, style: undefined }
}
