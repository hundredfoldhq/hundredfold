import type { CSSProperties } from 'react'

/** The centred column the composer card sits in: the message rows' measure and
 *  side insets. Every strip stacked above the composer takes it too, so its ends
 *  line up with the thread instead of the pane edges. */
export const CHAT_COMPOSER_MEASURE = 'mx-auto w-full max-w-[var(--chat-measure)] px-3 lg:px-8'

export function composerCardPresentation(isActive: boolean, loading: boolean): {
  className: string
  style: CSSProperties | undefined
} {
  const className = `composer-card ${isActive ? 'composer-card-active bg-surface-secondary' : 'bg-[var(--fill-tertiary)]'}${isActive && loading ? ' composer-card-loading' : ''} rounded-[var(--radius-xl)] px-[var(--space-4)] pt-[var(--space-3)] pb-[var(--space-2)] transition-[background-color,box-shadow] duration-200 ease-in-out`
  return { className, style: undefined }
}
