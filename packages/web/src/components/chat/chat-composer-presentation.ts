import type { CSSProperties } from 'react'

/** The composer's column: the message text's measure plus the message rows' side insets. Anything stacked on the composer
 *  (the scheduled strip) uses the same box, so it lines up edge for edge with the composer card. */
export const COMPOSER_MEASURE_CLASS = 'mx-auto w-full max-w-[var(--chat-measure)] px-3 lg:px-8'

export function composerCardPresentation(isActive: boolean, loading: boolean): {
  className: string
  style: CSSProperties | undefined
} {
  const className = `composer-card ${isActive ? 'composer-card-active bg-surface-secondary' : 'bg-[var(--fill-tertiary)]'}${isActive && loading ? ' composer-card-loading' : ''} rounded-[var(--radius-xl)] px-[var(--space-4)] pt-[var(--space-3)] pb-[var(--space-2)] transition-[background-color,box-shadow] duration-200 ease-in-out`
  return { className, style: undefined }
}
