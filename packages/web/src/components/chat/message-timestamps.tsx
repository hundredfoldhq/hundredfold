import type { Message } from '@/lib/conversations'
import { localDay, localTime } from '@/lib/local-time'

/* When a transcript shows a timestamp, and how that timestamp reads. */

export function validTimestamp(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null
}

export function formatTimestamp(ts: number, locale?: string): string {
  if (validTimestamp(ts) === null) return ''
  const now = new Date()
  const date = new Date(ts)
  const isToday = now.toDateString() === date.toDateString()
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const isYesterday = yesterday.toDateString() === date.toDateString()
  const time = localTime(date, locale)

  if (isToday) return `Today ${time}`
  if (isYesterday) return `Yesterday ${time}`
  return `${localDay(date, locale)} ${time}`
}

/** `previous` is the row drawn before this one, where that is not simply the one before it. */
export function shouldShowTimestamp(messages: Message[], index: number, previous = index - 1): boolean {
  if (validTimestamp(messages[index]?.timestamp) === null) return false
  if (previous < 0) return true
  if (validTimestamp(messages[previous]?.timestamp) === null) return false
  const gap = messages[index].timestamp - messages[previous].timestamp
  return gap > 5 * 60 * 1000
}

export function TimestampDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-[var(--space-3)] px-[var(--space-3)] py-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)] lg:px-[var(--space-8)]">
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--separator)]" />
      <span className="[font-variant-numeric:tabular-nums]">{label}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--separator)]" />
    </div>
  )
}
