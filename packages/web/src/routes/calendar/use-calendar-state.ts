import { useFeatures } from '@/hooks/use-features'

/** What the calendar's views draw for this instance: `pending` until the feature read answers (and after one that
 *  failed, which says nothing about the switch), `off` where `calendar.enabled` is not true, else `on`. */
export type CalendarState = 'pending' | 'off' | 'on'

export function useCalendarState(): CalendarState {
  const { data: features, failed } = useFeatures()
  if (!features || failed) return 'pending'
  return features.calendarEnabled ? 'on' : 'off'
}

/** Today in the reader's words, e.g. "Monday, December 14"; `short` shortens the month, for a phone's title. */
export function todayLabel(month: 'long' | 'short' = 'long', now: Date = new Date()): string {
  return now.toLocaleDateString(undefined, { weekday: 'long', month, day: 'numeric' })
}
