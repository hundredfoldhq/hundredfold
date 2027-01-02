import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from 'react'
import { ChevronDown, type IconComponent } from '@/components/ui/icon'
import { cn } from '@/lib/utils'

/**
 * The one line a transcript folds something behind: a turn's work, a run of tools, a thought, the rest of a list. It
 * has no ground at rest, so the words around it stay the loudest thing in the thread, and a fill under the pointer.
 */

/** The line's own look, which a line with nothing to open (a notice) shares. */
export const LEDGER_LINE = 'inline-flex min-h-8 max-w-full items-center gap-2 text-left text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-tertiary)]'

interface DisclosureLineProps extends Omit<ComponentPropsWithoutRef<'button'>, 'type'> {
  icon?: IconComponent
  open: boolean
  /** What the icon and words are doing right now: the icon turns, in the accent. */
  busy?: boolean
  chevronStyle?: CSSProperties
  children: ReactNode
}

export function DisclosureLine({ icon: Icon, open, busy, chevronStyle, className, children, ...rest }: DisclosureLineProps) {
  return (
    <button
      type="button"
      aria-expanded={open}
      {...rest}
      className={cn(
        LEDGER_LINE,
        '-ml-1.5 cursor-pointer whitespace-nowrap rounded-[var(--radius-sm)] border-none bg-transparent px-1.5 [font-family:inherit] max-md:min-h-11',
        'transition-colors duration-150 ease-[var(--ease-smooth)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]',
        'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]',
        className,
      )}
    >
      {Icon && <Icon size={14} aria-hidden="true" className={cn('shrink-0', busy && 'animate-spin text-[var(--accent)]')} />}
      {children}
      <ChevronDown
        size={12}
        aria-hidden="true"
        style={chevronStyle}
        className={cn('shrink-0 transition-transform duration-150 ease-[var(--ease-smooth)]', open ? 'rotate-180' : 'rotate-0')}
      />
    </button>
  )
}
