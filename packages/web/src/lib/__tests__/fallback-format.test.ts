import { describe, expect, it } from 'vitest'
import { formatReset } from '../fallback-format'

const at = (day: number, hour: number, minute: number) => new Date(2026, 2, day, hour, minute)
const NOW = at(9, 12, 0).getTime()
const reset = (until: Date, locale: string) => formatReset(until.toISOString(), NOW, locale)?.replace(/\s/g, ' ')

describe('a reset time follows the reader’s locale', () => {
  it('reads in 12 hours in US English', () => {
    expect(reset(at(9, 17, 39), 'en-US')).toBe('5:39 PM')
    expect(reset(at(10, 0, 5), 'en-US')).toBe('Mar 10 12:05 AM')
  })

  it('reads in 24 hours, day first, in British English', () => {
    expect(reset(at(9, 17, 39), 'en-GB')).toBe('17:39')
    expect(reset(at(10, 0, 5), 'en-GB')).toBe('10 Mar 00:05')
  })

  it('gives no time for a value that is absent or not a date', () => {
    expect(formatReset(undefined, NOW)).toBeNull()
    expect(formatReset('soon', NOW)).toBeNull()
  })
})
