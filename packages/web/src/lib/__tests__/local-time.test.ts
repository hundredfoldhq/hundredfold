import { afterEach, describe, expect, it, vi } from 'vitest'
import { clockTime } from '@/components/chat/comms-callout'
import { formatTimestamp } from '@/components/chat/message-timestamps'
import { formatTime } from '@/components/chat/session-signals'

afterEach(() => { vi.useRealTimers() })

const at = (day: number, hour: number, minute: number) => new Date(2026, 2, day, hour, minute)
/** Node puts a narrow space before AM and PM, as browsers do. */
const plain = (text: string) => text.replace(/\s/g, ' ')

describe('times in a chat follow the reader’s locale', () => {
  it('reads in 24 hours, day first, in British English', () => {
    vi.useFakeTimers({ now: at(9, 20, 0) })
    expect(formatTimestamp(at(9, 17, 39).getTime(), 'en-GB')).toBe('Today 17:39')
    expect(formatTimestamp(at(8, 17, 39).getTime(), 'en-GB')).toBe('Yesterday 17:39')
    expect(formatTimestamp(at(2, 17, 39).getTime(), 'en-GB')).toBe('2 Mar 17:39')
    expect(clockTime(at(9, 17, 39).getTime(), 'en-GB')).toBe('17:39')
    expect(clockTime(at(9, 9, 5).getTime(), 'en-GB')).toBe('09:05')
    expect(formatTime(at(9, 17, 39).toISOString(), 'en-GB')).toBe('17:39')
    expect(formatTime(at(2, 17, 39).toISOString(), 'en-GB')).toBe('2 Mar')
  })

  it('reads as it always did in US English', () => {
    vi.useFakeTimers({ now: at(9, 20, 0) })
    expect(plain(formatTimestamp(at(9, 17, 38).getTime(), 'en-US'))).toBe('Today 5:38 PM')
    expect(plain(formatTimestamp(at(2, 17, 38).getTime(), 'en-US'))).toBe('Mar 2 5:38 PM')
    expect(plain(clockTime(at(9, 17, 38).getTime(), 'en-US'))).toBe('5:38 PM')
    expect(plain(clockTime(at(9, 9, 5).getTime(), 'en-US'))).toBe('9:05 AM')
    expect(plain(formatTime(at(9, 17, 38).toISOString(), 'en-US'))).toBe('5:38 PM')
    expect(formatTime(at(2, 17, 38).toISOString(), 'en-US')).toBe('Mar 2')
  })

  it('takes the browser’s own locale when none is named', () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleTimeString')
    clockTime(at(9, 17, 39).getTime())
    expect(spy.mock.calls[0]?.[0]).toBeUndefined()
    spy.mockRestore()
  })
})
