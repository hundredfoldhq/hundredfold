import type { ComponentPropsWithoutRef } from 'react'

/**
 * The frame every card in a chat thread shares (specs/016-threads-conversations): one surface with a hairline edge,
 * a radius and a subtle shadow, and a tinted header band above its rows. An exchange with another chat and a
 * decision put to the operator both draw it, so the two sit in one transcript with the same edges.
 */

export type ThreadCardTone = 'default' | 'danger'

/** The hairline between rows inside the card, and under its band. */
export const THREAD_CARD_RULE = 'border-[color:color-mix(in_oklab,var(--foreground)_10%,var(--surface))]'

const EDGES: Record<ThreadCardTone, string> = {
  default: 'border-[color:color-mix(in_oklab,var(--foreground)_14%,var(--surface))]',
  danger: 'border-[color:color-mix(in_oklab,var(--danger)_55%,var(--surface))]',
}

const BANDS: Record<ThreadCardTone, string> = {
  default: 'bg-[color-mix(in_oklab,var(--foreground)_6%,var(--surface))]',
  danger: 'bg-[color-mix(in_oklab,var(--danger)_10%,var(--surface))]',
}

/** The card's outer classes, for an element that carries its own role and data attributes. */
export function threadCardClass(tone: ThreadCardTone = 'default'): string {
  return `my-0.5 min-w-0 overflow-hidden rounded-[var(--radius-lg)] border bg-[var(--surface)] shadow-[var(--shadow-subtle)] ${EDGES[tone]}`
}

/** The header band: the other party and the state on it, closed off from the rows below by a hairline. */
export function ThreadCardBand({ tone = 'default', className = '', ...rest }: ComponentPropsWithoutRef<'div'> & { tone?: ThreadCardTone }) {
  return <div {...rest} className={`flex min-w-0 items-start gap-1 border-b p-2 ${THREAD_CARD_RULE} ${BANDS[tone]} ${className}`} />
}
