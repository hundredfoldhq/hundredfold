import { useFeatures } from '@/hooks/use-features'

/** What the calendar's views draw for this instance: `pending` until the feature read answers (and after one that
 *  failed, which says nothing about the switch), `off` where `calendar.enabled` is not true, else `on`. */
export type CalendarState = 'pending' | 'off' | 'on'

export function useCalendarState(): CalendarState {
  const { data: features, failed } = useFeatures()
  if (!features || failed) return 'pending'
  return features.calendarEnabled ? 'on' : 'off'
}
