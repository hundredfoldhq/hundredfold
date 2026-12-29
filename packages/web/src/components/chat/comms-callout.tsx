import { localTime } from '@/lib/local-time'

export function clockTime(timestamp: number, locale?: string): string {
  return localTime(new Date(timestamp), locale)
}
