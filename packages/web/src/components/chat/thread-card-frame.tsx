import type { ComponentPropsWithoutRef, Ref } from 'react'
import { ChevronDown } from '@/components/ui/icon'

/**
 * The frame every card in a chat thread shares (specs/016-threads-conversations): one surface with a hairline edge,
 * a radius and a subtle shadow, and a tinted header band above its rows. An exchange with another chat, a decision put
 * to the operator, a Todo's or a workflow's receipt and a notice with something to read all draw it, so they sit in one
 * transcript with the same edges.
 */

export type ThreadCardTone = 'default' | 'danger'

/** The hairline between rows inside the card, and under its band. */
export const THREAD_CARD_RULE = 'border-[color:color-mix(in_oklab,var(--foreground)_10%,var(--surface))]'

/** A control's focus ring, drawn inside its own edge because the card clips what is outside it. */
export const THREAD_CARD_FOCUS = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]'

/** A plain control inside a card: no ground of its own. */
export const THREAD_CARD_BARE = `cursor-pointer border-none bg-transparent font-[inherit] ${THREAD_CARD_FOCUS}`

/** What the card is about, as a tab on its band: the other chat, or the Todo. */
export const THREAD_CARD_TAB = `inline-flex h-8 min-w-0 max-w-[min(100%,24rem)] items-center gap-1.5 rounded-[var(--radius-sm)] border bg-[var(--surface)] pl-1.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] shadow-[var(--shadow-subtle)] ${THREAD_CARD_RULE}`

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

/** The header band: what the card is about and the state on it, closed off from the rows below by a hairline. `alone`
 *  is a band with no rows under it, which needs no hairline. A plain badge has nearly the band's own fill, so here it
 *  takes the panel's. */
export function ThreadCardBand({ tone = 'default', alone = false, className = '', ...rest }: ComponentPropsWithoutRef<'div'> & { tone?: ThreadCardTone; alone?: boolean }) {
  return <div {...rest} className={`flex min-w-0 items-start gap-1 p-2 ${alone ? '' : `border-b ${THREAD_CARD_RULE}`} ${BANDS[tone]} [&_[data-slot=badge].chip--default]:bg-[var(--surface)] ${className}`} />
}

/** The chevron at the end of a band, which shows or hides the rows under it. */
export function ThreadCardToggle({ open, className = '', ...rest }: Omit<ComponentPropsWithoutRef<'button'>, 'type'> & { open: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      data-pane-focus-preserving
      aria-expanded={open}
      {...rest}
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full p-0 text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)] md:h-8 md:w-8 ${THREAD_CARD_BARE} ${className}`}
    >
      <ChevronDown size={14} aria-hidden="true" className={open ? 'rotate-180' : ''} />
    </button>
  )
}
