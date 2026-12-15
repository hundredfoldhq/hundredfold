import { formatRelativeTime } from "../util"

/** The Activity feed's row grammar: icon gutter, a sentence that wraps rather
 *  than clips, and the relative time at the right edge. */
export function FeedLine({ icon, at, testId, children }: {
  icon: React.ReactNode
  at: string
  testId: string
  children: React.ReactNode
}) {
  return (
    <div data-testid={testId} className="flex items-start gap-2 py-[7px] text-[12.5px] leading-[1.5] text-[var(--text-tertiary)]">
      <span className="mr-1.5 mt-[3px] grid w-4 flex-none place-items-center">{icon}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
      <time dateTime={at} className="flex-none">{formatRelativeTime(at)}</time>
    </div>
  )
}
