import type { ComponentProps, ReactNode } from 'react'
import { X } from '@/components/ui/icon'
import type { NoticeLevel } from '@/lib/notices'
import { cn } from '@/lib/utils'

/** The soft grounds and the text colours that clear AA on them (`hero-theme.test.ts`). */
const LEVEL_CLASS: Record<NoticeLevel, string> = {
  info: 'bg-[var(--fill-tertiary)] text-[var(--text-secondary)]',
  success: 'bg-success-soft text-[var(--success-soft-foreground)]',
  warning: 'bg-warning-soft text-[var(--warning-soft-foreground)]',
  error: 'bg-danger-soft text-[var(--danger-soft-foreground)]',
}

export interface BannerProps extends Omit<ComponentProps<'div'>, 'title'> {
  level: NoticeLevel
  title?: ReactNode
  /** What can be done about it, such as Reload or Try again. */
  action?: ReactNode
  /** Only for one the person may put away. Most go when the state they describe does. */
  onDismiss?: () => void
}

/**
 * A state that lasts, said in the page beside what it affects, for as long as it is true: a list that would not load, a
 * file changed elsewhere, a boost that is on. Something that has just happened is a notice (`raiseNotice`), and a
 * problem with one field or button is an `InlineMessage`. See `docs/internals/notifications.md`.
 */
export function Banner({ level, title, action, onDismiss, children, className, ...props }: BannerProps) {
  return (
    <div
      role={level === 'error' ? 'alert' : 'status'}
      data-banner={level}
      className={cn(
        'flex flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-2)] rounded-[var(--radius-lg)]',
        'px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-footnote)]',
        LEVEL_CLASS[level],
        className,
      )}
      {...props}
    >
      {/* The basis is what lets an action wrap below the words on a phone rather than squeeze them. */}
      <div className="min-w-0 flex-[1_1_200px] break-words">
        {title && <p className="font-[var(--weight-semibold)]">{title}</p>}
        {children}
      </div>
      {action}
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="-mr-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] max-md:size-11"
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </div>
  )
}
